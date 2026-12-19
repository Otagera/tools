import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-memories-"));
process.env.TOOLS_DATA_DIR = join(work, "data");

const { closeDb } = await import("../src/server/db/index.ts");
const links = await import("../src/server/links/store.ts");
const kept = await import("../src/server/links/kept.ts");
const mem = await import("../src/server/links/memories.ts");
const nudge = await import("../src/server/nudge.ts");

after(async () => {
	await links.fetchesIdle();
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

let n = 0;
// The hosts don't resolve: page fetches fail quietly in the background.
const keep = (happenedOn: string, kind = "") =>
	links.saveLink({
		url: `https://memories.invalid/${kind}${n++}`,
		device: "Mac",
		keep: { happenedOn },
	}).link;

const of = (today: string, rule: string, now?: Date) =>
	mem.listMemories(today, now).filter((m) => m.rule === rule);

test("on this day: kept around this week, years back", () => {
	const a = keep("2024-06-09");
	keep("2024-06-12");
	keep("2024-06-20"); // more than three days off
	const [m, ...rest] = of("2025-06-10", "on_this_day");
	assert.equal(rest.length, 0);
	assert.equal(m.kicker, "1 year ago");
	assert.equal(m.title, "You kept 2 things this week");
	assert.equal(m.id, "on_this_day:2024-06-10");
	assert.equal(m.links[0].id, a.id);
	assert.equal(of("2026-06-10", "on_this_day")[0]?.kicker, "2 years ago");
	assert.deepEqual(of("2025-03-01", "on_this_day"), []);
});

test("last month's recap, only early in the month", () => {
	keep("2024-03-02");
	assert.deepEqual(of("2024-04-03", "last_month"), [], "one isn't a recap");
	keep("2024-03-28");
	const [m] = of("2024-04-03", "last_month");
	assert.equal(m.title, "Your March");
	assert.equal(m.id, "last_month:2024-03");
	assert.equal(m.links.length, 2);
	assert.deepEqual(of("2024-04-15", "last_month"), [], "too late in April");
});

test("your year, late December into early January", () => {
	for (const d of ["2023-02-01", "2023-05-05", "2023-11-11"]) keep(d);
	assert.equal(of("2023-12-20", "your_year")[0]?.title, "Your 2023");
	assert.equal(of("2024-01-04", "your_year")[0]?.title, "Your 2023");
	assert.deepEqual(of("2023-12-01", "your_year"), []);
	assert.equal(of("2023-12-20", "your_year")[0].summary, "3 things stood out");
});

test("kept and never reopened, and a stale collection", () => {
	const later = new Date(Date.now() + 70 * 86_400_000);
	const today = later.toISOString().slice(0, 10);
	const m = of(today, "never_reopened", later)[0];
	assert.ok(m, "old enough and never opened");
	assert.ok(m.links.length >= 3 && m.links.length <= 6);
	// Opened after keeping: no longer "never reopened".
	const all = kept.listKept({ limit: 500 }).links;
	for (const l of all) mem.markOpened(l.id);
	assert.deepEqual(of(today, "never_reopened", later), []);

	const c = kept.createCollection("Old favourites");
	kept.addToCollection(c.id, all[0].id);
	kept.addToCollection(c.id, all[1].id);
	assert.deepEqual(of(today, "rediscover", later), [], "not three months yet");
	const much = new Date(Date.now() + 100 * 86_400_000);
	const r = of(much.toISOString().slice(0, 10), "rediscover", much)[0];
	assert.equal(r.title, "Old favourites");
	assert.equal(r.collectionId, c.id);
	mem.markCollectionOpened(c.id);
	assert.deepEqual(
		of(much.toISOString().slice(0, 10), "rediscover", new Date()),
		[],
	);
});

test("fewer like this: less, then off, then back", () => {
	assert.equal(of("2024-04-03", "last_month").length, 1);
	assert.equal(mem.fewerLikeThis("last_month"), 1);
	assert.deepEqual(of("2024-04-03", "last_month"), [], "needs 5 now");
	assert.equal(mem.fewerLikeThis("last_month"), 2);
	assert.equal(mem.fewerLikeThis("last_month"), 2, "stays at off");
	assert.equal(mem.ruleLevels().last_month, 2);
	mem.resetRules("last_month");
	assert.equal(of("2024-04-03", "last_month").length, 1);
});

test("seen memories go last, then go away", () => {
	const before = mem.listMemories("2024-01-04");
	assert.ok(before.length >= 1);
	const first = before[0];
	mem.markSeen(first.id);
	const now = mem.listMemories("2024-01-04");
	assert.equal(now[now.length - 1].id, first.id);
	assert.equal(now[now.length - 1].seen, true);
	const later = mem.listMemories(
		"2024-01-04",
		new Date(Date.now() + 3 * 86_400_000),
	);
	assert.ok(!later.some((m) => m.id === first.id));
});

test("summaries read like a person wrote them", () => {
	const l = (kind: string) => ({ kind }) as never;
	assert.equal(mem.summarize([l("film")]), "A film");
	assert.equal(
		mem.summarize([l("film"), l("site"), l("article")]),
		"A film, a site and an article",
	);
	assert.equal(
		mem.summarize([l("video"), l("video"), l("book")]),
		"2 videos and a book",
	);
});

test("the nudge stays quiet unless asked for, and away, and subscribed", async () => {
	assert.equal(nudge.nudgeOn(), false);
	assert.equal(await nudge.maybeNudge(), false);
	nudge.setNudge(true);
	nudge.noteVisit(Date.now() - 20 * 86_400_000);
	// On and away, but no device to send to.
	assert.equal(await nudge.maybeNudge(), false);
});
