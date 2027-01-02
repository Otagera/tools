use std::{
    fs::File,
    io::{self, Read, Seek, SeekFrom},
    path::Path,
    sync::{
        Arc,
        atomic::{AtomicBool, Ordering},
    },
    thread,
    time::Duration,
};

use serde::Deserialize;
use serde_json::{Value, json};
use ureq::SendBody;

use crate::api::{Client, DropItem, Error, Result, check, read};

/// Stops an upload from another thread.
#[derive(Clone, Default)]
pub struct Cancel(Arc<AtomicBool>);
impl Cancel {
    pub fn cancel(&self) {
        self.0.store(true, Ordering::Relaxed);
    }
    pub fn is_cancelled(&self) -> bool {
        self.0.load(Ordering::Relaxed)
    }
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct Started {
    id: String,
    chunk_bytes: u64,
}

const MAX_FAILURES: u32 = 5;

impl Client {
    /// Sends a file in chunks, picking up where it left off if the connection
    /// drops. `progress` gets the bytes sent and the total.
    pub fn send_file(
        &self,
        path: &Path,
        cancel: &Cancel,
        progress: &mut dyn FnMut(u64, u64),
    ) -> Result<DropItem> {
        let mut file = File::open(path)?;
        let meta = file.metadata()?;
        if !meta.is_file() {
            return Err(Error::Local("Folders can't be sent. Zip it first.".into()));
        }
        let size = meta.len();
        // The server fails on these: it has no stored file to finish with.
        if size == 0 {
            return Err(Error::Local("That file is empty.".into()));
        }
        let name = path.file_name().unwrap_or_default().to_string_lossy();
        let up: Started = self.post(
            "/api/uploads",
            &json!({ "name": name, "mime": mime_for(path), "size": size }),
        )?;
        let sent = self
            .send_chunks(&mut file, size, &up, cancel, progress)
            .and_then(|()| self.post(&format!("/api/uploads/{}/finish", up.id), &json!({})));
        if sent.is_err() {
            // Best effort: the server also clears abandoned uploads after a day.
            let _ = self.delete_path(&format!("/api/uploads/{}", up.id));
        }
        sent
    }

    fn send_chunks(
        &self,
        file: &mut File,
        size: u64,
        up: &Started,
        cancel: &Cancel,
        progress: &mut dyn FnMut(u64, u64),
    ) -> Result<()> {
        let mut offset = 0;
        let mut failures = 0;
        progress(0, size);
        while offset < size {
            if cancel.is_cancelled() {
                return Err(Error::Cancelled);
            }
            let result = self.send_chunk(file, offset, size, up, cancel, progress);
            if cancel.is_cancelled() {
                return Err(Error::Cancelled);
            }
            let error = match result {
                Ok(received) if received > size => {
                    return Err(Error::Local(
                        "The upload got out of step. Try again.".into(),
                    ));
                }
                Ok(received) if received > offset => {
                    offset = received;
                    failures = 0;
                    progress(offset, size);
                    continue;
                }
                // The server has less than we thought: go back to what it has.
                Ok(received) => {
                    offset = received;
                    Error::Network("no progress".into())
                }
                Err(e @ Error::Network(_)) => e,
                Err(
                    e @ Error::Server {
                        status: 502..=504, ..
                    },
                ) => e,
                Err(e) => return Err(e),
            };
            failures += 1;
            if failures >= MAX_FAILURES {
                return Err(error);
            }
            thread::sleep(Duration::from_millis(300 * u64::from(failures).pow(2)));
        }
        Ok(())
    }

    /// Sends one chunk and returns how much the server has now.
    fn send_chunk(
        &self,
        file: &mut File,
        offset: u64,
        size: u64,
        up: &Started,
        cancel: &Cancel,
        progress: &mut dyn FnMut(u64, u64),
    ) -> Result<u64> {
        file.seek(SeekFrom::Start(offset))?;
        let len = up.chunk_bytes.min(size - offset);
        if file.metadata()?.len() != size {
            return Err(Error::Local(
                "The file changed while it was being sent.".into(),
            ));
        }
        let mut body = Counting {
            inner: file.take(len),
            sent: 0,
            report: &mut |n| progress(offset + n, size),
            cancel,
        };
        let res = self
            .agent()
            .put(self.url(&format!("/api/uploads/{}?offset={offset}", up.id)))
            .header("Authorization", self.bearer())
            .header("Content-Type", "application/octet-stream")
            .header("Content-Length", len.to_string())
            .send(SendBody::from_reader(&mut body))?;
        let status = res.status().as_u16();
        if status == 409 || status == 400 {
            let v: Value = read(res)?;
            return v["received"].as_u64().ok_or_else(|| Error::Server {
                status,
                message: v["error"]
                    .as_str()
                    .unwrap_or("The upload was refused.")
                    .to_owned(),
            });
        }
        let v: Value = read(check(res)?)?;
        v["received"]
            .as_u64()
            .ok_or_else(|| Error::Network("no received count".into()))
    }
}

struct Counting<'a, R> {
    inner: R,
    sent: u64,
    report: &'a mut dyn FnMut(u64),
    cancel: &'a Cancel,
}
impl<R: Read> Read for Counting<'_, R> {
    fn read(&mut self, buf: &mut [u8]) -> io::Result<usize> {
        if self.cancel.is_cancelled() {
            return Err(io::Error::other("cancelled"));
        }
        let n = self.inner.read(buf)?;
        self.sent += n as u64;
        if n > 0 {
            (self.report)(self.sent);
        }
        Ok(n)
    }
}

/// The type Tools stores with a file, which decides whether it can preview it.
pub fn mime_for(path: &Path) -> &'static str {
    let ext = path
        .extension()
        .unwrap_or_default()
        .to_string_lossy()
        .to_lowercase();
    match ext.as_str() {
        "jpg" | "jpeg" => "image/jpeg",
        "png" => "image/png",
        "gif" => "image/gif",
        "webp" => "image/webp",
        "heic" => "image/heic",
        "pdf" => "application/pdf",
        "mp4" => "video/mp4",
        "mov" => "video/quicktime",
        "mp3" => "audio/mpeg",
        "m4a" => "audio/mp4",
        "txt" | "md" => "text/plain",
        "zip" => "application/zip",
        "csv" => "text/csv",
        "json" => "application/json",
        _ => "application/octet-stream",
    }
}
