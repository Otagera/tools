//! The Drop panel.

use std::path::PathBuf;

use jiff::{Timestamp, tz::TimeZone};
use rune::{Color, Cursor, Cx, El, Icon, ScrollSpec, Tx, col, el, row, text, text_input};
use tools_client::{DropItem, Kind};

use crate::{
    actions,
    look::{self, Look, glass, glyph, look, sans, serif},
    model::{Job, Panel, Screen, link_in, meta, title},
};

pub const PANEL: (f32, f32) = (372.0, 560.0);
/// Room around the glass for its shadow.
pub const MARGIN: f32 = 40.0;
pub const TOP: f32 = 16.0;
pub const WINDOW: (f32, f32) = (PANEL.0 + 2.0 * MARGIN, PANEL.1 + TOP + 2.0 * MARGIN);

pub fn panel(s: &Panel, cx: &mut Cx<Panel>) -> El {
    let l = look(cx.system_dark());
    let body = match s.screen {
        _ if s.dragging && s.signed_in() => drop_target(&l),
        Screen::Starting => col(),
        Screen::SignIn => sign_in(s, &l),
        Screen::Items => items(s, &l),
        Screen::Settings => settings(s, &l),
        Screen::Shortcuts => shortcuts(&l),
    };
    let sheet = col()
        .padding(14.0)
        .gap(12.0)
        .child(header(s, &l))
        .child(body.w_full().grow(1.0).shrink().min_h(0.0))
        .child(footer(s, &l))
        .on_drop_files(|s: &mut Panel, files: &[PathBuf], _: &mut Tx| {
            s.dragging = false;
            actions::send_files(s, files);
        })
        .on_drop_hover(|s: &mut Panel, over, _: &mut Tx| s.dragging = over);
    glass(PANEL, (MARGIN, TOP), 22.0, &l, sheet)
}

fn header(s: &Panel, l: &Look) -> El {
    let back = || {
        icon_button("back", "Back to Drop", &look::BACK, l, |s, _| {
            s.screen = Screen::Items;
        })
    };
    let (name, side) = match s.screen {
        Screen::Items => (
            "Drop",
            vec![
                icon_button("shortcuts", "Keyboard shortcuts", &look::KEYS, l, |s, _| {
                    s.screen = Screen::Shortcuts;
                }),
                icon_button("settings", "Settings", &look::GEAR, l, |s, _| {
                    s.open_at_login = rune::login_item_status().is_enabled();
                    s.screen = Screen::Settings;
                }),
            ],
        ),
        Screen::Settings => ("Settings", vec![back()]),
        Screen::Shortcuts => ("Shortcuts", vec![back()]),
        _ => ("Tools", vec![]),
    };
    row()
        .w_full()
        .h(30.0)
        .px(4.0)
        .items_center()
        .justify_between()
        .child(text(name).font(serif(21.0)).color(l.ink))
        .child(row().gap(2.0).children(side))
}

const SHORTCUTS: [(&str, &[(&str, &str)]); 3] = [
    (
        "Anywhere",
        &[
            ("Send clipboard", "⌃⌥V"),
            ("Find or save a link", "⌃⌥Space"),
        ],
    ),
    (
        "In the Links box",
        &[
            ("Move through links", "↑ ↓"),
            ("Open the link, or save a new one", "return"),
            ("Show in Tools", "⌘ return"),
            ("Copy link", "⌘C"),
            ("Add a note and tags", "tab"),
        ],
    ),
    (
        "In Drop",
        &[("Send what you typed", "return"), ("Close", "esc")],
    ),
];

fn shortcuts(l: &Look) -> El {
    let line = |(does, keys): &(&str, &str)| {
        row()
            .w_full()
            .h(30.0)
            .items_center()
            .justify_between()
            .child(text(*does).font(sans(13.5, 400.0)).color(l.ink))
            .child(
                row()
                    .h(22.0)
                    .px(8.0)
                    .center()
                    .radius(6.0)
                    .fill(l.chip)
                    .child(text(*keys).font(sans(12.5, 500.0)).color(l.ink2)),
            )
    };
    col()
        .gap(16.0)
        .px(4.0)
        .children(SHORTCUTS.iter().map(|(place, keys)| {
            col()
                .w_full()
                .gap(2.0)
                .child(text(*place).font(sans(12.0, 600.0)).color(l.ink3))
                .children(keys.iter().map(line))
        }))
}

