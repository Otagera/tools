use std::{
    io::Write as _,
    sync::{
        Mutex,
        atomic::AtomicUsize,
        mpsc::{Receiver, channel},
    },
};

use super::*;
use crate::test_server::{reply, serve, stream};

const FAST: Timing = Timing {
    tick: Duration::from_millis(20),
    silence: Duration::from_millis(300),
    first_retry: Duration::from_millis(20),
    max_retry: Duration::from_millis(50),
};

/// An item made at second `at`.
fn wire(id: &str, at: u32) -> String {
    format!(
        r#"{{"id":"{id}","kind":"text","text":"{id}","name":null,"mime":null,"size":null,"device":"Android","pinned":false,"createdAt":"2027-01-02T10:00:{at:02}.000Z","expiresAt":null,"expiredAt":null,"local":true}}"#
    )
}
fn item(id: &str, at: u32) -> DropItem {
    serde_json::from_str(&wire(id, at)).unwrap()
}
fn page(items: &[String]) -> String {
    format!(r#"{{"items":[{}],"more":false}}"#, items.join(","))
}
fn ids(items: &[DropItem]) -> Vec<&str> {
    items.iter().map(|i| i.id.as_str()).collect()
}

fn run(base: &str, seen: Seen) -> (Feed, Receiver<String>) {
    let (tx, rx) = channel();
    let feed = Feed::start_with(Client::new(base, "tl_test"), seen, FAST, move |e, _| {
        let _ = tx.send(match e {
            FeedEvent::Online(items) => format!("online {}", items.len()),
            FeedEvent::New(i) => format!("new {}", ids(&i).join(" ")),
            FeedEvent::Updated(i) => format!("updated {}", i.id),
            FeedEvent::Removed(id) => format!("removed {id}"),
            FeedEvent::Offline(_) => "offline".into(),
            FeedEvent::SignedOut => "signed out".into(),
        });
    });
    (feed, rx)
}
fn next(rx: &Receiver<String>) -> String {
    rx.recv_timeout(Duration::from_secs(5))
        .expect("no event came")
}

#[test]
fn the_first_list_is_not_news() {
    let mut seen = Seen::default();
    assert!(seen.catch_up(&[item("b", 2), item("a", 1)]).is_empty());
    assert_eq!(seen.mark(), Some("2027-01-02T10:00:02.000Z"));
}

#[test]
fn the_first_item_ever_is_news() {
    let mut seen = Seen::default();
    assert!(seen.catch_up(&[]).is_empty());
    assert_eq!(ids(&seen.catch_up(&[item("a", 1)])), ["a"]);
}

#[test]
fn catching_up_reports_each_missed_item_once_oldest_first() {
    let mut seen = Seen::since(Some("2027-01-02T10:00:01.000Z".into()));
    let list = [item("c", 3), item("b", 2), item("a", 1)];
    assert_eq!(ids(&seen.catch_up(&list)), ["b", "c"]);
    assert!(seen.catch_up(&list).is_empty());
}

#[test]
fn a_slow_upload_with_an_older_id_is_still_caught_up() {
    let mut seen = Seen::default();
    seen.catch_up(&[item("5-text", 5)]);
    let list = [item("5-text", 5), item("1-big-file", 9)];
    assert_eq!(ids(&seen.catch_up(&list)), ["1-big-file"]);
}

#[test]
fn a_live_item_is_not_repeated_by_the_next_list() {
    let mut seen = Seen::default();
    seen.catch_up(&[]);
    assert!(seen.live(&item("a", 1)));
    assert!(!seen.live(&item("a", 1)));
    assert!(seen.catch_up(&[item("a", 1)]).is_empty());
}

#[test]
fn a_jump_in_the_time_of_day_means_the_mac_slept() {
    let start = SystemTime::now();
    let mut clock = Clock {
        last: start,
        tick: Duration::from_secs(5),
    };
    assert!(!clock.slept_at(start + Duration::from_secs(6)));
    assert!(clock.slept_at(start + Duration::from_secs(600)));
    assert!(!clock.slept_at(start + Duration::from_secs(605)));
}

#[test]
fn events_arrive_live_and_unknown_kinds_are_ignored() {
    let base = serve(|req, out| {
        assert_eq!(req.headers["authorization"], "Bearer tl_test");
        if req.path != "/api/events" {
            return reply(out, 200, &page(&[wire("old", 1)]));
        }
        stream(out);
        thread::sleep(Duration::from_millis(100));
        let _ = write!(
            out,
            ": ping\n\ndata: {{\"type\":\"added\",\"item\":{}}}\n\n",
            wire("a", 2)
        );
        let _ = write!(
            out,
            "data: {{\"type\":\"research\",\"id\":\"r\"}}\n\ndata: nonsense\n\n"
        );
        let _ = write!(
            out,
            "data: {{\"type\":\"updated\",\"item\":{}}}\n\n",
            wire("a", 2)
        );
        let _ = write!(out, "data: {{\"type\":\"removed\",\"id\":\"a\"}}\n\n");
        thread::sleep(Duration::from_secs(5));
    });
    let (_feed, rx) = run(&base, Seen::default());
    for expected in ["online 1", "new a", "updated a", "removed a"] {
        assert_eq!(next(&rx), expected);
    }
}

#[test]
fn items_sent_while_disconnected_arrive_after_reconnecting() {
    let connections = AtomicUsize::new(0);
    let base = serve(move |req, out| {
        if req.path == "/api/events" {
            stream(out);
            // The first connection drops; the second stays.
            let n = connections.fetch_add(1, Ordering::SeqCst);
            thread::sleep(Duration::from_millis(if n == 0 { 100 } else { 5000 }));
        } else if connections.load(Ordering::SeqCst) <= 1 {
            reply(out, 200, &page(&[wire("a", 1)]));
        } else {
            reply(out, 200, &page(&[wire("c", 3), wire("b", 2), wire("a", 1)]));
        }
    });
    let (_feed, rx) = run(&base, Seen::default());
    for expected in ["online 1", "offline", "online 3", "new b c"] {
        assert_eq!(next(&rx), expected);
    }
}

#[test]
fn a_silent_connection_is_replaced() {
    let base = serve(|req, out| {
        if req.path == "/api/events" {
            stream(out);
            thread::sleep(Duration::from_secs(5));
        } else {
            reply(out, 200, &page(&[]));
        }
    });
    let (_feed, rx) = run(&base, Seen::default());
    for expected in ["online 0", "offline", "online 0"] {
        assert_eq!(next(&rx), expected);
    }
}

#[test]
fn a_refused_token_stops_the_feed() {
    let calls = Arc::new(Mutex::new(0));
    let counted = calls.clone();
    let base = serve(move |_, out| {
        *counted.lock().unwrap() += 1;
        reply(out, 401, r#"{"error":"Sign in."}"#);
    });
    let (_feed, rx) = run(&base, Seen::default());
    assert_eq!(next(&rx), "signed out");
    assert!(rx.recv_timeout(Duration::from_millis(200)).is_err());
    assert_eq!(*calls.lock().unwrap(), 1);
}
