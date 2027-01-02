//! Against a real Tools server. Run with `mac/test-real-server.sh`, which
//! starts a private one with an empty database.

use std::{fs, sync::mpsc, time::Duration};

use tools_client::{Cancel, Client, Feed, FeedEvent, Kind, Seen};

#[test]
#[ignore = "needs a server: run mac/test-real-server.sh"]
fn everything_works_against_the_real_api() {
    let base = std::env::var("TOOLS_TEST_URL").unwrap();
    assert!(
        base.starts_with("http://127.0.0.1:"),
        "never run this against the live site"
    );
    let client = Client::new(&base, &std::env::var("TOOLS_TEST_TOKEN").unwrap());
    assert_eq!(client.status().unwrap().device, "Mac");
    let refused = Client::new(&base, "tl_wrong").status();
    assert!(
        matches!(refused, Err(tools_client::Error::Unauthorized)),
        "{refused:?}"
    );

    let (tx, rx) = mpsc::channel();
    let _feed = Feed::start(client.clone(), Seen::default(), move |e, _| {
        drop(tx.send(e))
    });
    let next = || rx.recv_timeout(Duration::from_secs(10)).unwrap();
    assert!(matches!(next(), FeedEvent::Online(items) if items.is_empty()));

    let text = client.send_text("héllo 👀").unwrap();
    assert!(matches!(next(), FeedEvent::New(i) if i[0].id == text.id && i[0].kind == Kind::Text));

    // Two full 8 MB chunks and a bit, so the real limits apply.
    let dir = tempfile::tempdir().unwrap();
    let bytes: Vec<u8> = (0..17_000_000u32).map(|i| (i % 251) as u8).collect();
    let path = dir.path().join("résumé final.pdf");
    fs::write(&path, &bytes).unwrap();
    let mut last = 0;
    let file = client
        .send_file(&path, &Cancel::default(), &mut |done, _| last = done)
        .unwrap();
    assert_eq!((last, file.size), (17_000_000, Some(17_000_000)));
    assert_eq!(file.mime.as_deref(), Some("application/pdf"));
    assert!(matches!(next(), FeedEvent::New(i) if i[0].id == file.id));

    let saved = client.download(&file, dir.path(), &mut |_, _| {}).unwrap();
    assert_eq!(saved.file_name().unwrap(), "résumé final (1).pdf");
    assert!(
        fs::read(&saved).unwrap() == bytes,
        "the bytes came back different"
    );

    let empty = dir.path().join("empty.txt");
    fs::write(&empty, "").unwrap();
    let sent = client
        .send_file(&empty, &Cancel::default(), &mut |_, _| {})
        .unwrap();
    assert_eq!(sent.size, Some(0));
    assert!(matches!(next(), FeedEvent::New(i) if i[0].id == sent.id));
    let saved = client.download(&sent, dir.path(), &mut |_, _| {}).unwrap();
    assert_eq!(fs::read(&saved).unwrap(), b"");
    client.delete(&sent.id).unwrap();
    assert!(matches!(next(), FeedEvent::Removed(id) if id == sent.id));

    assert!(client.set_pinned(&file.id, true).unwrap().pinned);
    assert!(matches!(next(), FeedEvent::Updated(i) if i.pinned));
    client.delete(&file.id).unwrap();
    assert!(matches!(next(), FeedEvent::Removed(id) if id == file.id));

    client.send_text("second").unwrap();
    let page = client.items(1, None).unwrap();
    assert!(page.more && page.items.len() == 1);
    assert_eq!(
        client.items(5, Some(&page.items[0].id)).unwrap().items[0].id,
        text.id
    );
}

#[test]
#[ignore = "needs a server: run mac/test-real-server.sh"]
fn links_are_saved_once_and_found_by_their_words() {
    let client = Client::new(
        &std::env::var("TOOLS_TEST_URL").unwrap(),
        &std::env::var("TOOLS_TEST_TOKEN").unwrap(),
    );
    // A name that never resolves, so the server has no page to fetch.
    let url = "https://tools-test.invalid/caf%C3%A9?utm_source=x";
    let first = client
        .save_link(url, "Zanzibar & back", "Trips, To Read")
        .unwrap();
    assert!(!first.existed);
    assert_eq!(first.link.url, "https://tools-test.invalid/caf%C3%A9");
    assert_eq!(first.link.tags, ["trips", "to-read"]);
    let again = client.save_link(url, "", "").unwrap();
    assert!(again.existed && again.link.id == first.link.id);

    for query in [
        "zanz",
        "zanzibar & back",
        "tools-test.invalid/caf%C3%A9",
        "",
    ] {
        let found = client.search_links(query, 5).unwrap();
        assert_eq!(found.len(), 1, "{query}");
        assert_eq!(found[0].id, first.link.id);
    }
    assert!(client.search_links("nowhere", 5).unwrap().is_empty());
    client.link_opened(&first.link.id).unwrap();
    assert!(client.save_link("not a link", "", "").is_err());
}
