//! The live feed: new items as they happen, and whatever was missed while the
//! Mac slept or was offline.

use std::{
    collections::HashSet,
    io::{BufRead, BufReader},
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
        mpsc::{self, RecvTimeoutError},
    },
    thread,
    time::{Duration, Instant, SystemTime},
};

use serde::Deserialize;

use crate::api::{Client, DropItem, Error, Result};

#[derive(Debug)]
pub enum FeedEvent {
    /// Connected, with the newest items. Replace the whole list with these.
    Online(Vec<DropItem>),
    /// Items that haven't been reported before, oldest first: one when it
    /// happens live, or everything missed while away in one go.
    New(Vec<DropItem>),
    Updated(DropItem),
    Removed(String),
    /// The connection dropped. It keeps trying by itself.
    Offline(String),
    /// The token was refused, and the feed has stopped.
    SignedOut,
}

/// Which items have been reported, so a reconnect reports only what's new.
/// Keep `mark()` between launches to also catch up after a restart.
#[derive(Default)]
pub struct Seen {
    newest: Option<String>,
    ids: HashSet<String>,
}
impl Seen {
    pub fn since(mark: Option<String>) -> Self {
        Seen {
            newest: mark,
            ids: HashSet::new(),
        }
    }
    /// When the newest reported item was made.
    pub fn mark(&self) -> Option<&str> {
        self.newest.as_deref()
    }

    /// The items to report from a fresh list, oldest first. The very first
    /// list on a new Mac reports nothing: those items aren't news.
    ///
    /// Goes by time, not id: an upload's id is made when it starts, so a slow
    /// upload can finish after items with higher ids.
    fn catch_up(&mut self, items: &[DropItem]) -> Vec<DropItem> {
        let mark = self.newest.clone();
        let mut fresh: Vec<_> = items
            .iter()
            .filter(|i| mark.as_ref().is_some_and(|m| i.created_at > *m))
            .filter(|i| !self.ids.contains(&i.id))
            .cloned()
            .collect();
        fresh.sort_by(|a, b| a.created_at.cmp(&b.created_at));
        // Only the latest list can come round again, so forget older ids.
        self.ids = items.iter().map(|i| i.id.clone()).collect();
        for i in items {
            self.advance(i);
        }
        if self.newest.is_none() {
            self.newest = Some(String::new());
        }
        fresh
    }

    fn live(&mut self, item: &DropItem) -> bool {
        self.advance(item);
        self.ids.insert(item.id.clone())
    }

    fn advance(&mut self, item: &DropItem) {
        if self.newest.as_ref().is_none_or(|n| item.created_at > *n) {
            self.newest = Some(item.created_at.clone());
        }
    }
}

/// How the feed decides a connection is dead.
#[derive(Clone, Copy)]
pub(crate) struct Timing {
    /// How often to look at the clock.
    pub tick: Duration,
    /// The server pings every 25 s, so this much silence means it's gone.
    pub silence: Duration,
    pub first_retry: Duration,
    pub max_retry: Duration,
}
impl Default for Timing {
    fn default() -> Self {
        Timing {
            tick: Duration::from_secs(5),
            silence: Duration::from_secs(60),
            first_retry: Duration::from_secs(1),
            max_retry: Duration::from_secs(60),
        }
    }
}

/// A connection is replaced after this long, which also ends any reader left
/// behind on a dead one.
const MAX_AGE: Duration = Duration::from_secs(30 * 60);
const LIST: u32 = 50;

/// Runs until dropped.
pub struct Feed {
    stop: Arc<AtomicBool>,
}
impl Drop for Feed {
    fn drop(&mut self) {
        self.stop.store(true, Ordering::Relaxed);
    }
}
impl Feed {
    /// `on_event` runs on the feed's own thread, with the mark to save.
    pub fn start(
        client: Client,
        seen: Seen,
        on_event: impl FnMut(FeedEvent, Option<&str>) + Send + 'static,
    ) -> Feed {
        Self::start_with(client, seen, Timing::default(), on_event)
    }

    pub(crate) fn start_with(
        client: Client,
        mut seen: Seen,
        timing: Timing,
        mut on_event: impl FnMut(FeedEvent, Option<&str>) + Send + 'static,
    ) -> Feed {
        let stop = Arc::new(AtomicBool::new(false));
        let stopped = stop.clone();
        thread::spawn(move || {
            let mut wait = timing.first_retry;
            while !stopped.load(Ordering::Relaxed) {
                let mut connected = false;
                let end = follow(&client, &mut seen, timing, &stopped, &mut |e, mark| {
                    connected = true;
                    on_event(e, mark);
                });
                if stopped.load(Ordering::Relaxed) {
                    return;
                }
                if connected {
                    wait = timing.first_retry;
                }
                match end {
                    Ok(()) => continue,
                    Err(Error::Unauthorized) => {
                        on_event(FeedEvent::SignedOut, seen.mark());
                        return;
                    }
                    Err(e) => on_event(FeedEvent::Offline(e.to_string()), seen.mark()),
                }
                pause(wait, timing.tick, &stopped);
                wait = (wait * 2).min(timing.max_retry);
            }
        });
        Feed { stop }
    }
}

