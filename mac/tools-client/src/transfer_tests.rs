use std::{
    fs,
    sync::{
        Arc, Mutex,
        atomic::{AtomicUsize, Ordering},
    },
};

use crate::{
    Cancel, Client, DropItem, Error,
    test_server::{reply, serve},
};

fn file_item(size: usize) -> String {
    format!(
        r#"{{"id":"f1","kind":"file","text":null,"name":"photo.jpg","mime":"image/jpeg","size":{size},"device":"Mac","pinned":false,"createdAt":"2027-01-02T10:00:00.000Z","local":true}}"#
    )
}

type Shared<T> = Arc<Mutex<Vec<T>>>;

/// An upload server with 4-byte chunks that fails as `fail` says, per chunk
/// request: a status to answer with instead, or None to accept it.
fn upload_server(
    fail: impl Fn(usize) -> Option<u16> + Send + Sync + 'static,
) -> (String, Shared<u8>, Shared<String>) {
    let stored = Arc::new(Mutex::new(Vec::new()));
    let log = Arc::new(Mutex::new(Vec::new()));
    let (bytes, calls, n) = (stored.clone(), log.clone(), AtomicUsize::new(0));
    let base = serve(move |req, out| {
        calls
            .lock()
            .unwrap()
            .push(format!("{} {}", req.method, req.path));
        let mut bytes = bytes.lock().unwrap();
        match (req.method.as_str(), req.path.as_str()) {
            ("POST", "/api/uploads") => reply(out, 201, r#"{"id":"f1","chunkBytes":4}"#),
            ("POST", _) => reply(out, 201, &file_item(bytes.len())),
            ("PUT", path) => {
                let offset: usize = path.split_once("offset=").unwrap().1.parse().unwrap();
                if let Some(status) = fail(n.fetch_add(1, Ordering::SeqCst)) {
                    if status == 200 {
                        // Stored, but the answer is lost.
                        bytes.extend(&req.body);
                        return;
                    }
                    return reply(out, status, r#"{"error":"Storage is full."}"#);
                }
                if offset != bytes.len() {
                    return reply(
                        out,
                        409,
                        &format!(
                            r#"{{"error":"Offset mismatch.","received":{}}}"#,
                            bytes.len()
                        ),
                    );
                }
                bytes.extend(&req.body);
                reply(out, 200, &format!(r#"{{"received":{}}}"#, bytes.len()));
            }
            _ => reply(out, 200, r#"{"ok":true}"#),
        }
    });
    (base, stored, log)
}

fn send(
    base: &str,
    cancel: &Cancel,
    progress: &mut dyn FnMut(u64, u64),
) -> crate::Result<DropItem> {
    let dir = tempfile::tempdir().unwrap();
    let path = dir.path().join("photo.jpg");
    fs::write(&path, b"0123456789").unwrap();
    Client::new(base, "tl_test").send_file(&path, cancel, progress)
}

#[test]
fn a_file_goes_up_in_chunks_with_progress() {
    let (base, stored, _) = upload_server(|_| None);
    let mut seen = vec![];
    send(&base, &Cancel::default(), &mut |done, total| {
        seen.push((done, total))
    })
    .unwrap();
    assert_eq!(*stored.lock().unwrap(), b"0123456789");
    assert_eq!((seen[0], *seen.last().unwrap()), ((0, 10), (10, 10)));
    assert!(seen.is_sorted());
}

#[test]
fn an_upload_resumes_when_an_answer_is_lost() {
    let (base, stored, _) = upload_server(|n| (n == 1).then_some(200));
    send(&base, &Cancel::default(), &mut |_, _| {}).unwrap();
    assert_eq!(*stored.lock().unwrap(), b"0123456789");
}

#[test]
fn an_upload_survives_a_restarting_server() {
    let (base, stored, _) = upload_server(|n| (n < 2).then_some(503));
    send(&base, &Cancel::default(), &mut |_, _| {}).unwrap();
    assert_eq!(*stored.lock().unwrap(), b"0123456789");
}

#[test]
fn a_refused_upload_says_why_and_is_cleaned_up() {
    let (base, _, log) = upload_server(|_| Some(507));
    let error = send(&base, &Cancel::default(), &mut |_, _| {}).unwrap_err();
    assert_eq!(error.to_string(), "Storage is full.");
    assert_eq!(
        log.lock().unwrap().last().unwrap(),
        "DELETE /api/uploads/f1"
    );
}

#[test]
fn cancelling_stops_and_cleans_up() {
    let (base, _, log) = upload_server(|_| None);
    let cancel = Cancel::default();
    let button = cancel.clone();
    let error = send(&base, &cancel, &mut |done, _| {
        if done >= 4 {
            button.cancel()
        }
    })
    .unwrap_err();
    assert!(matches!(error, Error::Cancelled), "{error:?}");
    let log = log.lock().unwrap();
    assert_eq!(log.last().unwrap(), "DELETE /api/uploads/f1");
    assert!(!log.iter().any(|c| c.ends_with("/finish")));
}

#[test]
fn folders_are_refused() {
    let dir = tempfile::tempdir().unwrap();
    let error = Client::new("http://127.0.0.1:1", "t")
        .send_file(dir.path(), &Cancel::default(), &mut |_, _| {})
        .unwrap_err();
    assert!(matches!(error, Error::Local(_)));
}

#[test]
fn a_download_never_replaces_a_file() {
    let base = serve(|_, out| reply(out, 200, "new bytes"));
    let dir = tempfile::tempdir().unwrap();
    fs::write(dir.path().join("photo.jpg"), "mine").unwrap();
    let item: DropItem = serde_json::from_str(&file_item(9)).unwrap();
    let path = Client::new(&base, "t")
        .download(&item, dir.path(), &mut |_, _| {})
        .unwrap();
    assert_eq!(path, dir.path().join("photo (1).jpg"));
    assert_eq!(fs::read_to_string(&path).unwrap(), "new bytes");
    assert_eq!(
        fs::read_to_string(dir.path().join("photo.jpg")).unwrap(),
        "mine"
    );
}

#[test]
fn a_cut_off_download_leaves_nothing_behind() {
    let base = serve(|_, out| reply(out, 200, "half"));
    let dir = tempfile::tempdir().unwrap();
    let item: DropItem = serde_json::from_str(&file_item(9)).unwrap();
    assert!(
        Client::new(&base, "t")
            .download(&item, dir.path(), &mut |_, _| {})
            .is_err()
    );
    assert_eq!(fs::read_dir(dir.path()).unwrap().count(), 0);
}

#[test]
fn a_redirect_never_carries_the_token_away() {
    let followed = Arc::new(AtomicUsize::new(0));
    let count = followed.clone();
    let other = serve(move |_, out| {
        count.fetch_add(1, Ordering::SeqCst);
        reply(out, 200, "{}");
    });
    let base = serve(move |_, out| {
        use std::io::Write as _;
        let _ = write!(
            out,
            "HTTP/1.1 302 Found\r\nLocation: {other}/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n"
        );
    });
    assert!(Client::new(&base, "t").status().is_err());
    assert_eq!(followed.load(Ordering::SeqCst), 0);
}
