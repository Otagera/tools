import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-research-"));
process.env.TOOLS_DATA_DIR = join(work, "data");

const { closeDb } = await import("../src/server/db/index.ts");
const links = await import("../src/server/links/store.ts");
const research = await import("../src/server/research/store.ts");
const { onDropEvent } = await import("../src/server/drop/store.ts");
const layout = await import("../src/lib/research-layout.ts");

after(async () => {
	await links.fetchesIdle();
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

// The hosts don't resolve: page fetches fail quietly in the background.
const add = (
	id: string,
	url: string,
	more: Partial<Parameters<typeof research.addSource>[1]> = {},
) => research.addSource(id, { url, addedBy: "you", device: "Mac", ...more });

test("a folder of priced sources: cheapest, range, unpriced", () => {
	const f = research.createFolder({ name: "  Art   print " });
	assert.equal(f.name, "Art print");
	assert.equal(f.status, "open");
	assert.equal(f.count, 0);
	assert.equal(f.cheapest, null);
	assert.equal(f.range, null);

	const fresco = add(f.id, "https://fresco.invalid/print", {
		price: 85000,
		extra: 5000,
		detail: "A2, framed",
	});
	assert.equal(fresco.existed, false);
	assert.equal(fresco.source.total, 90000);
	assert.equal(fresco.source.addedBy, "you");
	assert.ok(fresco.source.pricedAt);

	add(f.id, "https://saatchi.invalid/print", {
		price: "₦120,000.50",
		addedBy: "claude",
	});
	const framegidi = add(f.id, "https://framegidi.invalid/", {
		price: 40000,
		extra: 3500,
	});
	add(f.id, "https://later.invalid/");

	const r = research.getResearch(f.id);
	assert.ok(r);
	assert.equal(r.folder.count, 4);
	assert.equal(r.folder.unpriced, 1);
	assert.equal(r.folder.cheapest?.linkId, framegidi.source.link.id);
	assert.equal(r.folder.cheapest?.total, 43500);
	assert.deepEqual(r.folder.range, { low: 43500, high: 120000.5 });
	assert.deepEqual(
		r.folder.preview.map((p) => p.total),
		[43500, 90000, 120000.5],
	);
	// Sources come back in the order they were added, the cheapest marked.
	assert.deepEqual(
		r.sources.map((s) => [s.link.site, s.cheapest]),
		[
			["fresco.invalid", false],
			["saatchi.invalid", false],
			["framegidi.invalid", true],
			["later.invalid", false],
		],
	);
	assert.equal(r.sources[1].addedBy, "claude");
	assert.equal(r.sources[3].total, null);
	// Each lands in its own place on the canvas.
	const places = new Set(r.sources.map((s) => `${s.x},${s.y}`));
	assert.equal(places.size, 4);

	// The source is an ordinary saved link, findable in Links.
	assert.ok(links.getLinkByUrl("https://fresco.invalid/print"));
});

test("adding a source again updates it; prices change and clear", () => {
	const f = research.createFolder({ name: "Blender" });
	const a = add(f.id, "https://shop.invalid/blender", { price: 30000 });
	const again = add(f.id, "https://shop.invalid/blender?utm_source=x", {
		price: 28000,
	});
	assert.equal(again.existed, true);
	assert.equal(again.source.price, 28000);
	assert.equal(research.getFolder(f.id)?.count, 1);

	const moved = research.updateSource(f.id, a.source.link.id, {
		x: 500,
		y: 120.6,
	});
	assert.equal(moved?.x, 500);
	assert.equal(moved?.y, 121);
	assert.equal(moved?.price, 28000, "a move leaves the price");

	const cleared = research.updateSource(f.id, a.source.link.id, {
		price: null,
		detail: "  Out of   stock ",
	});
	assert.equal(cleared?.price, null);
	assert.equal(cleared?.total, null);
	assert.equal(cleared?.detail, "Out of stock");
	assert.equal(research.getFolder(f.id)?.cheapest, null);

	assert.throws(
		() => research.updateSource(f.id, a.source.link.id, { price: -5 }),
		/price/,
	);
	assert.throws(
		() => research.updateSource(f.id, a.source.link.id, { price: "lots" }),
		/price/,
	);
	assert.equal(research.updateSource(f.id, "nope", { price: 1 }), null);
	assert.throws(
		() =>
			research.addSource("nope", {
				url: "https://x.invalid/",
				addedBy: "you",
				device: "Mac",
			}),
		/folder/,
	);
	assert.throws(() => add(f.id, "not a url"), /web address/);
});

test("bought, dropped, reopened; removing a source; deleting keeps links", () => {
	const f = research.createFolder({ name: "Desk lamp" });
	const a = add(f.id, "https://lamps.invalid/a", { price: 15000 });
	const b = add(f.id, "https://lamps.invalid/b", { price: 12000 });

	assert.throws(
		() => research.updateFolder(f.id, { status: "gone" }),
		/Status/,
	);
	assert.throws(
		() =>
			research.updateFolder(f.id, {
				status: "bought",
				boughtLinkId: "elsewhere",
			}),
		/isn't in this folder/,
	);
	const bought = research.updateFolder(f.id, {
		status: "bought",
		boughtLinkId: b.source.link.id,
	});
	assert.equal(bought?.status, "bought");
	assert.equal(bought?.boughtLinkId, b.source.link.id);
	assert.equal(bought?.bought?.total, 12000);

	// Taking out the source it was bought from forgets that, not the status.
	research.removeSource(f.id, b.source.link.id);
	assert.equal(research.getFolder(f.id)?.boughtLinkId, null);
	assert.equal(research.getFolder(f.id)?.count, 1);
	assert.ok(links.getLink(b.source.link.id), "the link stays saved");

	const reopened = research.updateFolder(f.id, { status: "open" });
	assert.equal(reopened?.status, "open");
	assert.equal(
		research.updateFolder(f.id, { status: "dropped" })?.status,
		"dropped",
	);
	assert.equal(research.updateFolder("nope", { name: "x" }), null);
	assert.throws(() => research.updateFolder(f.id, { name: "  " }), /name/);

	research.deleteFolder(f.id);
	assert.equal(research.getResearch(f.id), null);
	assert.ok(links.getLink(a.source.link.id), "links outlive their folder");
});

test("folders: placed apart, found by name, newest change first, events", () => {
	const seen: string[] = [];
	const off = onDropEvent((e) => {
		if (e.type === "research") seen.push(e.id);
	});
	const one = research.createFolder({ name: "Rug" });
	const two = research.createFolder({ name: "Kettle" });
	assert.notDeepEqual([one.x, one.y], [two.x, two.y]);
	const placed = research.createFolder({ name: "Chair", x: 900, y: 40 });
	assert.deepEqual([placed.x, placed.y], [900, 40]);
	assert.throws(
		() => research.createFolder({ name: "Far", x: 1e9, y: 0 }),
		/canvas/,
	);

	assert.equal(research.findFolderByName(" kettle ")?.id, two.id);
	assert.equal(research.findFolderByName("teapot"), null);

	// Moving doesn't reorder; renaming does.
	const before = research.listResearch().map((f) => f.id);
	research.updateFolder(one.id, { x: 10, y: 10 });
	assert.deepEqual(
		research.listResearch().map((f) => f.id),
		before,
	);
	research.updateFolder(one.id, { name: "Wool rug" });
	assert.equal(research.listResearch()[0].id, one.id);

	off();
	assert.ok(seen.includes(one.id) && seen.includes(two.id));
});

test("a new folder never lands on top of another one", () => {
	const { FOLDER_W, FOLDER_H } = layout;
	const clear = (a: { x: number; y: number }, b: { x: number; y: number }) =>
		Math.abs(a.x - b.x) >= FOLDER_W || Math.abs(a.y - b.y) >= FOLDER_H;
	// Made on the page from the same view: both ask for the same spot.
	const first = research.createFolder({ name: "Lamp", x: 3000, y: 3000 });
	assert.deepEqual([first.x, first.y], [3000, 3000]);
	const second = research.createFolder({ name: "Shade", x: 3000, y: 3000 });
	assert.ok(clear(first, second), "the second goes beside the first");
	assert.deepEqual(
		[second.x, second.y],
		[3000 + FOLDER_W + layout.FOLDER_GAP, 3000],
		"to the right of it",
	);
	// Asked for a spot that only partly overlaps: still moved clear.
	const third = research.createFolder({ name: "Bulb", x: 3100, y: 3050 });
	for (const f of [first, second]) assert.ok(clear(f, third));
	// Made by the connector, with no spot: clear of everything open.
	const fourth = research.createFolder({ name: "Cable" });
	for (const f of research.listResearch())
		if (f.id !== fourth.id && f.status === "open") assert.ok(clear(f, fourth));
});

test("spread: a folder hidden under an older one is shown beside it", () => {
	const at = layout.spread([
		{ id: "b", x: 280, y: 200, createdAt: "2026-12-30T09:57:00Z" },
		{ id: "a", x: 280, y: 200, createdAt: "2026-12-28T09:47:00Z" },
		{ id: "c", x: 2000, y: 200, createdAt: "2026-12-29T00:00:00Z" },
		// Overlapping a little is the user's choice, and left alone.
		{ id: "d", x: 2000 + 300, y: 200, createdAt: "2026-12-29T01:00:00Z" },
	]);
	assert.deepEqual(at.get("a"), { x: 280, y: 200 }, "the older one stays");
	assert.deepEqual(at.get("c"), { x: 2000, y: 200 });
	assert.deepEqual(at.get("d"), { x: 2300, y: 200 });
	const b = at.get("b");
	assert.ok(b && Math.abs(b.x - 280) >= layout.FOLDER_W, "the newer one moves");
	assert.equal(b?.y, 200);
});

test("toKobo: naira in, kobo out", () => {
	assert.equal(research.toKobo(undefined), undefined);
	assert.equal(research.toKobo(null), null);
	assert.equal(research.toKobo(""), null);
	assert.equal(research.toKobo(1234.567), 123457);
	assert.equal(research.toKobo("₦ 45,000"), 4500000);
	assert.throws(() => research.toKobo(research.MAX_NAIRA + 1), /price/);
});
