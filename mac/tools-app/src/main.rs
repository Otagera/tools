//! Tools in the Mac menu bar: Drop one click away, and a box that finds links.

mod actions;
mod finder;
mod finder_view;
mod look;
mod model;
mod notify;
#[cfg(feature = "snapshots")]
mod snapshots;
mod view;

use std::{
    sync::{
        Mutex, OnceLock,
        atomic::{AtomicBool, Ordering},
    },
    time::{Duration, Instant},
};

use rune::{
    Align, App, AppHandle, AppSpec, Cx, DisplayTarget, El, KeyPolicy, OverlayHandle, OverlayInput,
    OverlayOptions, OverlayPlacement, OverlaySpec, RunOptions, ScreenEdge, Tray, TrayEvent,
    TrayIcon, TraySpec, Tx, WindowSpec, el,
};

use crate::{
    finder::Finder,
    model::{Panel, Screen},
    view::{MARGIN, PANEL, TOP, WINDOW},
};

/// Also the keychain entry and the folder in Application Support.
pub const APP_ID: &str = "xyz.otagera.tools";

static PANEL_WINDOW: OnceLock<OverlayHandle<Panel>> = OnceLock::new();
static FINDER: OnceLock<OverlayHandle<Finder>> = OnceLock::new();
static APP: OnceLock<AppHandle<()>> = OnceLock::new();
static TRAY: OnceLock<Tray> = OnceLock::new();
static FINDING: AtomicBool = AtomicBool::new(false);
static OPEN: AtomicBool = AtomicBool::new(false);
/// When a click outside last closed the panel.
static CLOSED: Mutex<Option<Instant>> = Mutex::new(None);

/// Changes the panel from any thread, whether or not it's open.
pub fn with_panel(f: impl FnOnce(&mut Panel, &mut Tx) + Send + 'static) {
    if let Some(window) = PANEL_WINDOW.get() {
        window.update(f);
    }
}

pub fn with_finder(f: impl FnOnce(&mut Finder, &mut Tx) + Send + 'static) {
    if let Some(window) = FINDER.get() {
        window.update(f);
    }
}

pub fn quit() {
    if let Some(app) = APP.get() {
        app.quit();
    }
}

/// Opens the panel under the menu bar icon, on the display the icon is on.
pub fn show_panel() {
    let (Some(window), Some(tray)) = (PANEL_WINDOW.get(), TRAY.get()) else {
        return;
    };
    let displays = rune::displays();
    let icon = tray.rect().unwrap_or_default();
    let holds_icon = |d: &&rune::Display| {
        let (x, y) = (
            icon[0] + icon[2] / 2 - d.position.0,
            icon[1] + icon[3] / 2 - d.position.1,
        );
        (0..d.size.0 as i32).contains(&x) && (0..d.size.1 as i32).contains(&y)
    };
    let display = displays
        .iter()
        .find(holds_icon)
        .or_else(|| displays.iter().find(|d| d.primary));
    if let Some(d) = display {
        let scale = d.scale as f32;
        let middle = (icon[0] + icon[2] / 2 - d.position.0) as f32 / scale;
        let bottom = (icon[1] + icon[3] - d.position.1) as f32 / scale;
        let last = d.size.0 as f32 / scale - PANEL.0 - 8.0;
        let left = (middle - PANEL.0 / 2.0).min(last).max(8.0);
        window.set_display(
            d.id.clone()
                .map_or(DisplayTarget::Primary, DisplayTarget::Id),
        );
        window.set_placement(Some(place(left - MARGIN, bottom + 6.0 - TOP)));
    }
    hide_finder();
    OPEN.store(true, Ordering::Relaxed);
    tray.set_highlighted(true);
    window.show();
    window.request_keys();
    window.after_presented(|s, _, tx| {
        match s.screen {
            Screen::SignIn => {
                s.token.focused = true;
                tx.focus("token", false);
            }
            Screen::Items => {
                s.compose.focused = true;
                tx.focus("compose", false);
            }
            _ => {}
        }
        if let Some(window) = PANEL_WINDOW.get() {
            window.request_keys();
        }
    });
}

pub fn hide_panel() {
    OPEN.store(false, Ordering::Relaxed);
    if let Some(tray) = TRAY.get() {
        tray.set_highlighted(false);
    }
    if let Some(window) = PANEL_WINDOW.get() {
        window.hide();
    }
}

/// Opens the Links box on the display being used, or closes it.
pub fn toggle_finder() {
    let Some(window) = FINDER.get() else { return };
    if FINDING.load(Ordering::Relaxed) {
        return hide_finder();
    }
    if actions::client().is_none() {
        return show_panel();
    }
    hide_panel();
    FINDING.store(true, Ordering::Relaxed);
    window.update(|s, _| finder::reset(s));
    window.set_display(DisplayTarget::UnderPointer);
    window.show();
    window.request_keys();
    window.after_presented(|s, _, tx| {
        s.query.focused = true;
        tx.focus("query", false);
        if let Some(window) = FINDER.get() {
            window.request_keys();
        }
    });
}

