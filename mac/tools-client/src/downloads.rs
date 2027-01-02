use std::{
    io::{self, Read, Write},
    path::{Path, PathBuf},
};

use crate::api::{Client, DropItem, Error, Kind, Result};

impl Client {
    /// Saves a file into `dir` and returns where it went. It appears under its
    /// real name only once it's complete, and never replaces another file.
    pub fn download(
        &self,
        item: &DropItem,
        dir: &Path,
        progress: &mut dyn FnMut(u64, u64),
    ) -> Result<PathBuf> {
        if item.kind != Kind::File {
            return Err(Error::Local("That isn't a file.".into()));
        }
        if !item.local {
            return Err(Error::Local("That file has expired.".into()));
        }
        let res = self.get(&format!("/api/items/{}/file", item.id))?;
        let mut body = res.into_body().into_reader();
        let mut file = tempfile::Builder::new()
            .prefix(".tools-")
            .suffix(".part")
            .tempfile_in(dir)?;
        let total = item.size.unwrap_or(0);
        let mut done = 0;
        let mut buf = vec![0; 64 * 1024];
        loop {
            let n = match body.read(&mut buf) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(e) => return Err(Error::Network(e.to_string())),
            };
            file.write_all(&buf[..n])?;
            done += n as u64;
            progress(done, total);
        }
        if item.size.is_some_and(|size| size != done) {
            return Err(Error::Network("the download stopped early".into()));
        }
        // Temporary files are private to this user; downloads normally aren't.
        use std::os::unix::fs::PermissionsExt;
        file.as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o644))?;
        let name = clean_name(item.name.as_deref().unwrap_or("file"));
        for n in 0..1000 {
            let target = dir.join(numbered(&name, n));
            match file.persist_noclobber(&target) {
                Ok(_) => return Ok(target),
                Err(e) if e.error.kind() == io::ErrorKind::AlreadyExists => file = e.file,
                Err(e) => return Err(e.error.into()),
            }
        }
        Err(Error::Local(format!(
            "There are too many files called {name}."
        )))
    }
}

/// A name that stays inside the folder it's saved in and isn't hidden.
pub fn clean_name(name: &str) -> String {
    let last = name.rsplit(['/', '\\']).next().unwrap_or_default();
    let clean: String = last.chars().filter(|c| !c.is_control()).collect();
    let clean = clean.trim().trim_start_matches('.').trim();
    // macOS allows 255 bytes; leave room for " (999)".
    let mut end = clean.len().min(240);
    while !clean.is_char_boundary(end) {
        end -= 1;
    }
    if end == clean.len() {
        return if clean.is_empty() {
            "file".into()
        } else {
            clean.into()
        };
    }
    let ext = Path::new(clean)
        .extension()
        .and_then(|e| e.to_str())
        .filter(|e| e.len() <= 10)
        .map(|e| format!(".{e}"))
        .unwrap_or_default();
    let mut end = 240 - ext.len();
    while !clean.is_char_boundary(end) {
        end -= 1;
    }
    format!("{}{ext}", &clean[..end])
}

fn numbered(name: &str, n: u32) -> String {
    if n == 0 {
        return name.to_owned();
    }
    match name.rsplit_once('.') {
        Some((stem, ext)) if !stem.is_empty() => format!("{stem} ({n}).{ext}"),
        _ => format!("{name} ({n})"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn names_stay_in_the_folder() {
        assert_eq!(clean_name("photo.jpg"), "photo.jpg");
        assert_eq!(clean_name("../../.zshrc"), "zshrc");
        assert_eq!(clean_name("a\\b\\c.txt"), "c.txt");
        assert_eq!(clean_name(".."), "file");
        assert_eq!(clean_name("a/"), "file");
        assert_eq!(clean_name("bad\u{0}\nname"), "badname");
    }

    #[test]
    fn long_names_keep_their_extension() {
        let name = clean_name(&format!("{}.pdf", "é".repeat(200)));
        assert!(name.len() <= 240 && name.ends_with("é.pdf"), "{name}");
    }

    #[test]
    fn numbers_go_before_the_extension() {
        assert_eq!(numbered("a.tar.gz", 2), "a.tar (2).gz");
        assert_eq!(numbered("README", 1), "README (1)");
    }
}
