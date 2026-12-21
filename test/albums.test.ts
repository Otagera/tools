import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-albums-"));
process.env.TOOLS_DATA_DIR = join(work, "data");

const { closeDb } = await import("../src/server/db/index.ts");
const links = await import("../src/server/links/store.ts");
const kept_ = await import("../src/server/links/kept.ts");
const listens = await import("../src/server/links/listens.ts");
const artists = await import("../src/server/links/artists.ts");
const { artistOf } = await import("../src/server/links/page.ts");
const { migrations } = await import("../src/server/db/migrations.ts");
const { DatabaseSync } = await import("node:sqlite");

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

const album = (list: string, artist?: string) => {
	const l = links.saveLink({
		url: `https://music.youtube.com/playlist?list=${list}`,
		device: "Mac",
	}).link;
	if (artist) links.updateLink(l.id, { artist });
	return l;
};
const from = { device: "Mac" };

test("rough dates: what's allowed", () => {
	for (const ok of ["2019", "2019-05", "2019-05-12"])
		assert.ok(listens.validRough(ok), ok);
	for (const bad of ["19", "2019-13", "2019-02-30", "1899", "3000", "2019-5"])
		assert.ok(!listens.validRough(bad), bad);
});

test("albums are known at save; listens, rough dates and their order", () => {
	const a = album("OLAK_a");
	const other = links.saveLink({
		url: "https://albums.invalid/x",
		device: "Mac",
	}).link;
	assert.equal(a.kind, "music");
	assert.equal(other.kind, null);
	assert.deepEqual(a.listens, { count: 0, last: null, thoughts: null });

	const today = new Date().toISOString().slice(0, 10);
	const first = listens.addListen(a.id, {}, from);
	assert.equal(first?.on, today);
	listens.addListen(a.id, { on: "2024-05", thoughts: "Too long" }, from);
	listens.addListen(a.id, { on: "2024-05-20" }, from);
	listens.addListen(a.id, { on: "2024" }, from);
	listens.addListen(a.id, { on: null, thoughts: "Heard it at uni" }, from);
	assert.throws(
		() => listens.addListen(a.id, { on: "2024-13" }, from),
		/month/,
	);

	// Newest first: a month-only date tops its month, a year-only one comes
	// after that year's months, undated last.
	assert.deepEqual(
		listens.listListens(a.id).map((x) => x.on),
		[today, "2024-05", "2024-05-20", "2024", null],
	);
	const l = links.getLink(a.id);
	assert.equal(l?.listens.count, 5);
	assert.equal(l?.listens.last, today);
	assert.equal(l?.listens.thoughts, "Too long", "the newest thoughts");

	// Thoughts are searchable, and the snippet shows them.
	const hit = links.searchLinks({ q: "uni" }).links;
	assert.deepEqual(
		hit.map((x) => x.id),
		[a.id],
	);
	assert.match(hit[0].snippet ?? "", /\[uni\]/);

	const mid = listens.listListens(a.id)[1];
	listens.updateListen(mid.id, { thoughts: "Grew on me" });
	assert.equal(links.getLink(a.id)?.listens.thoughts, "Grew on me");
	assert.equal(links.searchLinks({ q: "long" }).links.length, 0);
	assert.ok(listens.deleteListen(mid.id));
	assert.equal(links.getLink(a.id)?.listens.count, 4);
	assert.equal(listens.addListen("nope", {}, from), null);
});

test("albums: filters, counts, artists, years", () => {
	const b = album("OLAK_b", "Ezra Collective");
	const c = album("OLAK_c", "ezra collective");
	const d = album("OLAK_d", "Dave");
	const e = album("OLAK_e", "Santan Dave");
	listens.addListen(b.id, { on: "2023-02-01", thoughts: "brass" }, from);
	listens.addListen(c.id, { on: "2025" }, from);
	listens.addListen(d.id, { on: "2023-06" }, from);
	kept_.keepLink(e.id, { happenedOn: "2025-01-02" });

	const ids = (o: Parameters<typeof listens.listAlbums>[0]) =>
		listens.listAlbums(o).albums.map((x) => x.id);
	assert.ok(
		!ids({}).includes(links.getLinkByUrl("https://albums.invalid/x")?.id ?? ""),
	);
	// Keeping counts as a listen that day.
	assert.equal(links.getLink(e.id)?.listens.last, "2025-01-02");
	assert.deepEqual(
		ids({ artist: "EZRA COLLECTIVE" }).sort(),
		[b.id, c.id].sort(),
	);
	assert.deepEqual(ids({ year: "2023" }).sort(), [b.id, d.id].sort());
	assert.deepEqual(ids({ status: "kept" }), [e.id]);
	assert.ok(ids({ status: "nothoughts" }).includes(d.id));
	assert.ok(!ids({ status: "nothoughts" }).includes(b.id));
	assert.deepEqual(ids({ q: "brass" }), [b.id]);

	const r = listens.listAlbums({});
	// Listened ones by newest listen, the not-yet ones after.
	const order = r.albums.map((x) => x.id);
	assert.ok(order.indexOf(e.id) < order.indexOf(b.id));
	assert.equal(r.counts.all, r.counts.later + r.counts.listened);
	assert.equal(r.artists.find((x) => /ezra/i.test(x.name))?.count, 2);
	assert.deepEqual(
		r.years.map((y) => y.year).slice(0, 2),
		[new Date().getFullYear().toString(), "2025"].filter((y) =>
			r.years.some((x) => x.year === y),
		),
	);

	// Merging an artist's names.
	assert.equal(artists.renameArtist("dave", "Santan Dave"), 1);
	assert.deepEqual(ids({ artist: "Santan Dave" }).sort(), [d.id, e.id].sort());
	assert.throws(() => artists.renameArtist("x", " "), /names/);
});

test("migration 009 turns each old listened date into a listen", () => {
	const db = new DatabaseSync(":memory:");
	const at = migrations.findIndex((m) => m.name === "009_listens");
	for (const m of migrations.slice(0, at)) db.exec(m.sql);
	const ins = db.prepare(
		`INSERT INTO link (id, url, site, tags, device, created_at, updated_at, done_on)
		 VALUES (?, ?, 'x', ',', 'Mac', '2026-01-01', '2026-01-02', ?)`,
	);
	ins.run("a", "https://x/a", "2026-12-17");
	ins.run("b", "https://x/b", null);
	db.exec(
		`INSERT INTO link (id, url, site, kind, tags, device, created_at, updated_at, kept_at, happened_on)
		 VALUES ('k', 'https://x/k', 'x', 'music', ',', 'Phone', '2026-01-01', '2026-01-01', '2026-12-19T11:29:23Z', '2026-12-19'),
		        ('s', 'https://x/s', 'x', 'site', ',', 'Phone', '2026-01-01', '2026-01-01', '2026-12-19T11:29:23Z', '2026-12-19')`,
	);
	db.exec(migrations[at].sql);
	assert.deepEqual(
		db
			.prepare("SELECT link_id, on_day, device FROM listen")
			.all()
			.map((r) => ({ ...r })),
		[
			{ link_id: "a", on_day: "2026-12-17", device: "Mac" },
			{ link_id: "k", on_day: "2026-12-19", device: "Phone" },
		],
	);
	const cols = db
		.prepare("PRAGMA table_info(link)")
		.all()
		.map((c) => c.name);
	assert.ok(!cols.includes("done_on") && cols.includes("thoughts"));
	db.close();
});
