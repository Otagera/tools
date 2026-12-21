import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-music-"));
process.env.TOOLS_DATA_DIR = join(work, "data");

const { closeDb, getDb } = await import("../src/server/db/index.ts");
const links = await import("../src/server/links/store.ts");
const music = await import("../src/server/links/music.ts");
const artists = await import("../src/server/links/artists.ts");

const fx = (name: string) =>
	JSON.parse(
		readFileSync(
			new URL(`./fixtures/music/${name}.json`, import.meta.url),
			"utf8",
		),
	);

/** Saved MusicBrainz and Deezer replies, by what each request asks. */
const asked: string[] = [];
const http = async (url: string) => {
	asked.push(url);
	const u = decodeURIComponent(url);
	if (u.includes("/release-group/")) {
		if (u.includes('artist:"Pink Floyd"')) return fx("rg_pf");
		if (u.includes('artist:"Ezra Collective"')) return fx("rg_ezra");
		if (u.includes('artist:"Santan Dave"')) return fx("rg_dave");
		if (u.includes("arid:f93bac9e")) return fx("rg_dave2");
		return fx("rg_gbagyi"); // nothing
	}
	if (u.includes("musicbrainz.org/ws/2/artist/"))
		return u.includes("Santan Dave") ? fx("ar_dave") : { artists: [] };
	if (u.includes("/release?release-group=1a272023")) return fx("rels_pf");
	if (u.includes("/release?release-group=969c9bee")) return fx("rels_ezra");
	if (u.includes("/release?release-group=b6c85828")) return fx("rels_dave");
	if (u.includes("deezer.com/search/album"))
		return u.includes("Gbagyi") ? fx("dz_gbagyi") : { data: [] };
	if (u.includes("deezer.com/album/85740792")) return fx("dz_gbagyi_album");
	throw new Error(`not in the fixtures: ${url}`);
};