fn items(s: &Panel, l: &Look) -> El {
    let compose = row()
        .w_full()
        .h(40.0)
        .pl(12.0)
        .pr(5.0)
        .gap(8.0)
        .items_center()
        .radius(11.0)
        .fill(l.chip)
        .child(
            text_input(&s.compose, sans(14.0, 400.0))
                .key("compose")
                .label("Send to your phone")
                .single_line()
                .grow(1.0)
                .color(l.ink)
                .placeholder("Send to your phone", l.ink3)
                .on_edit(|s: &mut Panel| &mut s.compose)
                .on_submit(|s: &mut Panel, _: &mut Tx| actions::send_typed(s)),
        )
        .child(
            pressable(row(), "send", "Send", |s, _| actions::send_typed(s))
                .size(30.0, 30.0)
                .center()
                .radius(8.0)
                .fill(l.accent)
                .child(glyph(&look::SEND, 16.0, Color::WHITE)),
        );
    let clipboard = pressable(row(), "clipboard", "Send clipboard", |_, tx| {
        tx.read_clipboard(|s: &mut Panel, clipboard, _| actions::send_clipboard(s, clipboard));
    })
    .w_full()
    .h(36.0)
    .px(12.0)
    .gap(9.0)
    .items_center()
    .radius(10.0)
    .border(1.0, l.line)
    .hover_fill(l.chip)
    .child(glyph(&look::CLIP, 16.0, l.ink3))
    .child(
        text("Send clipboard")
            .font(sans(13.0, 400.0))
            .color(l.ink)
            .grow(1.0),
    )
    .child(text("⌃⌥V").font(sans(13.0, 400.0)).color(l.ink3));

    let list = if s.items.is_empty() {
        let message = match (s.loaded, s.offline) {
            (true, _) => "Nothing here yet. Drop a file on this panel to send it.",
            (false, true) => "Can't reach Tools. Trying again…",
            (false, false) => "Loading…",
        };
        col().center().px(30.0).child(
            text(message)
                .font(sans(13.5, 400.0))
                .color(l.ink3)
                .wrap()
                .align(rune::Align::Center),
        )
    } else {
        let (now, tz) = (Timestamp::now(), TimeZone::system());
        col()
            .gap(2.0)
            .children(
                s.items
                    .iter()
                    .map(|i| item(s, i, &meta(i, &s.device, now, &tz), l)),
            )
            .scroll(ScrollSpec::default())
    };
    col()
        .gap(8.0)
        .child(compose)
        .child(clipboard)
        .children(s.jobs.iter().take(3).map(|j| job(j, l)))
        .children((s.jobs.len() > 3).then(|| {
            text(format!("and {} more", s.jobs.len() - 3))
                .font(sans(12.0, 400.0))
                .color(l.ink3)
                .px(12.0)
        }))
        .child(list.key("list").w_full().grow(1.0).shrink().min_h(0.0))
}

fn item(s: &Panel, i: &DropItem, details: &str, l: &Look) -> El {
    let is_link = link_in(i.text.as_deref().unwrap_or_default()).is_some();
    let picture = i.mime.as_deref().is_some_and(|m| m.starts_with("image/"));
    let icon = match i.kind {
        Kind::Text if is_link => &look::LINK,
        Kind::Text => &look::TEXT,
        Kind::File if picture => &look::IMAGE,
        Kind::File => &look::FILE,
    };
    let saved = s.saved.contains_key(&i.id);
    let details = match s.saving.get(&i.id) {
        Some(percent) => format!("Saving… {percent}%"),
        None if saved => format!("{details} · saved"),
        None => details.to_owned(),
    };
    let hot = s.hot.as_deref() == Some(&i.id);
    let (press, hover, open) = (i.id.clone(), i.id.clone(), i.id.clone());
    let button = |key: &str, label: &'static str, strong| {
        small_button(&format!("{key}-{}", i.id), label, strong, l)
    };
    let buttons = hot.then(|| {
        let first = i.id.clone();
        let does = match i.kind {
            Kind::Text => Some("Copy"),
            Kind::File if !i.local => None,
            Kind::File if saved => Some("Show"),
            Kind::File => Some("Save"),
        };
        row()
            .gap(6.0)
            .children(does.map(|label| {
                button("do", label, !is_link)
                    .on_press(move |s: &mut Panel, tx: &mut Tx| actions::press_item(s, &first, tx))
            }))
            .children(is_link.then(|| {
                button("open", "Open", true)
                    .on_press(move |s: &mut Panel, _: &mut Tx| actions::open_item(s, &open))
            }))
    });
    pressable(row(), format!("item-{}", i.id), title(i), move |s, tx| {
        actions::press_item(s, &press, tx);
    })
    .w_full()
    .items_center()
    .gap(11.0)
    .px(9.0)
    .py(8.0)
    .radius(10.0)
    .hover_fill(l.chip)
    .on_hover_change(move |s: &mut Panel, inside, _: &mut Tx| {
        if inside {
            s.hot = Some(hover.clone());
        } else if s.hot.as_deref() == Some(&hover) {
            s.hot = None;
        }
    })
    .child(
        row()
            .size(32.0, 32.0)
            .radius(8.0)
            .center()
            .fill(l.chip)
            .child(glyph(icon, 17.0, l.ink2)),
    )
    .child(
        col()
            .gap(2.0)
            .grow(1.0)
            .shrink()
            .min_w(0.0)
            .child(
                text(title(i))
                    .font(sans(13.5, 500.0))
                    .color(if i.local { l.ink } else { l.ink3 })
                    .truncate(),
            )
            .child(
                text(details)
                    .font(sans(12.0, 400.0))
                    .color(l.ink3)
                    .truncate(),
            ),
    )
    .children((i.pinned && !hot).then(|| glyph(&look::PIN, 13.0, l.ink3)))
    .children(buttons)
}

