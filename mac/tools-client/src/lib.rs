//! Everything the Mac app needs from Tools, with no UI in it.

mod api;
mod downloads;
mod feed;
mod keychain;
mod links;
mod uploads;

pub use api::{Client, DropItem, Error, Kind, Page, Result, Status};
pub use downloads::clean_name;
pub use feed::{Feed, FeedEvent, Seen};
pub use keychain::{delete_token, load_token, save_token};
pub use links::{Link, SavedLink};
pub use uploads::{Cancel, mime_for};

pub const DEFAULT_URL: &str = "https://tools.otagera.xyz";

#[cfg(test)]
mod test_server;
#[cfg(test)]
mod transfer_tests;
