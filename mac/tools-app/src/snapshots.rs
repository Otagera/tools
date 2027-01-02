//! The panel with made-up items, drawn to an image to check its layout:
//!
//! cargo run --features snapshots -- --snap out.png --scene sending

use rune::{App, AppSpec};
use tools_client::{Cancel, DropItem, Kind};

use crate::{
    look,
    model::{Job, Note, Panel, Screen},
    view::{self, WINDOW},
};

fn item(
    id: &str,
    device: &str,
    created_at: &str,
    text: Option<&str>,
    name: Option<&str>,
) -> DropItem {
    DropItem {
        id: id.into(),
        kind: if name.is_some() {
            Kind::File
        } else {
            Kind::Text
        },
        text: text.map(Into::into),
        name: name.map(Into::into),
        mime: name
            .filter(|n| n.ends_with("jpg"))
            .map(|_| "image/jpeg".into()),
        size: name.map(|_| 2_500_000),
        device: device.into(),
        pinned: id == "3",
        created_at: created_at.into(),
        local: id != "4",
    }
}

fn sample() -> Panel {
    let mut s = Panel::new();
    s.screen = Screen::Items;
    s.device = "Mac".into();
    s.set_items(vec![
        item(
            "9",
            "Android",
            "2027-01-02T09:12:00Z",
            Some("https://www.example.com/en/careers/a-long-address-that-has-to-be-cut"),
            None,
        ),
        item(
            "8",
            "Android",
            "2027-01-02T08:40:00Z",
            None,
            Some("photo.jpg"),
        ),
        item(
            "7",
            "Mac",
            "2027-01-01T19:02:00Z",
            Some("Pick up the parcel\nbefore 6, ask for Ada"),
            None,
        ),
        item(
            "6",
            "Android",
            "2026-12-30T10:00:00Z",
            None,
            Some("boarding-pass.pdf"),
        ),
        item(
            "5",
            "Android",
            "2026-12-28T10:00:00Z",
            Some("My picks 👀 Night out"),
            None,
        ),
        item(
            "4",
            "Mac",
            "2026-12-20T10:00:00Z",
            None,
            Some("old-picture.jpg"),
        ),
        item(
            "3",
            "Android",
            "2026-12-18T10:00:00Z",
            Some("Wi-Fi is on the fridge"),
            None,
        ),
        item(
            "2",
            "Mac",
            "2026-12-08T10:00:00Z",
            Some("tools push ~/Desktop/photo.jpg"),
            None,
        ),
    ]);
    s.hot = Some("9".into());
    s
}

fn job(id: u64, name: &str, done: u64, total: u64, error: Option<&str>) -> Job {
    Job {
        id,
        path: name.into(),
        name: name.into(),
        done,
        total,
        error: error.map(Into::into),
        cancel: Cancel::default(),
        temp: None,
    }
}

pub fn run() {
    let spec = AppSpec {
        fonts: look::fonts(),
        families: ("System Font", "SF Mono"),
        scenes: &[
            ("items", |_: &mut Panel| {}),
            ("sending", |s: &mut Panel| {
                s.jobs = vec![
                    job(1, "holiday video with quite a long name.mov", 64, 100, None),
                    job(2, "second.jpg", 0, 0, None),
                    job(
                        3,
                        "too-big.zip",
                        0,
                        9,
                        Some("Storage is full. Delete or unpin some files first."),
                    ),
                    job(4, "another.jpg", 0, 0, None),
                ];
                s.note = Some(Note {
                    id: 1,
                    text: "Sent photo.jpg".into(),
                    bad: false,
                });
            }),
            ("drag", |s: &mut Panel| s.dragging = true),
            ("empty", |s: &mut Panel| s.set_items(vec![])),
            ("offline", |s: &mut Panel| s.offline = true),
            ("settings", |s: &mut Panel| {
                s.screen = Screen::Settings;
                s.open_at_login = true;
            }),
            ("sign-in", |s: &mut Panel| {
                s.screen = Screen::SignIn;
                s.note = Some(Note {
                    id: 1,
                    text: "Tools no longer accepts this token. Paste a new one.".into(),
                    bad: true,
                });
            }),
        ],
        ..AppSpec::new("Tools", WINDOW, sample, view::panel)
    };
    App::new(spec).run();
}
