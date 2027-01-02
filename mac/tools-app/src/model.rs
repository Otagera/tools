//! What the panel shows, and how items read in it. Nothing here touches the
//! network or the screen.

use std::{
    collections::HashMap,
    path::{Path, PathBuf},
    sync::Arc,
};

use jiff::{Timestamp, tz::TimeZone};
use rune::TextEdit;
use tools_client::{Cancel, DropItem, Kind};

/// How many items the panel keeps.
const KEEP: usize = 50;

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Screen {
    /// Reading the saved token.
    Starting,
    SignIn,
    Items,
    Settings,
    Shortcuts,
}

/// A file on its way to Tools.
pub struct Job {
    pub id: u64,
    pub path: PathBuf,
    pub name: String,
    pub done: u64,
    pub total: u64,
    pub error: Option<String>,
    pub cancel: Cancel,
    /// Keeps a pasted picture's temporary file until it's sent.
    pub temp: Option<Arc<tempfile::TempDir>>,
}
impl Job {
    /// None until it starts.
    pub fn percent(&self) -> Option<u64> {
        (self.total > 0).then(|| (self.done * 100 / self.total).min(100))
    }
}

pub struct Note {
    pub id: u64,
    pub text: String,
    pub bad: bool,
}

pub struct Panel {
    pub screen: Screen,
    pub compose: TextEdit,
    pub token: TextEdit,
    pub checking: bool,
    /// What Tools calls this Mac.
    pub device: String,
    pub items: Vec<DropItem>,
    pub loaded: bool,
    pub offline: bool,
    pub jobs: Vec<Job>,
    /// Files being downloaded, and where finished ones went.
    pub saving: HashMap<String, u64>,
    pub saved: HashMap<String, PathBuf>,
    pub hot: Option<String>,
    pub dragging: bool,
    pub note: Option<Note>,
    pub open_at_login: bool,
}

impl Panel {
    pub fn new() -> Self {
        Panel {
            screen: Screen::Starting,
            compose: TextEdit::new(""),
            token: TextEdit::new("").secure(),
            checking: false,
            device: String::new(),
            items: vec![],
            loaded: false,
            offline: false,
            jobs: vec![],
            saving: HashMap::new(),
            saved: HashMap::new(),
            hot: None,
            dragging: false,
            note: None,
            open_at_login: false,
        }
    }

    pub fn signed_in(&self) -> bool {
        matches!(
            self.screen,
            Screen::Items | Screen::Settings | Screen::Shortcuts
        )
    }

    pub fn set_items(&mut self, mut items: Vec<DropItem>) {
        items.sort_by(|a, b| b.created_at.cmp(&a.created_at));
        items.truncate(KEEP);
        self.items = items;
        self.loaded = true;
        self.offline = false;
    }

    /// Adds an item, or replaces it if it's already listed.
    pub fn put(&mut self, item: DropItem) {
        if let Some(old) = self.items.iter_mut().find(|i| i.id == item.id) {
            *old = item;
            return;
        }
        let at = self
            .items
            .partition_point(|i| i.created_at > item.created_at);
        self.items.insert(at, item);
        self.items.truncate(KEEP);
    }

    /// Changes an item only if it's listed: an old one may have been edited.
    pub fn update(&mut self, item: DropItem) {
        if self.items.iter().any(|i| i.id == item.id) {
            self.put(item);
        }
    }

    pub fn remove(&mut self, id: &str) {
        self.items.retain(|i| i.id != id);
        self.saved.remove(id);
    }

    pub fn job(&mut self, id: u64) -> Option<&mut Job> {
        self.jobs.iter_mut().find(|j| j.id == id)
    }
}

/// The web address, when that's all the text is.
pub fn link_in(text: &str) -> Option<&str> {
    let text = text.trim();
    let scheme = text.split_once("://")?.0.to_ascii_lowercase();
    let whole = !text.contains(|c: char| c.is_whitespace() || c.is_control());
    (matches!(scheme.as_str(), "http" | "https") && whole).then_some(text)
}

