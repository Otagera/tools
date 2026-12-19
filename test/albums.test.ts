import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-albums-"));
process.env.TOOLS_DATA_DIR = join(work, "data");

const { closeDb } = await import("../src/server/db/index.ts");
const links = await import("../src/server/links/store.ts");
const kept = await import("../src/server/links/kept.ts");
const { artistOf } = await import("../src/server/links/page.ts");

after(async () => {
	await links.fetchesIdle();
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

test("artist from music pages", () => {
	assert.equal(
		artistOf(
			"https://music.youtube.com/playlist?list=OLAK5uy_x",
			"Wish You Were Here",
			"Album • Pink Floyd",
		),
		"Pink Floyd",
	);
	assert.equal(
		artistOf(
			"https://music.youtube.com/playlist?list=x",
			"T",
			"EP • Tems • 2021",
		),
		"Tems",
	);
	assert.equal(
		artistOf(
			"https://open.spotify.com/album/1",
			"Timeless",
			"Davido · album · 2023 · 17 songs",
		),
		"Davido",
	);
	assert.equal(
		artistOf(
			"https://music.apple.com/us/album/x/1",
			"Blonde by Frank Ocean on Apple Music",
			null,
		),
		"Frank Ocean",
	);
	assert.equal(
		artistOf(
			"https://x.bandcamp.com/album/y",
			"Promises | Floating Points",
			null,
		),
		"Floating Points",
	);
	assert.equal(
		artistOf("https://music.youtube.com/watch?v=1", "Song", "Hi"),
		null,
	);
	assert.equal(artistOf("https://example.com", "A by B", null), null);
});

test("albums: known at save, done apart from kept, filters", () => {
	// Music from the address alone, before the page is fetched.
	const a = links.saveLink({
		url: "https://music.youtube.com/playlist?list=OLAK5uy_a",
		device: "Mac",
	}).link;
	const b = links.saveLink({
		url: "https://music.youtube.com/playlist?list=OLAK5uy_b",
		device: "Mac",
	}).link;
	const other = links.saveLink({
		url: "https://albums.invalid/x",
		device: "Mac",
	}).link;
	assert.equal(a.kind, "music");
	assert.equal(other.kind, null);
	assert.equal(a.doneOn, null);

	const toListen = () =>
		links.searchLinks({ kind: "music", done: false }).links.map((l) => l.id);
	const listened = () =>
		links.searchLinks({ kind: "music", done: true }).links.map((l) => l.id);
	assert.deepEqual(toListen().sort(), [a.id, b.id].sort());

	const today = new Date().toISOString().slice(0, 10);
	assert.equal(links.markDone(a.id)?.doneOn, today);
	links.markDone(b.id, "2024-05-01");
	assert.deepEqual(toListen(), []);
	assert.deepEqual(listened(), [a.id, b.id], "newest done first");
	// Done isn't kept.
	assert.equal(links.getLink(a.id)?.kept, null);

	assert.equal(links.markDone(a.id, null)?.doneOn, null);
	assert.deepEqual(toListen(), [a.id]);

	// Keeping counts as done, on the day it happened, without moving a done day.
	kept.keepLink(a.id, { happenedOn: "2025-02-03" });
	assert.equal(links.getLink(a.id)?.doneOn, "2025-02-03");
	kept.keepLink(b.id, { happenedOn: "2025-06-06" });
	assert.equal(links.getLink(b.id)?.doneOn, "2024-05-01");

	assert.equal(
		links.updateLink(a.id, { artist: "  Burna   Boy " })?.artist,
		"Burna Boy",
	);
	assert.equal(links.updateLink(a.id, { artist: "" })?.artist, null);
	assert.equal(links.markDone("nope"), null);
});
