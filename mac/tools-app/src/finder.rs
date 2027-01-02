//! The Links box: finds a saved link, or saves a pasted one.

use std::{
    collections::{HashMap, HashSet},
    ops::Range,
    sync::{
        Arc,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::Duration,
};

use rune::{Image, ImageCache, Key, KeyEvent, TextEdit, Tx};
use tools_client::Link;

use crate::{actions, model::link_in, with_finder};

/// How many links a search shows.
const LIMIT: u32 = 20;
/// Pictures kept in memory before starting again.
const MAX_PICTURES: usize = 200;

/// The newest search. Older ones stop, and their answers are ignored.
static LATEST: AtomicU64 = AtomicU64::new(0);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    Open,
    /// Show it on the Links page.
    Reveal,
    Copy,
    Save,
}

pub struct Finder {
    pub query: TextEdit,
    pub note: TextEdit,
    pub tags: TextEdit,
    pub results: Vec<Link>,
    /// What `results` are for; None until the first answer.
    pub searched: Option<String>,
    pub picked: usize,
    pub error: Option<String>,
    pub message: Option<&'static str>,
    pub saving: bool,
    pub pictures: HashMap<String, Image>,
    asked: HashSet<String>,
    cache: ImageCache,
    /// Return was pressed before the results came.
    waiting: Option<Act>,
    /// The newest links, shown before anything is typed.
    recent: Vec<Link>,
    #[cfg(test)]
    pub done: Vec<Act>,
}

impl Finder {
    pub fn new() -> Self {
        Finder {
            query: TextEdit::new(""),
            note: TextEdit::new(""),
            tags: TextEdit::new(""),
            results: vec![],
            searched: None,
            picked: 0,
            error: None,
            message: None,
            saving: false,
            pictures: HashMap::new(),
            asked: HashSet::new(),
            // A decoded picture needs the box drawn again.
            cache: ImageCache::new(Arc::new(|| with_finder(|_, _| {}))),
            waiting: None,
            recent: vec![],
            #[cfg(test)]
            done: vec![],
        }
    }

    /// The address in the box, when that's all there is.
    pub fn address(&self) -> Option<&str> {
        link_in(&self.query.text).filter(|link| tidy(link).contains('.'))
    }

    /// The results belong to what's in the box now.
    pub fn settled(&self) -> bool {
        self.searched.as_deref() == Some(self.query.text.trim())
    }

    /// A pasted link that isn't in Links yet.
    pub fn is_new(&self) -> bool {
        self.address().is_some()
            && self.settled()
            && self.results.is_empty()
            && self.error.is_none()
    }

    pub fn show_results(&mut self, query: &str, mut links: Vec<Link>) {
        if let Some(address) = link_in(query) {
            links.retain(|l| tidy(&l.url) == tidy(address));
        } else if query.is_empty() {
            self.recent = links.clone();
        }
        self.results = links;
        self.searched = Some(query.to_owned());
        self.error = None;
        self.picked = self.picked.min(self.results.len().saturating_sub(1));
    }
}

/// An address without the parts that don't change which page it is, roughly
/// as Tools compares them. Tools has the final say when it's saved.
fn tidy(link: &str) -> String {
    let link = link.trim();
    let rest = link.split_once("://").map_or(link, |(_, rest)| rest);
    let host_end = rest.find(['/', '?', '#']).unwrap_or(rest.len());
    let host = rest[..host_end].to_ascii_lowercase();
    let host = host.strip_prefix("www.").unwrap_or(&host);
    let (page, fragment) = match rest[host_end..].split_once('#') {
        Some((page, fragment)) if !fragment.is_empty() => (page, format!("#{fragment}")),
        Some((page, _)) => (page, String::new()),
        None => (&rest[host_end..], String::new()),
    };
    let (path, query) = page.split_once('?').unwrap_or((page, ""));
    let kept: Vec<_> = query
        .split('&')
        .filter(|p| !p.is_empty() && !is_tracking(p.split('=').next().unwrap_or_default()))
        .collect();
    let query = if kept.is_empty() {
        String::new()
    } else {
        format!("?{}", kept.join("&"))
    };
    format!("{host}{}{query}{fragment}", path.trim_end_matches('/'))
}

fn is_tracking(name: &str) -> bool {
    let name = name.to_ascii_lowercase();
    name.starts_with("utm_")
        || matches!(
            name.as_str(),
            "fbclid"
                | "gclid"
                | "dclid"
                | "gbraid"
                | "wbraid"
                | "mc_cid"
                | "mc_eid"
                | "igshid"
                | "si"
                | "ref_src"
                | "_hsenc"
                | "_hsmi"
                | "mkt_tok"
                | "yclid"
                | "msclkid"
        )
}

