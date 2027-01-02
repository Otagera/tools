//! macOS notifications. They need the app to be a signed `.app` outside any
//! temporary folder; otherwise these do nothing.

use rune_notify::{Notification, Permission};

use crate::{actions, model::Notice};

pub fn listen() {
    rune_notify::on_click(|click| actions::on_notification(&click.id, click.action()));
}

/// Asks for permission the first time.
pub fn ask() {
    rune_notify::permission(|p| {
        if p == Permission::NotDetermined {
            rune_notify::request_permission(|_| {});
        }
    });
}

pub fn post(notice: &Notice) {
    let mut n = Notification::new(&*notice.id, &*notice.title).body(&*notice.body);
    for (id, label) in &notice.actions {
        n = n.action(*id, *label);
    }
    rune_notify::post(&n);
}

pub fn saved(id: &str, name: &str) {
    rune_notify::post(
        &Notification::new(format!("drop-{id}"), "Saved to Downloads")
            .body(name)
            .action("show", "Show in Finder"),
    );
}

pub fn failed(id: &str, why: &str) {
    rune_notify::post(&Notification::new(format!("drop-{id}"), "That didn't work").body(why));
}

pub fn remove(id: &str) {
    rune_notify::remove(&[&format!("drop-{id}")]);
}
