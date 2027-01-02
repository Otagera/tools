//! What the app does. Anything slow runs on its own thread and reports back
//! to the panel.

use std::{
    fs,
    path::{Path, PathBuf},
    process::{Command, Stdio},
    sync::{
        Arc, Mutex,
        atomic::{AtomicU64, Ordering},
    },
    thread,
    time::{Duration, Instant},
};

use rune::{ClipboardContent, TextEdit, Tx};
use serde::{Deserialize, Serialize};
use tools_client::{Cancel, Client, DEFAULT_URL, DropItem, Error, Feed, FeedEvent, Kind, Seen};

use crate::{
    APP_ID,
    finder::Finder,
    model::{Job, Note, Panel, Screen, file_name, link_in, notices, title},
    notify, with_panel,
};

/// The signed-in connection, and the feed that keeps the panel up to date.
struct Session {
    client: Client,
    _feed: Feed,
}
static SESSION: Mutex<Option<Session>> = Mutex::new(None);
/// Goes up at each sign-in or sign-out, so events from an old feed are ignored.
static ERA: AtomicU64 = AtomicU64::new(0);
static NEXT: AtomicU64 = AtomicU64::new(1);
/// Files go up one at a time.
static SENDING: Mutex<()> = Mutex::new(());

fn next_id() -> u64 {
    NEXT.fetch_add(1, Ordering::Relaxed)
}
pub fn client() -> Option<Client> {
    lock(&SESSION).as_ref().map(|s| s.client.clone())
}
fn lock<T>(m: &Mutex<T>) -> std::sync::MutexGuard<'_, T> {
    m.lock().unwrap_or_else(|e| e.into_inner())
}

/// Where Tools is. `TOOLS_URL` and `TOOLS_TOKEN` point the app at a test
/// server, as they do for the `tools` command.
fn base() -> String {
    std::env::var("TOOLS_URL").unwrap_or_else(|_| DEFAULT_URL.into())
}

// ------------------------------------------------------------ kept on disk

#[derive(Default, Serialize, Deserialize)]
struct Kept {
    device: String,
    /// The newest item already reported, so a restart catches up too.
    mark: Option<String>,
}
fn kept_path() -> Option<PathBuf> {
    let home = std::env::home_dir()?;
    let folder = std::env::var("TOOLS_APP_DATA")
        .map(PathBuf::from)
        .unwrap_or_else(|_| home.join("Library/Application Support").join(APP_ID));
    Some(folder.join("state.json"))
}
fn read_kept() -> Kept {
    kept_path()
        .and_then(|p| fs::read(p).ok())
        .and_then(|b| serde_json::from_slice(&b).ok())
        .unwrap_or_default()
}
fn write_kept(kept: &Kept) {
    let write = || -> Option<()> {
        let path = kept_path()?;
        let folder = path.parent()?;
        fs::create_dir_all(folder).ok()?;
        let file = tempfile::NamedTempFile::new_in(folder).ok()?;
        serde_json::to_writer(&file, kept).ok()?;
        file.persist(&path).ok().map(drop)
    };
    if write().is_none() {
        eprintln!("tools: couldn't save the app's state");
    }
}

// -------------------------------------------------------- signing in and out

/// At launch: carry on with the saved token, or ask for one.
pub fn start() {
    thread::spawn(|| {
        let token = match std::env::var("TOOLS_TOKEN") {
            Ok(token) => Ok(Some(token)),
            Err(_) => tools_client::load_token(APP_ID),
        };
        match token {
            Ok(Some(token)) => connect(Client::new(&base(), &token), read_kept()),
            Ok(None) => with_panel(|s, _| s.screen = Screen::SignIn),
            Err(e) => {
                with_panel(|s, _| s.screen = Screen::SignIn);
                note(e.to_string(), true);
            }
        }
    });
}

pub fn sign_in(s: &mut Panel) {
    let token = s.token.text.trim().to_owned();
    if s.checking || token.is_empty() {
        return;
    }
    if !token.starts_with("tl_") {
        return set_note(s, "That isn't a Tools token. They start with tl_.", true);
    }
    s.checking = true;
    s.note = None;
    thread::spawn(move || {
        let client = Client::new(&base(), &token);
        let result = client.status().and_then(|status| {
            tools_client::save_token(APP_ID, &token)?;
            Ok(status.device)
        });
        with_panel(|s, _| s.checking = false);
        match result {
            Ok(device) => {
                let kept = Kept { device, mark: None };
                write_kept(&kept);
                with_panel(|s, _| s.token = TextEdit::new("").secure());
                connect(client, kept);
            }
            Err(e) => note(e.to_string(), true),
        }
    });
}

