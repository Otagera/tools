use std::io::Read as _;

use serde::Deserialize;
use serde_json::json;

use crate::api::{Client, Error, Result};

/// Bigger than any preview picture Tools keeps.
const MAX_PICTURE: u64 = 10 * 1024 * 1024;

/// A saved link.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(default)]
pub struct Link {
    pub id: String,
    pub url: String,
    pub title: Option<String>,
    pub site: String,
    pub note: Option<String>,
    pub tags: Vec<String>,
    /// An album's artist.
    pub artist: Option<String>,
    /// Where the preview picture is, as a path on the server. It changes
    /// whenever the picture does.
    pub image: Option<String>,
    /// The part of the page that matched a search, with the matches in [ ].
    pub snippet: Option<String>,
}

#[derive(Clone, Debug, Deserialize)]
pub struct SavedLink {
    pub link: Link,
    /// It was in Links already, and any new note or tags were added to it.
    pub existed: bool,
}

#[derive(Deserialize)]
struct Found {
    links: Vec<Link>,
}

impl Client {
    /// Best matches first, or the newest links when `query` is empty.
    pub fn search_links(&self, query: &str, limit: u32) -> Result<Vec<Link>> {
        let found: Found =
            self.get_json(&format!("/api/links?limit={limit}&q={}", encode(query)))?;
        Ok(found.links)
    }

    /// `tags` are separated by commas.
    pub fn save_link(&self, url: &str, note: &str, tags: &str) -> Result<SavedLink> {
        let body = json!({ "url": url, "note": note, "tags": tags });
        self.post("/api/links", &body)
    }

    /// Notes that a link was opened, which Memories goes by.
    pub fn link_opened(&self, id: &str) -> Result<()> {
        self.post::<serde_json::Value>(&format!("/api/links/{}/opened", encode(id)), &json!({}))
            .map(drop)
    }

    /// The bytes of a link's preview picture.
    pub fn link_picture(&self, path: &str) -> Result<Vec<u8>> {
        // The address and this path are joined, so it must not change the host.
        if !path.starts_with("/api/links/") {
            return Err(Error::Local("That isn't a link's picture.".into()));
        }
        let mut bytes = Vec::new();
        self.get(path)?
            .into_body()
            .into_reader()
            .take(MAX_PICTURE)
            .read_to_end(&mut bytes)
            .map_err(|e| Error::Network(e.to_string()))?;
        Ok(bytes)
    }
}

fn encode(s: &str) -> String {
    s.bytes()
        .map(|b| match b {
            b'A'..=b'Z' | b'a'..=b'z' | b'0'..=b'9' | b'-' | b'_' | b'.' | b'~' => {
                (b as char).to_string()
            }
            _ => format!("%{b:02X}"),
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::test_server::{reply, serve};

    #[test]
    fn searches_with_the_words_encoded() {
        let base = serve(|req, out| {
            assert_eq!(req.path, "/api/links?limit=20&q=caf%C3%A9%20%26%20tag%3Dx");
            reply(
                out,
                200,
                r#"{"links":[{"id":"a","url":"https://a.com/","title":null,"site":"a.com","tags":["x"],"kind":"site"}],"more":false,"total":1}"#,
            );
        });
        let found = Client::new(&base, "t")
            .search_links("café & tag=x", 20)
            .unwrap();
        assert_eq!((found.len(), found[0].site.as_str()), (1, "a.com"));
    }

    #[test]
    fn the_token_only_goes_to_tools() {
        let client = Client::new("http://127.0.0.1:1", "t");
        for path in [
            "@evil.example/x",
            "//evil.example/x",
            "https://evil.example",
        ] {
            assert!(
                matches!(client.link_picture(path), Err(Error::Local(_))),
                "{path}"
            );
        }
    }
}