/// Waits, but not on through a sleep: waking up is a good time to retry.
fn pause(wait: Duration, tick: Duration, stopped: &AtomicBool) {
    let start = Instant::now();
    let mut clock = Clock::new(tick);
    while start.elapsed() < wait && !stopped.load(Ordering::Relaxed) {
        thread::sleep(tick.min(wait - start.elapsed().min(wait)));
        if clock.slept() {
            return;
        }
    }
}

/// Notices that the Mac slept: the time of day jumps but our ticks don't.
struct Clock {
    last: SystemTime,
    tick: Duration,
}
impl Clock {
    fn new(tick: Duration) -> Self {
        Clock {
            last: SystemTime::now(),
            tick,
        }
    }
    fn slept(&mut self) -> bool {
        self.slept_at(SystemTime::now())
    }
    fn slept_at(&mut self, now: SystemTime) -> bool {
        let gap = now.duration_since(self.last).unwrap_or_default();
        self.last = now;
        gap > self.tick + Duration::from_secs(20)
    }
}

/// One connection, from opening to ending. `Ok` means reconnect at once.
fn follow(
    client: &Client,
    seen: &mut Seen,
    timing: Timing,
    stopped: &AtomicBool,
    on_event: &mut dyn FnMut(FeedEvent, Option<&str>),
) -> Result<()> {
    // Open the feed before listing, so nothing falls between the two.
    let res = client
        .agent()
        .get(client.url("/api/events"))
        .config()
        .timeout_recv_body(Some(MAX_AGE))
        .build()
        .header("Authorization", client.bearer())
        .header("Accept", "text/event-stream")
        .call()?;
    let res = crate::api::check(res)?;

    let (tx, rx) = mpsc::channel();
    thread::spawn(move || {
        let mut lines = BufReader::new(res.into_body().into_reader()).lines();
        while let Some(Ok(line)) = lines.next() {
            if tx.send(line).is_err() {
                return;
            }
        }
    });

    let page = client.items(LIST, None)?;
    let fresh = seen.catch_up(&page.items);
    on_event(FeedEvent::Online(page.items), seen.mark());
    if !fresh.is_empty() {
        on_event(FeedEvent::New(fresh), seen.mark());
    }

    let opened = Instant::now();
    let mut heard = Instant::now();
    let mut clock = Clock::new(timing.tick);
    let mut data = String::new();
    while !stopped.load(Ordering::Relaxed) {
        let line = match rx.recv_timeout(timing.tick) {
            Ok(line) => Some(line),
            Err(RecvTimeoutError::Timeout) => None,
            Err(RecvTimeoutError::Disconnected) if opened.elapsed() >= MAX_AGE => return Ok(()),
            Err(RecvTimeoutError::Disconnected) => {
                return Err(Error::Network("the feed closed".into()));
            }
        };
        if clock.slept() {
            return Ok(());
        }
        let Some(line) = line else {
            if heard.elapsed() > timing.silence {
                return Err(Error::Network("the feed went quiet".into()));
            }
            continue;
        };
        heard = Instant::now();
        if let Some(part) = line.strip_prefix("data:") {
            if !data.is_empty() {
                data.push('\n');
            }
            data.push_str(part.strip_prefix(' ').unwrap_or(part));
        } else if line.is_empty() && !data.is_empty() {
            match serde_json::from_str(&std::mem::take(&mut data)) {
                Ok(Wire::Added { item }) => {
                    if seen.live(&item) {
                        on_event(FeedEvent::New(vec![item]), seen.mark());
                    }
                }
                Ok(Wire::Updated { item }) => on_event(FeedEvent::Updated(item), seen.mark()),
                Ok(Wire::Removed { id }) => on_event(FeedEvent::Removed(id), seen.mark()),
                // Links, collections, research, and kinds added later.
                Ok(Wire::Other) | Err(_) => {}
            }
        }
    }
    Ok(())
}

#[derive(Deserialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum Wire {
    Added {
        item: DropItem,
    },
    Updated {
        item: DropItem,
    },
    Removed {
        id: String,
    },
    #[serde(other)]
    Other,
}

#[cfg(test)]
#[path = "feed_tests.rs"]
mod tests;