fn connect(client: Client, kept: Kept) {
    let era = ERA.fetch_add(1, Ordering::SeqCst) + 1;
    let device = kept.device.clone();
    with_panel(move |s, _| {
        s.device = device;
        s.screen = Screen::Items;
    });
    notify::ask();
    let (checker, mut kept) = (client.clone(), kept);
    let seen = Seen::since(kept.mark.clone());
    // Held until the session is stored, in case the feed ends it straight away.
    let mut session = lock(&SESSION);
    let feed = Feed::start(client.clone(), seen, move |event, mark| {
        if ERA.load(Ordering::SeqCst) != era {
            return;
        }
        if kept.mark.as_deref() != mark {
            kept.mark = mark.map(str::to_owned);
            write_kept(&kept);
        }
        // The token may have been given a new device name since.
        if matches!(event, FeedEvent::Online(_))
            && let Ok(status) = checker.status()
            && status.device != kept.device
        {
            kept.device = status.device;
            write_kept(&kept);
            let device = kept.device.clone();
            with_panel(|s, _| s.device = device);
        }
        on_feed(event, &kept.device);
    });
    *session = Some(Session {
        client,
        _feed: feed,
    });
}

fn on_feed(event: FeedEvent, device: &str) {
    match event {
        FeedEvent::Online(items) => with_panel(|s, _| s.set_items(items)),
        FeedEvent::New(items) => {
            for notice in notices(&items, device) {
                notify::post(&notice);
            }
            with_panel(|s, _| items.into_iter().for_each(|i| s.put(i)));
        }
        FeedEvent::Updated(item) => with_panel(|s, _| s.update(item)),
        FeedEvent::Removed(id) => {
            notify::remove(&id);
            with_panel(move |s, _| s.remove(&id));
        }
        FeedEvent::Offline(_) => with_panel(|s, _| s.offline = true),
        FeedEvent::SignedOut => {
            leave();
            note("Tools no longer accepts this token. Paste a new one.", true);
        }
    }
}

/// Forgets the token and everything shown.
pub fn sign_out() {
    thread::spawn(|| {
        if let Err(e) = tools_client::delete_token(APP_ID) {
            return note(e.to_string(), true);
        }
        leave();
    });
}
fn leave() {
    ERA.fetch_add(1, Ordering::SeqCst);
    // Dropped after the lock is released; the feed's own thread may call this.
    let old = lock(&SESSION).take();
    drop(old);
    if let Some(path) = kept_path() {
        let _ = fs::remove_file(path);
    }
    crate::hide_finder();
    crate::with_finder(|s, _| *s = Finder::new());
    with_panel(|s, _| {
        s.jobs.iter().for_each(|j| j.cancel.cancel());
        let open_at_login = s.open_at_login;
        *s = Panel::new();
        s.screen = Screen::SignIn;
        s.open_at_login = open_at_login;
    });
}

// ------------------------------------------------------------------- notes

/// A short message at the bottom of the panel, which goes away by itself.
pub fn note(text: impl Into<String>, bad: bool) {
    let text = text.into();
    with_panel(move |s, _| set_note(s, text, bad));
}
pub fn set_note(s: &mut Panel, text: impl Into<String>, bad: bool) {
    let id = next_id();
    s.note = Some(Note {
        id,
        text: text.into(),
        bad,
    });
    thread::spawn(move || {
        thread::sleep(Duration::from_secs(if bad { 8 } else { 3 }));
        with_panel(move |s, _| {
            if s.note.as_ref().is_some_and(|n| n.id == id) {
                s.note = None;
            }
        });
    });
}

// ----------------------------------------------------------------- sending

pub fn send_typed(s: &mut Panel) {
    let text = s.compose.text.clone();
    if text.trim().is_empty() {
        return;
    }
    s.compose = TextEdit::new("");
    s.compose.focused = true;
    send_text(s, text);
}