pub fn hide_finder() {
    FINDING.store(false, Ordering::Relaxed);
    if let Some(window) = FINDER.get() {
        window.hide();
    }
}

fn on_tray(event: TrayEvent) {
    match event {
        TrayEvent::Activate { .. } => {
            // The click that just closed the panel may be this same one.
            let closed = CLOSED.lock().unwrap_or_else(|e| e.into_inner()).take();
            let just_closed = closed.is_some_and(|t| t.elapsed() < Duration::from_millis(300));
            if OPEN.load(Ordering::Relaxed) {
                hide_panel();
            } else if !just_closed {
                show_panel();
            }
        }
        TrayEvent::FilesDropped(files) => {
            with_panel(move |s, _| actions::send_files(s, &files));
            show_panel();
        }
        _ => {}
    }
}

/// Closes the panel or the Links box on a click in another app. Rune's own way of doing this
/// only works on Linux.
fn watch_outside_clicks() {
    use rune_objc::{
        RcBlock,
        app_kit::{NSEvent, NSEventMask},
    };
    let handler = RcBlock::new(|_: std::ptr::NonNull<NSEvent>| {
        if OPEN.load(Ordering::Relaxed) {
            *CLOSED.lock().unwrap_or_else(|e| e.into_inner()) = Some(Instant::now());
            hide_panel();
        }
        if FINDING.load(Ordering::Relaxed) {
            hide_finder();
        }
    });
    let clicks = NSEventMask::LeftMouseDown | NSEventMask::RightMouseDown;
    // SAFETY: on the main thread, and the handler captures nothing.
    let watching = unsafe { NSEvent::add_global_monitor(clicks, &handler) };
    // It runs for as long as the app does.
    std::mem::forget(watching);
}

/// The logo as a 44 px template image, which macOS colours to suit the bar.
fn tray_icon() -> TrayIcon {
    let alpha = include_bytes!("tray.alpha");
    let pixels = alpha.iter().flat_map(|&a| [0, 0, 0, a]).collect();
    TrayIcon::rgba(44, 44, pixels).template(true)
}

fn place(x: f32, y: f32) -> OverlayPlacement {
    OverlayPlacement::Rect {
        x,
        y,
        width: WINDOW.0,
        height: WINDOW.1,
    }
}

/// An app has to have a main window; this one is never shown.
fn no_window(_: &(), _: &mut Cx<()>) -> El {
    el()
}

fn main() {
    #[cfg(feature = "snapshots")]
    if std::env::args().any(|a| a == "--snap") {
        return snapshots::run();
    }
    notify::listen();
    rune::run_windows_with(RunOptions { accessory: true }, |_| {
        let spec = AppSpec {
            fonts: look::fonts(),
            families: ("System Font", "SF Mono"),
            ..AppSpec::new("Tools", (1.0, 1.0), || (), no_window)
        };
        let mut app = App::new(spec)
            .windowless()
            .keep_running()
            .global_shortcut("ctrl+alt+space", |_, _| toggle_finder())
            .global_shortcut("ctrl+alt+v", |_, tx| {
                tx.read_clipboard(|_: &mut (), clipboard, _| {
                    let clipboard = clipboard.clone();
                    with_panel(move |s, _| {
                        s.screen = if s.screen == Screen::Settings {
                            Screen::Items
                        } else {
                            s.screen
                        };
                        actions::send_clipboard(s, &clipboard);
                    });
                    show_panel();
                });
            });
        let options = |placement| OverlayOptions {
            display: DisplayTarget::Primary,
            placement: Some(placement),
            input: OverlayInput::All,
            keys: KeyPolicy::OnDemand,
            prewarm: true,
            ..Default::default()
        };
        let panel = app.overlay(
            OverlaySpec::new("Tools", WINDOW, view::panel)
                .options(options(place(0.0, 24.0)))
                .on_key(|_, key, _| {
                    let escape = key.key == rune::Key::Escape;
                    if escape {
                        hide_panel();
                    }
                    escape
                }),
            Panel::new(),
        );
        let finder = app.overlay(
            OverlaySpec::new("Find a link", finder_view::WINDOW, finder_view::finder)
                .options(options(OverlayPlacement::Edge {
                    edge: ScreenEdge::Top,
                    margin: 130.0,
                    align: Align::Center,
                    inset: 0.0,
                }))
                .on_key(|_, key, _| {
                    let escape = key.key == rune::Key::Escape;
                    if escape {
                        hide_finder();
                    }
                    escape
                }),
            Finder::new(),
        );
        let _ = FINDER.set(finder);
        let _ = APP.set(app.handle());
        let _ = PANEL_WINDOW.set(panel);
        let tray = TraySpec::new(APP_ID, "Tools", tray_icon())
            .tooltip("Tools")
            .accept_file_drops(true);
        match Tray::new(tray, on_tray) {
            Ok(tray) => drop(TRAY.set(tray)),
            Err(e) => {
                eprintln!("tools: no menu bar icon: {e}");
                std::process::exit(1);
            }
        }
        watch_outside_clicks();
        actions::start();
        vec![WindowSpec::from_app("tools", app)]
    });
}