/// One line that says what an item is.
pub fn title(item: &DropItem) -> String {
    let raw = match item.kind {
        Kind::File => item.name.as_deref().unwrap_or("File"),
        Kind::Text => item.text.as_deref().unwrap_or_default(),
    };
    let raw = match link_in(raw) {
        Some(link) => {
            let bare = link.split_once("://").map_or(link, |(_, rest)| rest);
            bare.strip_prefix("www.")
                .unwrap_or(bare)
                .trim_end_matches('/')
        }
        None => raw,
    };
    let mut line = String::new();
    for word in raw.split_whitespace() {
        if !line.is_empty() {
            line.push(' ');
        }
        line.push_str(word);
        if line.len() > 200 {
            break;
        }
    }
    line
}

pub fn meta(item: &DropItem, device: &str, now: Timestamp, tz: &TimeZone) -> String {
    let who = if item.device == device {
        "You"
    } else {
        &item.device
    };
    let mut parts = vec![who.to_owned(), when(&item.created_at, now, tz)];
    if item.kind == Kind::File {
        if !item.local {
            parts.push("expired".into());
        } else if let Some(size) = item.size {
            parts.push(size_label(size));
        }
    }
    parts.retain(|p| !p.is_empty());
    parts.join(" · ")
}

/// "14:05" today, then "Yesterday", "18 Dec", "18 Dec 2025".
fn when(created: &str, now: Timestamp, tz: &TimeZone) -> String {
    let Ok(at) = created.parse::<Timestamp>() else {
        return String::new();
    };
    let (at, now) = (at.to_zoned(tz.clone()), now.to_zoned(tz.clone()));
    let format = if at.date() == now.date() {
        "%H:%M"
    } else if now.date().yesterday().is_ok_and(|d| d == at.date()) {
        "Yesterday"
    } else if at.year() == now.year() || now.date().duration_since(at.date()).as_hours() < 24 * 180
    {
        "%-d %b"
    } else {
        "%-d %b %Y"
    };
    at.strftime(format).to_string()
}

pub fn size_label(bytes: u64) -> String {
    const KB: f64 = 1024.0;
    let n = bytes as f64;
    match bytes {
        0..1024 => format!("{bytes} B"),
        1024..1_048_576 => format!("{:.0} KB", n / KB),
        1_048_576..1_073_741_824 => format!("{:.1} MB", n / KB / KB),
        _ => format!("{:.2} GB", n / KB / KB / KB),
    }
}

/// A notification to post.
#[derive(Debug, PartialEq)]
pub struct Notice {
    pub id: String,
    pub title: String,
    pub body: String,
    pub actions: Vec<(&'static str, &'static str)>,
}

/// Past this many at once (after a long sleep), one notification covers them all.
const SEPARATE: usize = 3;

/// What to notify about: only items this Mac didn't send itself.
pub fn notices(items: &[DropItem], device: &str) -> Vec<Notice> {
    let theirs: Vec<_> = items.iter().filter(|i| i.device != device).collect();
    if theirs.len() > SEPARATE {
        return vec![Notice {
            id: "drop-many".into(),
            title: format!("{} things arrived", theirs.len()),
            body: theirs
                .iter()
                .rev()
                .take(3)
                .map(|i| title(i))
                .collect::<Vec<_>>()
                .join("\n"),
            actions: vec![],
        }];
    }
    theirs
        .into_iter()
        .map(|i| Notice {
            id: format!("drop-{}", i.id),
            title: format!("From {}", i.device),
            body: match i.kind {
                Kind::File => format!("{} · {}", title(i), size_label(i.size.unwrap_or(0))),
                Kind::Text => title(i),
            },
            actions: match i.kind {
                Kind::File => vec![("save", "Save to Downloads")],
                Kind::Text if link_in(i.text.as_deref().unwrap_or_default()).is_some() => {
                    vec![("open", "Open"), ("copy", "Copy")]
                }
                Kind::Text => vec![("copy", "Copy")],
            },
        })
        .collect()
}

pub fn file_name(path: &Path) -> String {
    path.file_name()
        .unwrap_or_default()
        .to_string_lossy()
        .into_owned()
}

#[cfg(test)]
#[path = "model_tests.rs"]
mod tests;