fn send_text(s: &mut Panel, text: String) {
    let Some(client) = client() else {
        return set_note(s, "Sign in first.", true);
    };
    thread::spawn(move || match client.send_text(&text) {
        Ok(item) => {
            with_panel(|s, _| s.put(item));
            note("Sent", false);
        }
        Err(e) => {
            // Don't lose what was typed, unless something new is there now.
            with_panel(move |s, _| {
                if s.signed_in() && s.compose.text.is_empty() {
                    s.compose = TextEdit::new(&text);
                }
            });
            note(e.to_string(), true);
        }
    });
}

/// Sends what's on the clipboard: files, else text, else a picture.
pub fn send_clipboard(s: &mut Panel, clipboard: &ClipboardContent) {
    if !s.signed_in() {
        return;
    }
    if !clipboard.files().is_empty() {
        return send_files(s, clipboard.files());
    }
    if !clipboard.text().trim().is_empty() {
        return send_text(s, clipboard.text().to_owned());
    }
    let Some(image) = clipboard.image() else {
        return set_note(s, "There's nothing on the clipboard to send.", true);
    };
    let name = jiff::Zoned::now()
        .strftime("Clipboard %Y-%m-%d at %H.%M.%S.png")
        .to_string();
    let saved = tempfile::tempdir().and_then(|dir| {
        let path = dir.path().join(name);
        fs::write(&path, image.png())?;
        Ok((path, dir))
    });
    match saved {
        Ok((path, dir)) => start_job(s, path, Some(Arc::new(dir))),
        Err(e) => set_note(s, e.to_string(), true),
    }
}

pub fn send_files(s: &mut Panel, files: &[PathBuf]) {
    if !s.signed_in() {
        return set_note(s, "Sign in first.", true);
    }
    s.screen = Screen::Items;
    for path in files {
        start_job(s, path.clone(), None);
    }
}

fn start_job(s: &mut Panel, path: PathBuf, temp: Option<Arc<tempfile::TempDir>>) {
    let Some(client) = client() else { return };
    let (id, cancel) = (next_id(), Cancel::default());
    s.jobs.push(Job {
        id,
        name: file_name(&path),
        path: path.clone(),
        done: 0,
        total: 0,
        error: None,
        cancel: cancel.clone(),
        temp: temp.clone(),
    });
    thread::spawn(move || {
        let _keep = temp;
        let _turn = lock(&SENDING);
        if cancel.is_cancelled() {
            return;
        }
        let mut shown = Instant::now() - Duration::from_secs(1);
        let result = client.send_file(&path, &cancel, &mut |done, total| {
            if done < total && shown.elapsed() < Duration::from_millis(80) {
                return;
            }
            shown = Instant::now();
            with_panel(move |s, _| {
                if let Some(job) = s.job(id) {
                    (job.done, job.total) = (done, total);
                }
            });
        });
        with_panel(move |s, _| match result {
            Ok(item) => {
                s.jobs.retain(|j| j.id != id);
                set_note(s, format!("Sent {}", title(&item)), false);
                s.put(item);
            }
            Err(Error::Cancelled) => s.jobs.retain(|j| j.id != id),
            Err(e) => {
                if let Some(job) = s.job(id) {
                    job.error = Some(e.to_string());
                }
            }
        });
    });
}

/// Stops a file being sent, or clears one that failed.
pub fn drop_job(s: &mut Panel, id: u64) {
    if let Some(job) = s.job(id) {
        job.cancel.cancel();
    }
    s.jobs.retain(|j| j.id != id);
}

pub fn retry_job(s: &mut Panel, id: u64) {
    if let Some(at) = s.jobs.iter().position(|j| j.id == id) {
        let job = s.jobs.remove(at);
        start_job(s, job.path, job.temp);
    }
}

// --------------------------------------------------------------- receiving

/// Clicking an item: copy text, or save a file (then show it in Finder).
pub fn press_item(s: &mut Panel, id: &str, tx: &mut Tx) {
    let Some(item) = s.items.iter().find(|i| i.id == id).cloned() else {
        return;
    };
    match item.kind {
        Kind::Text => {
            tx.copy(item.text.unwrap_or_default());
            set_note(s, "Copied", false);
        }
        Kind::File if !item.local => set_note(s, "That file has expired.", true),
        Kind::File => match s.saved.get(id) {
            Some(path) if path.exists() => reveal(path),
            _ => save_file(s, item),
        },
    }
}

pub fn open_item(s: &Panel, id: &str) {
    let text = s
        .items
        .iter()
        .find(|i| i.id == id)
        .and_then(|i| i.text.as_deref());
    if let Some(link) = text.and_then(link_in) {
        open_link(link);
    }
}