// ------------------------------------------------------------------- words

pub fn name(link: &Link) -> String {
    match link.title.as_deref().map(str::trim) {
        Some(title) if !title.is_empty() => one_line(title),
        _ => tidy(&link.url),
    }
}

/// The line under the name: who and where, and if the match is somewhere that
/// doesn't show, the words around it.
pub fn detail(link: &Link, query: &str) -> String {
    let mut parts: Vec<String> = link.artist.iter().cloned().collect();
    parts.push(link.site.clone());
    let shown = format!("{} {}", name(link), parts.join(" "));
    let hidden: Vec<_> = words(query)
        .into_iter()
        .filter(|w| matches(&shown, std::slice::from_ref(w)).is_empty())
        .collect();
    if !hidden.is_empty() {
        let tags = link
            .tags
            .iter()
            .map(|t| format!("#{t}"))
            .collect::<Vec<_>>();
        let snippet = link.snippet.as_deref().filter(|s| s.contains('['));
        let found = [
            link.note.as_deref().map(one_line),
            Some(tags.join(" ")),
            snippet.map(|s| one_line(&s.replace(['[', ']'], ""))),
        ]
        .into_iter()
        .flatten()
        .find(|text| !matches(text, &hidden).is_empty());
        parts.extend(found);
    }
    parts.retain(|p| !p.is_empty());
    parts.join(" · ")
}

fn one_line(text: &str) -> String {
    text.split_whitespace().collect::<Vec<_>>().join(" ")
}

pub fn words(query: &str) -> Vec<String> {
    query
        .to_lowercase()
        .split(|c: char| !c.is_alphanumeric())
        .filter(|w| !w.is_empty())
        .map(str::to_owned)
        .collect()
}

/// Where words in `text` start with one of `words`, as byte ranges.
pub fn matches(text: &str, words: &[String]) -> Vec<Range<usize>> {
    let mut found: Vec<Range<usize>> = vec![];
    let mut before = ' ';
    for (at, c) in text.char_indices() {
        let starts = c.is_alphanumeric() && !before.is_alphanumeric();
        before = c;
        if starts && let Some(end) = words.iter().filter_map(|w| prefix(&text[at..], w)).max() {
            found.push(at..at + end);
        }
    }
    found
}
/// How many bytes of `text` match `word`, ignoring case.
fn prefix(text: &str, word: &str) -> Option<usize> {
    let mut left = word;
    for (at, c) in text.char_indices() {
        if left.is_empty() {
            return Some(at);
        }
        for lower in c.to_lowercase() {
            left = left.strip_prefix(lower)?;
        }
    }
    left.is_empty().then_some(text.len())
}

// ------------------------------------------------------------- searching

/// Gets the box ready to be shown.
pub fn reset(s: &mut Finder) {
    for field in [&mut s.query, &mut s.note, &mut s.tags] {
        *field = TextEdit::new("");
    }
    s.results = s.recent.clone();
    s.searched = (!s.recent.is_empty()).then(String::new);
    s.picked = 0;
    s.saving = false;
    search(s, Duration::ZERO);
}

pub fn typed(s: &mut Finder) {
    s.picked = 0;
    search(s, Duration::from_millis(120));
}

fn search(s: &mut Finder, pause: Duration) {
    (s.error, s.message, s.waiting) = (None, None, None);
    let turn = LATEST.fetch_add(1, Ordering::SeqCst) + 1;
    let query = s.query.text.trim().to_owned();
    let asked = s.address().map_or_else(|| query.clone(), tidy);
    let Some(client) = actions::client() else {
        return;
    };
    thread::spawn(move || {
        thread::sleep(pause);
        let current = move || LATEST.load(Ordering::SeqCst) == turn;
        if !current() {
            return;
        }
        let result = client.search_links(&asked, LIMIT);
        with_finder(move |s, tx| {
            if !current() {
                return;
            }
            match result {
                Ok(links) => {
                    s.show_results(&query, links);
                    fetch_pictures(s);
                    if let Some(act) = s.waiting.take() {
                        act_on(s, act, tx);
                    }
                }
                Err(e) => {
                    s.waiting = None;
                    s.error = Some(e.to_string());
                }
            }
        });
    });
}

