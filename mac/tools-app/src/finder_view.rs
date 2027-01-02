//! How the Links box looks.

use rune::{
    Color, Cursor, Cx, El, ScrollSpec, Span, SurfaceFit, TextEdit, Tx, col, el, rich, row, text,
    text_input,
};
use tools_client::Link;

use crate::{
    finder::{self, Act, Finder, detail, matches, name, words},
    look::{self, Look, glass, glyph, look, sans, serif},
};

const WIDTH: f32 = 660.0;
const FIELD: f32 = 64.0;
const ROW: f32 = 64.0;
const GAP: f32 = 2.0;
/// Rows before the list scrolls.
const ROWS: usize = 6;
const HINTS: f32 = 42.0;
const FORM: f32 = 186.0;
/// Room around the glass for its shadow.
const MARGIN: f32 = 40.0;
pub const WINDOW: (f32, f32) = (
    WIDTH + 2.0 * MARGIN,
    FIELD + list_height(ROWS) + HINTS + 2.0 + 2.0 * MARGIN,
);

const fn list_height(rows: usize) -> f32 {
    rows as f32 * (ROW + GAP) - GAP + 16.0
}

pub fn finder(s: &Finder, cx: &mut Cx<Finder>) -> El {
    let l = look(cx.system_dark());
    let (body, height) = if s.is_new() {
        (form(s, &l), FORM)
    } else if s.results.is_empty() {
        (nothing(s, &l), 76.0)
    } else {
        (list(s, &l), list_height(s.results.len().min(ROWS)))
    };
    let line = || el().w_full().h(1.0).fill(l.line);
    let sheet = col()
        .on_press(|_: &mut Finder, _: &mut Tx| {})
        .child(field(s, &l))
        .child(line())
        .child(body.w_full().h(height))
        .child(line())
        .child(hints(s, &l));
    let size = (WIDTH, FIELD + height + HINTS + 2.0);
    // The window is taller than a short list; a click beside the sheet closes it.
    glass(size, (MARGIN, MARGIN), 26.0, &l, sheet)
        .on_press(|_: &mut Finder, _: &mut Tx| crate::hide_finder())
}

fn field(s: &Finder, l: &Look) -> El {
    let icon = if s.address().is_some() {
        &look::LINK
    } else {
        &look::SEARCH
    };
    row()
        .w_full()
        .h(FIELD)
        .px(20.0)
        .gap(14.0)
        .items_center()
        .child(glyph(icon, 22.0, l.ink3))
        .child(
            text_input(&s.query, sans(21.0, 400.0))
                .key("query")
                .label("Search Links, or paste a link to save")
                .single_line()
                .grow(1.0)
                .color(l.ink)
                .placeholder("Search Links, or paste a link to save", l.ink3)
                .on_edit(|s: &mut Finder| &mut s.query)
                .on_input_key(finder::key)
                .on_input_change(|s: &mut Finder, _| finder::typed(s)),
        )
}

fn nothing(s: &Finder, l: &Look) -> El {
    let (message, color) = match &s.error {
        Some(error) => (error.clone(), l.bad),
        None if !s.settled() && s.address().is_some() => {
            ("Checking if it’s in Links…".into(), l.ink3)
        }
        None if !s.settled() => ("Searching…".into(), l.ink3),
        None if s.query.text.trim().is_empty() => ("No saved links yet.".into(), l.ink3),
        None => ("Nothing in Links matches that.".into(), l.ink3),
    };
    col().center().px(20.0).child(
        text(message)
            .font(sans(14.0, 400.0))
            .color(color)
            .truncate(),
    )
}

fn list(s: &Finder, l: &Look) -> El {
    let words = words(s.searched.as_deref().unwrap_or_default());
    let rows = s
        .results
        .iter()
        .enumerate()
        .map(|(at, link)| result(s, at, link, &words, l));
    col()
        .key("links")
        .role("listbox")
        .label("Links")
        .padding(8.0)
        .gap(GAP)
        .children(rows)
        .scroll(ScrollSpec::default())
}