fn save_file(s: &mut Panel, item: DropItem) {
    let Some(client) = client() else { return };
    if s.saving.insert(item.id.clone(), 0).is_some() {
        return;
    }
    thread::spawn(move || {
        let result = download(&client, &item);
        let id = item.id;
        with_panel(move |s, _| {
            s.saving.remove(&id);
            match result {
                Ok(path) => {
                    set_note(s, format!("Saved {} to Downloads", file_name(&path)), false);
                    s.saved.insert(id, path);
                }
                Err(e) => set_note(s, e.to_string(), true),
            }
        });
    });
}

fn download(client: &Client, item: &DropItem) -> tools_client::Result<PathBuf> {
    let folder = std::env::home_dir()
        .ok_or_else(|| Error::Local("Can't find your Downloads folder.".into()))?
        .join("Downloads");
    let mut shown = Instant::now();
    client.download(item, &folder, &mut |done, total| {
        if shown.elapsed() < Duration::from_millis(80) || total == 0 {
            return;
        }
        shown = Instant::now();
        let (id, percent) = (item.id.clone(), done * 100 / total);
        with_panel(move |s, _| {
            if let Some(p) = s.saving.get_mut(&id) {
                *p = percent;
            }
        });
    })
}

/// A notification or one of its buttons was clicked. The panel is usually
/// closed, and the app may have only just been launched by the click.
pub fn on_notification(id: &str, action: Option<&str>) {
    let (Some(id), action) = (id.strip_prefix("drop-"), action.map(str::to_owned)) else {
        return;
    };
    if id == "many" {
        return crate::show_panel();
    }
    let id = id.to_owned();
    if action.as_deref() == Some("show") {
        with_panel(move |s, _| {
            if let Some(path) = s.saved.get(&id) {
                reveal(path);
            }
        });
        return;
    }
    thread::spawn(move || {
        let waiting = Instant::now();
        let client = loop {
            match client() {
                Some(client) => break client,
                None if waiting.elapsed() > Duration::from_secs(10) => return,
                None => thread::sleep(Duration::from_millis(100)),
            }
        };
        let failed = |e: Error| notify::failed(&id, &e.to_string());
        let item = match client.item(&id) {
            Ok(item) => item,
            Err(e) => return failed(e),
        };
        let text = item.text.clone().unwrap_or_default();
        match (item.kind, action.as_deref()) {
            (Kind::File, _) => match download(&client, &item) {
                Ok(path) => {
                    notify::saved(&id, &file_name(&path));
                    with_panel(move |s, _| drop(s.saved.insert(id, path)));
                }
                Err(e) => failed(e),
            },
            (Kind::Text, Some("copy")) => copy(&text),
            (Kind::Text, _) => match link_in(&text) {
                Some(link) => open_link(link),
                None => copy(&text),
            },
        }
    });
}

// ------------------------------------------------------------- this Mac

/// Copies with no window open, where Rune's own copy has nothing to run in.
fn copy(text: &str) {
    use std::io::Write as _;
    let child = Command::new("/usr/bin/pbcopy")
        // Without this, pbcopy garbles anything that isn't plain English.
        .env("LC_CTYPE", "UTF-8")
        .stdin(Stdio::piped())
        .spawn();
    if let Ok(mut child) = child {
        if let Some(mut input) = child.stdin.take() {
            let _ = input.write_all(text.as_bytes());
        }
        let _ = child.wait();
    }
}

fn open(args: &[&std::ffi::OsStr]) {
    let _ = Command::new("/usr/bin/open")
        .args(args)
        .spawn()
        .map(|mut child| {
            thread::spawn(move || child.wait());
        });
}
pub fn open_link(link: &str) {
    open(&[link.as_ref()]);
    crate::hide_panel();
    crate::hide_finder();
}
fn reveal(path: &Path) {
    open(&["-R".as_ref(), path.as_ref()]);
    crate::hide_panel();
}
pub fn open_tools(page: &str) {
    open_link(&format!("{}{page}", base()));
}

pub fn set_open_at_login(s: &mut Panel, on: bool) {
    match rune::set_login_item(on) {
        Ok(status) => {
            s.open_at_login = status.is_enabled();
            if on && !s.open_at_login {
                set_note(s, "Allow Tools in System Settings → Login Items.", true);
            }
        }
        Err(e) => set_note(s, e.to_string(), true),
    }
}