fn job(j: &Job, l: &Look) -> El {
    let id = j.id;
    let state = match (&j.error, j.percent()) {
        (Some(_), _) => String::new(),
        (None, Some(percent)) => format!("{percent}%"),
        (None, None) => "Waiting".into(),
    };
    let width = PANEL.0 - 28.0 - 24.0;
    let top = row()
        .w_full()
        .gap(10.0)
        .items_center()
        .child(
            text(j.name.as_str())
                .font(sans(13.5, 500.0))
                .color(l.ink)
                .truncate()
                .grow(1.0)
                .shrink()
                .min_w(0.0),
        )
        .child(text(state).font(sans(12.0, 400.0)).color(l.ink2))
        .children(j.error.is_some().then(|| {
            icon_button(
                format!("retry-{id}"),
                "Try again",
                &look::RETRY,
                l,
                move |s, _| {
                    actions::retry_job(s, id);
                },
            )
        }))
        .child(icon_button(
            format!("cancel-{id}"),
            format!("Stop sending {}", j.name),
            &look::CROSS,
            l,
            move |s, _| actions::drop_job(s, id),
        ));
    let below = match &j.error {
        Some(error) => text(error.as_str())
            .font(sans(12.5, 400.0))
            .color(l.bad)
            .wrap(),
        None => el().w(width).h(6.0).radius(3.0).fill(l.line).child(
            el().w(width * j.percent().unwrap_or(0) as f32 / 100.0)
                .h(6.0)
                .radius(3.0)
                .fill(l.green),
        ),
    };
    col()
        .key(format!("job-{id}"))
        .w_full()
        .padding(12.0)
        .gap(8.0)
        .radius(12.0)
        .fill(l.card)
        .child(top)
        .child(below)
}

fn drop_target(l: &Look) -> El {
    col()
        .key("target")
        .center()
        .gap(14.0)
        .radius(14.0)
        .fill(l.green.alpha(0.2))
        .border(2.0, l.green)
        .child(
            row()
                .size(64.0, 64.0)
                .radius(18.0)
                .center()
                .fill(l.green)
                .child(glyph(&look::DROP, 34.0, Color::WHITE)),
        )
        .child(text("Let go to send").font(serif(24.0)).color(l.ink))
}

fn sign_in(s: &Panel, l: &Look) -> El {
    let label = if s.checking { "Checking…" } else { "Sign in" };
    col()
        .gap(12.0)
        .px(4.0)
        .child(
            text("Make a token for this Mac in Tools, under Settings → Mac command line, then paste it here.")
                .font(sans(13.5, 400.0))
                .color(l.ink2)
                .wrap(),
        )
        .child(
            row().w_full().h(40.0).px(12.0).items_center().radius(11.0).fill(l.chip).child(
                text_input(&s.token, sans(14.0, 400.0))
                    .key("token")
                    .label("Token")
                    .secure()
                    .single_line()
                    .grow(1.0)
                    .color(l.ink)
                    .placeholder("Token", l.ink3)
                    .on_edit(|s: &mut Panel| &mut s.token)
                    .on_submit(|s: &mut Panel, _: &mut Tx| actions::sign_in(s)),
            ),
        )
        .child(
            row()
                .gap(8.0)
                .child(small_button("sign-in", label, true, l).on_press(|s: &mut Panel, _: &mut Tx| actions::sign_in(s)))
                .child(
                    small_button("get-token", "Open Tools settings", false, l)
                        .on_press(|_: &mut Panel, _: &mut Tx| actions::open_tools("/settings")),
                ),
        )
}

