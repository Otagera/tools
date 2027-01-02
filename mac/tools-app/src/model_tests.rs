use super::*;

fn text(id: &str, device: &str, text: &str, created_at: &str) -> DropItem {
    DropItem {
        id: id.into(),
        kind: Kind::Text,
        text: Some(text.into()),
        name: None,
        mime: None,
        size: None,
        device: device.into(),
        pinned: false,
        created_at: created_at.into(),
        local: true,
    }
}
fn file(id: &str, device: &str) -> DropItem {
    DropItem {
        kind: Kind::File,
        text: None,
        name: Some("photo.jpg".into()),
        size: Some(2_500_000),
        ..text(id, device, "", "2027-01-02T09:00:00.000Z")
    }
}

#[test]
fn only_a_lone_web_address_is_a_link() {
    assert_eq!(link_in(" https://a.com/x \n"), Some("https://a.com/x"));
    assert_eq!(link_in("HTTP://a.com"), Some("HTTP://a.com"));
    for no in [
        "see https://a.com",
        "file:///etc/passwd",
        "javascript://x",
        "a.com",
        "",
        "https://a.com\nmore",
    ] {
        assert_eq!(link_in(no), None, "{no}");
    }
}

#[test]
fn titles_are_one_tidy_line() {
    let t = |s| title(&text("a", "Android", s, ""));
    assert_eq!(t("one\n\n  two\tthree "), "one two three");
    assert_eq!(t("https://www.wave.com/en/careers/"), "wave.com/en/careers");
    assert!(t(&"word ".repeat(10_000)).len() < 220);
}

#[test]
fn times_read_naturally_in_local_time() {
    let tz = TimeZone::get("Africa/Lagos").unwrap();
    let now = "2027-01-02T12:00:00Z".parse().unwrap();
    // 23:30 UTC is already the next day in Lagos.
    assert_eq!(when("2027-01-01T23:30:00.000Z", now, &tz), "00:30");
    assert_eq!(when("2027-01-01T10:00:00.000Z", now, &tz), "Yesterday");
    assert_eq!(when("2026-12-18T10:00:00.000Z", now, &tz), "18 Dec");
    assert_eq!(when("2025-12-18T10:00:00.000Z", now, &tz), "18 Dec 2025");
    assert_eq!(when("rubbish", now, &tz), "");
}

#[test]
fn details_say_who_when_and_how_big() {
    let now = "2027-01-02T12:00:00Z".parse().unwrap();
    let mut f = file("a", "Mac");
    assert_eq!(meta(&f, "Mac", now, &TimeZone::UTC), "You · 09:00 · 2.4 MB");
    f.local = false;
    assert_eq!(
        meta(&f, "Phone", now, &TimeZone::UTC),
        "Mac · 09:00 · expired"
    );
}

#[test]
fn only_other_devices_notify_with_the_right_buttons() {
    let items = [
        text("1", "Mac", "mine", "1"),
        text("2", "Android", "https://a.com", "2"),
        text("3", "Android", "hello", "3"),
        file("4", "Android"),
    ];
    let found = notices(&items, "Mac");
    let actions: Vec<Vec<_>> = found
        .iter()
        .map(|n| n.actions.iter().map(|a| a.0).collect())
        .collect();
    assert_eq!(actions, [vec!["open", "copy"], vec!["copy"], vec!["save"]]);
    assert_eq!(found[2].body, "photo.jpg · 2.4 MB");
    assert_eq!(found[0].id, "drop-2");
}

#[test]
fn a_long_absence_gives_one_notification() {
    let items: Vec<_> = (0..9)
        .map(|i| text(&i.to_string(), "Android", &format!("item {i}"), ""))
        .collect();
    let found = notices(&items, "Mac");
    assert_eq!(found.len(), 1);
    assert_eq!(found[0].title, "9 things arrived");
    assert_eq!(found[0].body, "item 8\nitem 7\nitem 6");
}

#[test]
fn the_list_stays_in_order_without_repeats() {
    let mut p = Panel::new();
    p.set_items(vec![text("a", "Mac", "a", "1"), text("c", "Mac", "c", "3")]);
    p.put(text("b", "Mac", "b", "2"));
    p.put(text("b", "Mac", "changed", "2"));
    p.update(text("z", "Mac", "not listed", "9"));
    let ids: Vec<_> = p.items.iter().map(|i| i.id.as_str()).collect();
    assert_eq!(ids, ["c", "b", "a"]);
    assert_eq!(p.items[1].text.as_deref(), Some("changed"));
}
