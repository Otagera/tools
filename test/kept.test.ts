import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-kept-"));
process.env.TOOLS_DATA_DIR = join(work, "data");

const { closeDb } = await import("../src/server/db/index.ts");
const links = await import("../src/server/links/store.ts");
const kept = await import("../src/server/links/kept.ts");
const { onDropEvent } = await import("../src/server/drop/store.ts");

after(async () => {
	await links.fetchesIdle();
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

// The hosts don't resolve: page fetches fail quietly in the background.
const save = (url: string) => links.saveLink({ url, device: "Mac" }).link;

test("keeping: defaults, partial changes, unkeeping", () => {
	const a = save("https://kept.invalid/album");
	assert.equal(a.kept, null);
	assert.deepEqual(a.collections, []);

	const k = kept.keepLink(a.id, {
		why: "  Played it\n twice ",
		moment: "Track 3",
	});
	assert.ok(k?.kept);
	assert.equal(k.kept.why, "Played it twice");
	assert.equal(k.kept.moment, "Track 3");
	assert.equal(k.kept.happenedOn, new Date().toISOString().slice(0, 10));
	const keptAt = k.kept.keptAt;

	// Only what's given changes; null clears; kept_at stays the first time.
	const k2 = kept.keepLink(a.id, { happenedOn: "2024-03-09", moment: null });
	assert.equal(k2?.kept?.why, "Played it twice");
	assert.equal(k2?.kept?.moment, null);
	assert.equal(k2?.kept?.happenedOn, "2024-03-09");
	assert.equal(k2?.kept?.keptAt, keptAt);

	assert.throws(
		() => kept.keepLink(a.id, { happenedOn: "2024-02-30" }),
		/date/,
	);
	assert.throws(
		() => kept.keepLink(a.id, { happenedOn: "2999-01-01" }),
		/date/,
	);
	assert.equal(kept.keepLink("nope"), null);

	assert.equal(kept.unkeepLink(a.id)?.kept, null);
});

test("saving with keep, and the timeline by when it happened", () => {
	const film = links.saveLink({
		url: "https://kept.invalid/film",
		device: "Phone",
		keep: { happenedOn: "2025-11-02", why: "That last walk" },
	}).link;
	assert.equal(film.kept?.happenedOn, "2025-11-02");
	const book = save("https://kept.invalid/book");
	kept.keepLink(book.id, { happenedOn: "2026-01-15" });
	save("https://kept.invalid/not-kept");

	const all = kept.listKept({}).links.map((l) => l.id);
	assert.deepEqual(all, [book.id, film.id]);
	assert.deepEqual(
		kept.listKept({ year: 2025 }).links.map((l) => l.id),
		[film.id],
	);
	assert.deepEqual(kept.keptYears(), [
		{ year: 2026, count: 1 },
		{ year: 2025, count: 1 },
	]);
	assert.equal(kept.keptCount(), 2);
});

test("collections: add, order, rename, remove, delete keeps the links", () => {
	const seen: string[] = [];
	const off = onDropEvent((e) => {
		if (e.type === "collection") seen.push(e.id);
	});
	const x = save("https://kept.invalid/x");
	const y = save("https://kept.invalid/y");
	const z = save("https://kept.invalid/z");

	assert.throws(() => kept.createCollection("   "), /name/);
	const c = kept.createCollection("  Late-night   coding ");
	assert.equal(c.name, "Late-night coding");
	assert.equal(c.count, 0);

	assert.equal(kept.addToCollection(c.id, x.id), true);
	assert.equal(kept.addToCollection(c.id, y.id), true);
	assert.equal(kept.addToCollection(c.id, z.id), true);
	assert.equal(kept.addToCollection(c.id, x.id), false, "already in");
	assert.throws(() => kept.addToCollection(c.id, "nope"), /link/);
	assert.throws(() => kept.addToCollection("nope", x.id), /collection/);

	const ids = () => kept.getCollection(c.id)?.links.map((l) => l.id);
	assert.deepEqual(ids(), [x.id, y.id, z.id]);
	assert.deepEqual(links.getLink(y.id)?.collections, [c.id]);

	kept.reorderCollection(c.id, [z.id, x.id]);
	assert.deepEqual(ids(), [z.id, x.id, y.id]);

	kept.removeFromCollection(c.id, x.id);
	assert.deepEqual(ids(), [z.id, y.id]);
	assert.equal(kept.renameCollection(c.id, "Coding")?.name, "Coding");

	// Deleting a link takes it out of its collections.
	links.deleteLink(y.id);
	assert.deepEqual(ids(), [z.id]);

	assert.equal(kept.listCollections().length, 1);
	kept.deleteCollection(c.id);
	assert.equal(kept.getCollection(c.id), null);
	assert.ok(links.getLink(z.id), "the link stays");
	assert.deepEqual(links.getLink(z.id)?.collections, []);
	assert.ok(seen.includes(c.id));
	off();
});

test("search finds what you wrote when keeping", () => {
	const l = links.saveLink({
		url: "https://kept.invalid/searchable",
		device: "Mac",
		keep: { why: "Unforgettable saxophone solo", moment: "Track seven" },
	}).link;
	const byWhy = links.searchLinks({ q: "saxophone" }).links;
	assert.deepEqual(
		byWhy.map((x) => x.id),
		[l.id],
	);
	assert.match(byWhy[0].snippet ?? "", /\[saxophone\]/i);
	assert.equal(links.searchLinks({ q: "seven" }).links[0]?.id, l.id);
	// Changing why updates the index; unkeeping takes it out.
	kept.keepLink(l.id, { why: "Trumpet, actually" });
	assert.deepEqual(links.searchLinks({ q: "saxophone" }).links, []);
	assert.equal(links.searchLinks({ q: "trumpet" }).links[0]?.id, l.id);
	kept.unkeepLink(l.id);
	assert.deepEqual(links.searchLinks({ q: "trumpet" }).links, []);
});
