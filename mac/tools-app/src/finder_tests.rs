use rune::{Env, Mods, Runtime};

use super::*;
use crate::finder_view::{WINDOW, finder};

fn link(id: &str, url: &str, title: &str) -> Link {
    Link {
        id: id.into(),
        url: url.into(),
        title: Some(title.into()),
        site: tidy(url).split('/').next().unwrap().into(),
        ..Link::default()
    }
}
fn open(query: &str, links: Vec<Link>) -> Runtime<Finder> {
    let mut s = Finder::new();
    s.query = TextEdit::new(query);
    s.show_results(query, links);
    let env = Env {
        system_dark: false,
        scale: 2.0,
    };
    let mut rt = Runtime::new(s, finder, WINDOW, env);
    rt.frame(0.0);
    rt.update(|s, tx| {
        s.query.focused = true;
        tx.focus("query", false);
    });
    rt.frame(0.1);
    rt
}
fn press(rt: &mut Runtime<Finder>, key: Key, cmd: bool) {
    let mods = Mods {
        cmd,
        logo: cmd,
        ..Mods::default()
    };
    rt.key(KeyEvent { key, mods });
    rt.frame(0.1);
}
fn two() -> Vec<Link> {
    vec![
        link("a", "https://a.com/", "Gold"),
        link("b", "https://b.com/", "Mother"),
    ]
}

#[test]
fn keys_work_while_the_cursor_is_in_the_box() {
    let mut rt = open("o", two());
    press(&mut rt, Key::Down, false);
    assert_eq!(rt.state.picked, 1);
    press(&mut rt, Key::Down, false);
    assert_eq!(rt.state.picked, 0);
    press(&mut rt, Key::Up, false);
    assert_eq!(rt.state.picked, 1);
    press(&mut rt, Key::Enter, false);
    press(&mut rt, Key::Enter, true);
    press(&mut rt, Key::Command('c'), true);
    assert_eq!(rt.state.done, [Act::Open, Act::Reveal, Act::Copy]);
}

#[test]
fn clicking_a_link_opens_that_one() {
    let mut rt = open("o", two());
    let (x, y) = rt.find("link-b").unwrap();
    rt.pointer_down(x, y);
    rt.pointer_up(x, y);
    rt.frame(0.1);
    assert_eq!((rt.state.picked, &rt.state.done[..]), (1, &[Act::Open][..]));
}

#[test]
fn return_waits_for_results_that_match_what_was_typed() {
    let mut rt = open("o", two());
    press(&mut rt, Key::Text("z".into()), false);
    assert_eq!(rt.state.query.text, "oz");
    press(&mut rt, Key::Enter, false);
    assert!(rt.state.done.is_empty());
    assert_eq!(rt.state.waiting, Some(Act::Open));
}

#[test]
fn a_new_address_is_saved_and_a_known_one_is_opened() {
    let pasted = "https://www.a.com/?utm_source=x";
    let mut rt = open(pasted, two());
    assert_eq!(rt.state.results.len(), 1);
    press(&mut rt, Key::Enter, false);
    assert_eq!(rt.state.done, [Act::Open]);

    let mut rt = open("https://a.com/other", two());
    assert!(rt.state.is_new());
    press(&mut rt, Key::Tab, false);
    press(&mut rt, Key::Text("n".into()), false);
    assert_eq!(rt.state.note.text, "n");
    press(&mut rt, Key::Enter, false);
    assert_eq!(rt.state.done, [Act::Save]);
}

#[test]
fn addresses_are_compared_as_tools_does() {
    for (a, b, same) in [
        ("https://A.com/x/", "http://www.a.com/x", true),
        (
            "https://a.com/?utm_source=q&b=1#",
            "https://a.com?b=1",
            true,
        ),
        ("https://a.com/?p=1", "https://a.com/?p=2", false),
        ("https://a.com/#/one", "https://a.com/#/two", false),
        ("https://a.com/X", "https://a.com/x", false),
    ] {
        assert_eq!(tidy(a) == tidy(b), same, "{a} {b}");
    }
}

#[test]
fn matched_words_are_marked_whatever_their_case() {
    let at = |text: &str, query: &str| -> Vec<String> {
        matches(text, &words(query))
            .into_iter()
            .map(|r| text[r].to_owned())
            .collect()
    };
    assert_eq!(at("Cleo Sol · Solange", "sol"), ["Sol", "Sol"]);
    assert_eq!(at("ÉCOLE İstanbul école", "éco"), ["ÉCO", "éco"]);
    assert_eq!(at("console", "sol"), [""; 0]);
    assert_eq!(at("👀 Night out", "night o"), ["Night", "o"]);
}

#[test]
fn the_detail_shows_why_it_matched_only_when_needed() {
    let mut l = link("a", "https://a.com/", "Gold");
    l.artist = Some("Cleo Sol".into());
    l.note = Some("for the\nwedding".into());
    l.snippet = Some("the best [record] of the year".into());
    assert_eq!(detail(&l, "gold cleo"), "Cleo Sol · a.com");
    assert_eq!(detail(&l, "gold wed"), "Cleo Sol · a.com · for the wedding");
    assert_eq!(
        detail(&l, "record"),
        "Cleo Sol · a.com · the best record of the year"
    );
}