fn settings(s: &Panel, l: &Look) -> El {
    let on = s.open_at_login;
    let tick = row()
        .size(20.0, 20.0)
        .radius(6.0)
        .center()
        .fill(if on { l.accent } else { l.chip })
        .border(1.0, if on { l.accent } else { l.ink3 })
        .children(on.then(|| glyph(&look::CHECK, 14.0, Color::WHITE)));
    col()
        .gap(14.0)
        .px(4.0)
        .child(
            pressable(row(), "login", "Open Tools at login", move |s, _| {
                actions::set_open_at_login(s, !s.open_at_login);
            })
            .role("checkbox")
            .w_full()
            .h(36.0)
            .gap(10.0)
            .items_center()
            .child(tick)
            .child(
                text("Open Tools at login")
                    .font(sans(13.5, 500.0))
                    .color(l.ink),
            ),
        )
        .child(el().w_full().h(1.0).fill(l.line))
        .child(
            text(format!("Signed in as “{}”.", s.device))
                .font(sans(13.5, 400.0))
                .color(l.ink2)
                .wrap(),
        )
        .child(
            row()
                .gap(8.0)
                .child(
                    small_button("sign-out", "Sign out", false, l)
                        .on_press(|_: &mut Panel, _: &mut Tx| actions::sign_out()),
                )
                .child(
                    small_button("quit", "Quit Tools", false, l)
                        .on_press(|_: &mut Panel, _: &mut Tx| crate::quit()),
                ),
        )
}

fn footer(s: &Panel, l: &Look) -> El {
    let (message, color) = match &s.note {
        Some(note) if note.bad => (note.text.as_str(), l.bad),
        Some(note) => (note.text.as_str(), l.ink2),
        None if s.offline && s.signed_in() => ("Can't reach Tools. Trying again…", l.ink3),
        None => ("", l.ink3),
    };
    let quit = s.screen == Screen::SignIn;
    let side = if quit {
        pressable(row(), "quit", "Quit Tools", |_, _| crate::quit())
            .child(text("Quit").font(sans(13.0, 400.0)).color(l.ink2))
    } else {
        pressable(row(), "open-tools", "Open Tools", |_, _| {
            actions::open_tools("/drop")
        })
        .gap(7.0)
        .child(text("Open Tools").font(sans(13.0, 400.0)).color(l.ink2))
        .child(glyph(&look::OUT, 14.0, l.ink2))
    };
    let find = (s.signed_in() && message.is_empty()).then(|| {
        pressable(row(), "find", "Find a link", |_, _| crate::toggle_finder())
            .h(30.0)
            .px(8.0)
            .gap(7.0)
            .items_center()
            .radius(8.0)
            .hover_fill(l.chip)
            .child(glyph(&look::SEARCH, 14.0, l.ink2))
            .child(text("Find a link").font(sans(13.0, 400.0)).color(l.ink2))
            .child(text("⌃⌥Space").font(sans(13.0, 400.0)).color(l.ink3))
    });
    col()
        .w_full()
        .gap(6.0)
        .child(el().w_full().h(1.0).fill(l.line))
        .child(
            row()
                .w_full()
                .min_h(30.0)
                .gap(10.0)
                .pl(if find.is_some() { 0.0 } else { 4.0 })
                .items_center()
                .children(find)
                .child(
                    text(message)
                        .font(sans(12.5, 500.0))
                        .color(color)
                        .max_lines(2)
                        .grow(1.0)
                        .shrink()
                        .min_w(0.0),
                )
                .child(
                    side.h(30.0)
                        .px(8.0)
                        .items_center()
                        .radius(8.0)
                        .hover_fill(l.chip),
                ),
        )
}

// ------------------------------------------------------------------ pieces

fn pressable(
    base: El,
    key: impl Into<String>,
    label: impl Into<String>,
    press: impl Fn(&mut Panel, &mut Tx) + 'static,
) -> El {
    base.key(key.into())
        .role("button")
        .label(label.into())
        .focusable(true)
        .cursor(Cursor::Pointer)
        .on_press(move |s: &mut Panel, tx: &mut Tx| press(s, tx))
}

fn icon_button(
    key: impl Into<String>,
    label: impl Into<String>,
    icon: &'static Icon,
    l: &Look,
    press: impl Fn(&mut Panel, &mut Tx) + 'static,
) -> El {
    pressable(row(), key, label, press)
        .size(28.0, 28.0)
        .center()
        .radius(8.0)
        .hover_fill(l.chip)
        .child(glyph(icon, 16.0, l.ink3))
}

fn small_button(key: &str, label: &'static str, strong: bool, l: &Look) -> El {
    row()
        .key(key.to_owned())
        .role("button")
        .label(label)
        .focusable(true)
        .cursor(Cursor::Pointer)
        .h(28.0)
        .px(11.0)
        .center()
        .radius(8.0)
        .fill(if strong { l.accent } else { l.card })
        .child(text(label).font(sans(12.5, 600.0)).color(if strong {
            Color::WHITE
        } else {
            l.accent_ink
        }))
}