after(async () => {
	music.setMusicHttp(null);
	await links.fetchesIdle();
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

test("titles and names compare once tidied", () => {
	assert.ok(
		music.sameTitle(
			"Wish You Were Here (Deluxe Edition)",
			"Wish You Were Here",
		),
	);
	assert.ok(music.sameTitle("PSYCHODRAMA", "Psychodrama"));
	assert.ok(music.sameTitle("Gbagyi Child - EP", "Gbagyi Child"));
	assert.ok(
		!music.sameTitle("Ceci n’est pas Wish You Were Here", "Wish You Were Here"),
	);
	assert.ok(music.sameArtist("Beyoncé", "beyonce"));
	assert.ok(!music.sameArtist("Dave", "Santan Dave"));
	assert.ok(music.sameArtist("Dave", "Santan Dave", true));
	assert.ok(!music.sameArtist("Juelz Santana", "Santan Dave", true));
});

test("lookups: the original album, artists by any name, Deezer after", async () => {
	const pf = await music.lookupAlbum("Wish You Were Here", "Pink Floyd", http);
	assert.equal(pf?.source, "musicbrainz");
	assert.equal(
		pf?.year,
		1975,
		"the 1975 album, not the compilation or singles",
	);
	assert.equal(pf?.mbReleaseGroup, "1a272023-10d3-38ee-bab3-317b55fcc21d");
	assert.equal(pf?.tracks, 5, "the 1975 original, not a 2-CD reissue");
	assert.equal(pf?.label, "Harvest");

	const ezra = await music.lookupAlbum(
		"Here Because of Hope",
		"Ezra Collective",
		http,
	);
	assert.equal(ezra?.tracks, 17);
	assert.equal(ezra?.label, "Partisan Records");
	assert.equal(ezra?.artistRef, "mb:d51acca9-a88b-4f5c-a2fe-f069de70ca1d");

	const dave = await music.lookupAlbum("PSYCHODRAMA", "Santan Dave", http);
	assert.equal(dave?.source, "musicbrainz");
	assert.equal(dave?.year, 2019);
	assert.equal(dave?.tracks, 11);
	assert.equal(dave?.artistRef, "mb:f93bac9e-b20a-403e-abc9-06a2fc151df1");

	const bez = await music.lookupAlbum("Gbagyi Child", "Bez Idakula", http);
	assert.equal(bez?.source, "deezer");
	assert.deepEqual(
		[bez?.year, bez?.tracks, bez?.label, bez?.artistRef],
		[2016, 13, "Bez Idakula Global", "dz:7451986"],
	);

	assert.equal(
		await music.lookupAlbum("Nothing Like It", "Nobody", http),
		null,
	);
	// A title that only looks alike isn't taken.
	assert.equal(
		await music.lookupAlbum("Wish You Were Her", "Pink Floyd", http),
		null,
	);
});

/** An album as if its page had been fetched (no network in tests). */
function album(
	title: string,
	artist: string,
	created = new Date().toISOString(),
) {
	const id = `t${Math.random().toString(36).slice(2, 10)}`;
	getDb()
		.prepare(
			`INSERT INTO link (id, url, title, site, kind, tags, device, created_at, updated_at, fetch_status, artist, artist_from_page)
			 VALUES (?, ?, ?, 'music.youtube.com', 'music', ',', 'Mac', ?, ?, 'ok', ?, ?)`,
		)
		.run(
			id,
			`https://music.youtube.com/playlist?list=${id}`,
			title,
			created,
			created,
			artist,
			artist,
		);
	return id;
}

test("the queue saves what it found, never the title or artist", async () => {
	music.setMusicHttp(http);
	const id = album("PSYCHODRAMA", "Santan Dave");
	const none = album("Nothing Like It", "Nobody");
	music.enqueueLookup(id);
	music.enqueueLookup(none);
	await music.lookupsIdle();
	const l = links.getLink(id);
	assert.equal(l?.title, "PSYCHODRAMA");
	assert.equal(
		l?.artist,
		"Santan Dave",
		"MusicBrainz says Dave; the name stays",
	);
	assert.equal(l?.album?.status, "found");
	assert.equal(l?.album?.year, 2019);
	assert.match(
		l?.album?.url ?? "",
		/musicbrainz\.org\/release-group\/b6c85828/,
	);
	assert.equal(links.getLink(none)?.album?.status, "none");

	// Not this album: cleared, and not looked up again by itself.
	music.clearAlbumData(id);
	music.enqueueLookup(id);
	await music.lookupsIdle();
	assert.equal(links.getLink(id)?.album?.status, "cleared");
	assert.equal(links.getLink(id)?.album?.year, null);
	// Look again: found again.
	music.retryAlbumLookup(id);
	await music.lookupsIdle();
	assert.equal(links.getLink(id)?.album?.year, 2019);
	music.setMusicHttp(null);
});

test("merges last, undo cleanly, and happen by artist id", () => {
	const a = album("Album A", "Dave", "2026-01-01T00:00:00Z");
	const b = album("Album B", "Santan Dave", "2026-01-02T00:00:00Z");
	const c = album("Album C", "Santan Dave", "2026-01-03T00:00:00Z");
	const ref = "mb:same-artist";
	getDb()
		.prepare("UPDATE link SET artist_ref = ? WHERE id IN (?, ?, ?)")
		.run(ref, a, b, c);

	// By artist id: the name on most albums wins.
	artists.autoMergeArtist(ref);
	assert.equal(links.getLink(a)?.artist, "Santan Dave");
	assert.equal(
		artists.resolveArtist("DAVE"),
		"Santan Dave",
		"and later albums get it",
	);
	assert.equal(artists.listArtistRules()[0]?.source, "musicbrainz");

	// Undo puts the page's name back, and it isn't merged again.
	assert.ok(artists.undoArtistRule("Dave"));
	assert.equal(links.getLink(a)?.artist, "Dave");
	artists.autoMergeArtist(ref);
	assert.equal(links.getLink(a)?.artist, "Dave");
	assert.equal(artists.resolveArtist("Dave"), "Dave");

	// Your rule wins, either way round, and lasts.
	// Two here, and the earlier test's PSYCHODRAMA.
	assert.equal(artists.renameArtist("Santan Dave", "Dave"), 3);
	assert.equal(artists.resolveArtist("santan dave"), "Dave");
	assert.deepEqual(
		[a, b, c].map((id) => links.getLink(id)?.artist),
		["Dave", "Dave", "Dave"],
	);
	// Renaming back replaces the rule rather than looping.
	artists.renameArtist("Dave", "Santan Dave");
	assert.equal(artists.resolveArtist("Dave"), "Santan Dave");
	assert.equal(artists.resolveArtist("Santan Dave"), "Santan Dave");

	// A name typed on one album is left alone by MusicBrainz merges.
	const d = album("Album D", "Dave");
	getDb().prepare("UPDATE link SET artist_ref = ? WHERE id = ?").run(ref, d);
	links.updateLink(d, { artist: "D A V E" });
	artists.autoMergeArtist(ref);
	assert.equal(links.getLink(d)?.artist, "D A V E");
});