fn fetch_pictures(s: &mut Finder) {
    let Some(client) = actions::client() else {
        return;
    };
    if s.asked.len() > MAX_PICTURES {
        s.asked.clear();
        s.pictures.clear();
    }
    let wanted: Vec<_> = s
        .results
        .iter()
        .filter_map(|l| l.image.clone())
        .filter(|path| s.asked.insert(path.clone()))
        .collect();
    for some in wanted.chunks(wanted.len().div_ceil(4).max(1)) {
        let (client, some) = (client.clone(), some.to_vec());
        thread::spawn(move || {
            for path in some {
                let bytes = client.link_picture(&path);
                with_finder(move |s, _| match bytes {
                    Ok(bytes) => {
                        let picture = s.cache.load(bytes);
                        s.pictures.insert(path, picture);
                    }
                    Err(_) => drop(s.asked.remove(&path)),
                });
            }
        });
    }
}

// ----------------------------------------------------------------- acting

/// Keys in the search field. Returns false to leave one to the field.
pub fn key(s: &mut Finder, key: &KeyEvent, tx: &mut Tx) -> bool {
    let count = s.results.len();
    let act = match key.key {
        Key::Down if count > 0 => {
            pick(s, (s.picked + 1) % count, tx);
            return true;
        }
        Key::Up if count > 0 => {
            pick(s, (s.picked + count - 1) % count, tx);
            return true;
        }
        Key::Enter if key.mods.cmd => Act::Reveal,
        Key::Enter => Act::Open,
        // With text selected, ⌘C copies that as usual.
        _ if key.is_command('c') && s.query.selected().is_empty() => Act::Copy,
        _ => return false,
    };
    act_on(s, act, tx);
    true
}

fn pick(s: &mut Finder, at: usize, tx: &mut Tx) {
    s.picked = at;
    s.message = None;
    tx.scroll_into_view(format!("link-{}", s.results[at].id));
}

pub fn act_on(s: &mut Finder, act: Act, tx: &mut Tx) {
    if !s.settled() && act != Act::Save {
        // The results are for something typed earlier; don't open the wrong one.
        if s.error.is_none() {
            s.waiting = Some(act);
        }
        return;
    }
    let act = if s.is_new() && act == Act::Open {
        Act::Save
    } else {
        act
    };
    if act != Act::Save && s.results.get(s.picked).is_none() {
        return;
    }
    #[cfg(test)]
    s.done.push(act);
    #[cfg(not(test))]
    perform(s, act, tx);
    #[cfg(test)]
    let _ = tx;
}

#[cfg_attr(test, allow(dead_code))]
fn perform(s: &mut Finder, act: Act, tx: &mut Tx) {
    if act == Act::Save {
        return save(s);
    }
    let Some(link) = s.results.get(s.picked) else {
        return;
    };
    match act {
        Act::Copy => {
            tx.copy(link.url.clone());
            s.message = Some("Copied");
        }
        Act::Reveal => actions::open_tools(&format!("/links?id={}", link.id)),
        _ => {
            if let Some(url) = link_in(&link.url) {
                actions::open_link(url);
                let id = link.id.clone();
                thread::spawn(move || actions::client().map(|c| c.link_opened(&id)));
            }
        }
    }
}

#[cfg_attr(test, allow(dead_code))]
fn save(s: &mut Finder) {
    let (Some(client), Some(url), false) = (actions::client(), s.address(), s.saving) else {
        return;
    };
    let (url, query) = (url.to_owned(), s.query.text.clone());
    let (note, tags) = (s.note.text.clone(), s.tags.text.clone());
    s.saving = true;
    s.error = None;
    thread::spawn(move || {
        let result = client.save_link(&url, &note, &tags);
        let worked = result.is_ok();
        let turn = LATEST.load(Ordering::SeqCst);
        with_finder(move |s, _| {
            s.saving = false;
            if s.query.text != query {
                return;
            }
            match result {
                Ok(saved) => {
                    s.results = vec![saved.link];
                    s.picked = 0;
                    s.message = Some(if saved.existed {
                        "Already in Links"
                    } else {
                        "Saved"
                    });
                }
                Err(e) => s.error = Some(e.to_string()),
            }
        });
        if worked {
            thread::sleep(Duration::from_millis(1100));
            // Left open if something else has been typed since.
            if LATEST.load(Ordering::SeqCst) == turn {
                crate::hide_finder();
            }
        }
    });
}

#[cfg(test)]
#[path = "finder_tests.rs"]
mod tests;