fn result(s: &Finder, at: usize, link: &Link, words: &[String], l: &Look) -> El {
    let on = at == s.picked;
    let picture = link
        .image
        .as_ref()
        .and_then(|path| s.pictures.get(path))
        .filter(|p| p.size().is_some());
    let square = row().size(48.0, 48.0).radius(8.0).clip_rounded(8.0);
    let square = match picture {
        Some(picture) => square.pixels_fit(picture.pixels(), SurfaceFit::Fill),
        None => square
            .center()
            .fill(l.chip)
            .child(glyph(&look::LINK, 20.0, l.ink2)),
    };
    let marked = |line: String, size, weight, color| {
        let spans = matches(&line, words)
            .into_iter()
            .map(|r| Span {
                bg: Some(l.mark),
                ..Span::new(r.start, r.end)
            })
            .collect();
        rich(line, spans)
            .font(sans(size, weight))
            .color(color)
            .truncate()
    };
    row()
        .key(format!("link-{}", link.id))
        .role("option")
        .label(name(link))
        .a11y_selected(on)
        .cursor(Cursor::Pointer)
        .on_press(move |s: &mut Finder, tx: &mut Tx| {
            s.picked = at;
            finder::act_on(s, Act::Open, tx);
        })
        .w_full()
        .h(ROW)
        .px(8.0)
        .gap(14.0)
        .items_center()
        .radius(12.0)
        .fill(if on { l.pick } else { Color::WHITE.alpha(0.0) })
        .hover_fill(l.chip)
        .child(square)
        .child(
            col()
                .gap(2.0)
                .grow(1.0)
                .shrink()
                .min_w(0.0)
                .child(marked(name(link), 15.0, 600.0, l.ink))
                .child(marked(
                    detail(link, s.searched.as_deref().unwrap_or_default()),
                    13.0,
                    400.0,
                    l.ink3,
                )),
        )
}

fn form(s: &Finder, l: &Look) -> El {
    let input = |label: &'static str,
                 hint: &'static str,
                 edit: &TextEdit,
                 get: fn(&mut Finder) -> &mut TextEdit| {
        row()
            .w_full()
            .gap(12.0)
            .items_center()
            .child(text(label).font(sans(13.0, 400.0)).color(l.ink3).w(44.0))
            .child(
                row()
                    .grow(1.0)
                    .h(38.0)
                    .px(12.0)
                    .items_center()
                    .radius(10.0)
                    .fill(l.card)
                    .child(
                        text_input(edit, sans(14.0, 400.0))
                            .key(label)
                            .label(label)
                            .single_line()
                            .grow(1.0)
                            .color(l.ink)
                            .placeholder(hint, l.ink3)
                            .on_edit(get)
                            .on_submit(|s: &mut Finder, tx: &mut Tx| {
                                finder::act_on(s, Act::Save, tx)
                            }),
                    ),
            )
    };
    let save = row()
        .key("save")
        .role("button")
        .label("Save")
        .focusable(true)
        .cursor(Cursor::Pointer)
        .on_press(|s: &mut Finder, tx: &mut Tx| finder::act_on(s, Act::Save, tx))
        .h(36.0)
        .px(18.0)
        .center()
        .radius(10.0)
        .fill(l.accent)
        .child(
            text(if s.saving { "Saving…" } else { "Save" })
                .font(sans(14.0, 600.0))
                .color(Color::WHITE),
        );
    let tags = input("Tags", "Separated by commas", &s.tags, |s| &mut s.tags);
    col()
        .px(20.0)
        .py(16.0)
        .gap(12.0)
        .child(
            col()
                .gap(2.0)
                .child(text("Save this link").font(serif(23.0)).color(l.ink))
                .child(
                    text("It isn’t in Links yet.")
                        .font(sans(13.5, 400.0))
                        .color(l.ink2),
                ),
        )
        .child(input("Note", "Why you’re keeping it", &s.note, |s| {
            &mut s.note
        }))
        .child(tags.child(save))
}

fn hints(s: &Finder, l: &Look) -> El {
    let keys: &[(&str, &str)] = match (s.is_new(), s.results.is_empty()) {
        (true, _) => &[("return", "Save"), ("tab", "Add a note"), ("esc", "Close")],
        (_, true) => &[("esc", "Close")],
        _ => &[
            ("return", "Open"),
            ("⌘C", "Copy link"),
            ("⌘ return", "Show in Tools"),
        ],
    };
    let word = |t: &str, color| text(t).font(sans(12.5, 400.0)).color(color);
    let side = match (&s.error, s.message) {
        (Some(error), _) if !s.results.is_empty() => Some((error.as_str(), l.bad)),
        (_, Some(message)) => Some((message, l.ink)),
        _ => None,
    };
    row()
        .w_full()
        .h(HINTS)
        .px(20.0)
        .gap(20.0)
        .items_center()
        .children(keys.iter().map(|(key, does)| {
            row()
                .gap(7.0)
                .items_center()
                .child(word(key, l.ink2))
                .child(word(does, l.ink3))
        }))
        .child(el().grow(1.0))
        .children(side.map(|(t, color)| text(t).font(sans(12.5, 600.0)).color(color)))
}
