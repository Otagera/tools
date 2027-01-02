use std::{fmt, thread, time::Duration};

use serde::{Deserialize, de::DeserializeOwned};
use serde_json::{Value, json};
use ureq::{
    Agent, Body,
    http::Response,
    tls::{RootCerts, TlsConfig, TlsProvider},
};

#[derive(Debug)]
pub enum Error {
    /// The token is missing, wrong or revoked: ask for a new one.
    Unauthorized,
    /// The server answered with an error, in words meant for a person.
    Server {
        status: u16,
        message: String,
    },
    /// Tools couldn't be reached. Trying again later may work.
    Network(String),
    /// Something on this Mac: a file, the disk or the keychain.
    Local(String),
    Cancelled,
}

pub type Result<T> = std::result::Result<T, Error>;

impl fmt::Display for Error {
    fn fmt(&self, f: &mut fmt::Formatter<'_>) -> fmt::Result {
        match self {
            Error::Unauthorized => f.write_str("Tools didn't accept the token."),
            Error::Server { message, .. } | Error::Local(message) => f.write_str(message),
            Error::Network(_) => f.write_str("Can't reach Tools."),
            Error::Cancelled => f.write_str("Cancelled."),
        }
    }
}
impl std::error::Error for Error {}
impl From<std::io::Error> for Error {
    fn from(e: std::io::Error) -> Self {
        Error::Local(e.to_string())
    }
}
impl From<ureq::Error> for Error {
    fn from(e: ureq::Error) -> Self {
        Error::Network(e.to_string())
    }
}

#[derive(Clone, Copy, Debug, Deserialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Kind {
    Text,
    File,
}

#[derive(Clone, Debug, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct DropItem {
    pub id: String,
    pub kind: Kind,
    /// The text, or a file's caption.
    pub text: Option<String>,
    pub name: Option<String>,
    pub mime: Option<String>,
    pub size: Option<u64>,
    pub device: String,
    pub pinned: bool,
    /// ISO 8601 in UTC, so it sorts as text.
    pub created_at: String,
    /// False once a file has expired.
    pub local: bool,
}

#[derive(Clone, Debug, Deserialize)]
pub struct Page {
    pub items: Vec<DropItem>,
    pub more: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase")]
pub struct Status {
    /// What Tools calls this Mac. Items from it need no notification.
    pub device: String,
    pub max_file_bytes: u64,
    pub version: String,
}

/// A signed-in connection. Cheap to clone and safe to use from any thread.
#[derive(Clone)]
pub struct Client {
    agent: Agent,
    base: String,
    token: String,
}

impl Client {
    pub fn new(base: &str, token: &str) -> Self {
        let agent = Agent::config_builder()
            .http_status_as_error(false)
            // The API never redirects, and the token must not follow one.
            .max_redirects(0)
            .timeout_connect(Some(Duration::from_secs(15)))
            .timeout_recv_response(Some(Duration::from_secs(60)))
            .tls_config(
                // macOS decides which certificates to trust, so a work proxy's are accepted.
                TlsConfig::builder()
                    .provider(TlsProvider::NativeTls)
                    .root_certs(RootCerts::PlatformVerifier)
                    .build(),
            )
            .build()
            .into();
        Client {
            agent,
            base: base.trim_end_matches('/').to_owned(),
            token: token.trim().to_owned(),
        }
    }

    pub fn base(&self) -> &str {
        &self.base
    }
    pub(crate) fn agent(&self) -> &Agent {
        &self.agent
    }
    pub(crate) fn url(&self, path: &str) -> String {
        format!("{}{path}", self.base)
    }
    pub(crate) fn bearer(&self) -> String {
        format!("Bearer {}", self.token)
    }

    /// Checks the token, and says what this device is called.
    pub fn status(&self) -> Result<Status> {
        self.get_json("/api/status")
    }

    /// The newest items first.
    pub fn items(&self, limit: u32, before: Option<&str>) -> Result<Page> {
        let before = before.map(|id| format!("&before={id}")).unwrap_or_default();
        self.get_json(&format!("/api/items?limit={limit}{before}"))
    }

    pub fn item(&self, id: &str) -> Result<DropItem> {
        self.get_json(&format!("/api/items/{id}"))
    }

    pub fn send_text(&self, text: &str) -> Result<DropItem> {
        self.post("/api/items", &json!({ "text": text }))
    }

    pub fn set_pinned(&self, id: &str, pinned: bool) -> Result<DropItem> {
        self.post(
            &format!("/api/items/{id}/pin"),
            &json!({ "pinned": pinned }),
        )
    }

    pub fn delete(&self, id: &str) -> Result<()> {
        self.delete_path(&format!("/api/items/{id}"))
    }

    pub(crate) fn delete_path(&self, path: &str) -> Result<()> {
        let res = self.retrying(|| {
            self.agent
                .delete(self.url(path))
                .header("Authorization", self.bearer())
                .call()
        })?;
        check(res).map(drop)
    }

    pub(crate) fn get_json<T: DeserializeOwned>(&self, path: &str) -> Result<T> {
        read(self.get(path)?)
    }

    pub(crate) fn get(&self, path: &str) -> Result<Response<Body>> {
        check(self.retrying(|| {
            self.agent
                .get(self.url(path))
                .header("Authorization", self.bearer())
                .call()
        })?)
    }

    pub(crate) fn post<T: DeserializeOwned>(&self, path: &str, body: &Value) -> Result<T> {
        let res = self.retrying(|| {
            self.agent
                .post(self.url(path))
                .header("Authorization", self.bearer())
                .send_json(body)
        })?;
        read(check(res)?)
    }

    /// 502, 503 and 504 come from the proxy while Tools restarts, so the
    /// request never reached it and is safe to send again.
    pub(crate) fn retrying(
        &self,
        send: impl Fn() -> std::result::Result<Response<Body>, ureq::Error>,
    ) -> Result<Response<Body>> {
        let mut wait = Duration::from_millis(500);
        for _ in 0..4 {
            let res = send()?;
            if !matches!(res.status().as_u16(), 502..=504) {
                return Ok(res);
            }
            thread::sleep(wait);
            wait *= 2;
        }
        Ok(send()?)
    }
}

pub(crate) fn check(mut res: Response<Body>) -> Result<Response<Body>> {
    let status = res.status().as_u16();
    if res.status().is_success() {
        return Ok(res);
    }
    if status == 401 {
        return Err(Error::Unauthorized);
    }
    let message = res
        .body_mut()
        .read_json::<Value>()
        .ok()
        .and_then(|v| v["error"].as_str().map(str::to_owned))
        .unwrap_or_else(|| format!("Tools answered with an error ({status})."));
    Err(Error::Server { status, message })
}

pub(crate) fn read<T: DeserializeOwned>(mut res: Response<Body>) -> Result<T> {
    res.body_mut()
        .with_config()
        .limit(50 * 1024 * 1024)
        .read_json()
        .map_err(Into::into)
}
