/**
 * Memories: worked out when asked for, not stored. Each rule looks at what
 * was kept (or saved) and may offer one memory: a few links with a reason to
 * look at them again. Only two things are stored: which memories were seen,
 * so they don't repeat for long, and which rules were turned down ("Fewer
 * like this").
 */

import { getDb } from "../db/index.ts";
import { type Collection, getCollection } from "./kept.ts";
import { COLS, type Link, type Row, toLink } from "./store.ts";

export const RULES = [
	"on_this_day",
	"last_month",
	"rediscover",
	"never_reopened",
	"your_year",
] as const;
export type Rule = (typeof RULES)[number];

export const RULE_LABELS: Record<Rule, string> = {
	on_this_day: "On this day",
	last_month: "Monthly recaps",
	rediscover: "Rediscover a collection",
	never_reopened: "Kept, never reopened",
	your_year: "Your year",
};

export interface Memory {
	/** Stable for as long as the memory is the same, e.g. "last_month:2026-11". */
	id: string;
	rule: Rule;
	/** Small line above the title: "1 year ago". */
	kicker: string;
	title: string;
	/** A short summary under the title: "A film, a site, an article". */
	summary: string;
	links: Link[];
	collectionId?: string;
	seen: boolean;
}

const MONTHS =
	"January February March April May June July August September October November December".split(
		" ",
	);
const KIND_ONE: Record<string, string> = {
	video: "a video",
	music: "some music",
	film: "a film",
	book: "a book",
	article: "an article",
	code: "some code",
	pdf: "a PDF",
	site: "a site",
};

/** YYYY-MM-DD arithmetic in UTC, so a day is a day. */
const toDate = (day: string) => new Date(`${day}T00:00:00Z`);
const toDay = (d: Date) => d.toISOString().slice(0, 10);
const addDays = (day: string, n: number) =>
	toDay(new Date(toDate(day).getTime() + n * 86_400_000));
function addYears(day: string, n: number): string {
	const [y, m, d] = day.split("-").map(Number);
	// 29 Feb in a year without one becomes 28 Feb.
	const last = new Date(Date.UTC(y + n, m, 0)).getUTCDate();
	return `${y + n}-${String(m).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}

/** Monday of the day's week: memories keyed by it last the week, not a day. */
function weekOf(day: string): string {
	const dow = (toDate(day).getUTCDay() + 6) % 7;
	return addDays(day, -dow);
}

/** "A film, a site and an article" from the kinds, most first. */
export function summarize(links: Link[]): string {
	const counts = new Map<string, number>();
	for (const l of links) {
		const k = l.kind ?? "site";
		counts.set(k, (counts.get(k) ?? 0) + 1);
	}
	const parts = [...counts]
		.sort((a, b) => b[1] - a[1])
		.slice(0, 3)
		.map(([k, n]) =>
			n === 1 ? KIND_ONE[k] : `${n} ${k === "music" ? "albums" : `${k}s`}`,
		);
	if (!parts.length) return "";
	const text =
		parts.length === 1
			? parts[0]
			: `${parts.slice(0, -1).join(", ")} and ${parts[parts.length - 1]}`;
	return text[0].toUpperCase() + text.slice(1);
}

const things = (n: number) => `${n} ${n === 1 ? "thing" : "things"}`;

function rows(sql: string, ...args: (string | number)[]): Link[] {
	return (
		getDb()
			.prepare(sql)
			.all(...args) as unknown as Row[]
	).map(toLink);
}

const keptBetween = (from: string, to: string, limit = 30) =>
	rows(
		`SELECT ${COLS} FROM link l WHERE l.kept_at IS NOT NULL
		 AND l.happened_on BETWEEN ? AND ? ORDER BY l.happened_on, l.kept_at LIMIT ?`,
		from,
		to,
		limit,
	);

/** How far each rule has been turned down: 0 normal, 1 less, 2+ off. */
export function ruleLevels(): Record<Rule, number> {
	const out = Object.fromEntries(RULES.map((r) => [r, 0])) as Record<
		Rule,
		number
	>;
	for (const r of getDb()
		.prepare("SELECT rule, fewer FROM memory_rule")
		.all() as { rule: string; fewer: number }[])
		if ((RULES as readonly string[]).includes(r.rule))
			out[r.rule as Rule] = Number(r.fewer);
	return out;
}

/** "Fewer like this": the first press shows the rule less, the second stops it. */
export function fewerLikeThis(rule: Rule): number {
	const now = new Date().toISOString();
	getDb()
		.prepare(
			`INSERT INTO memory_rule (rule, fewer, updated_at) VALUES (?, 1, ?)
			 ON CONFLICT (rule) DO UPDATE SET fewer = MIN(fewer + 1, 2), updated_at = excluded.updated_at`,
		)
		.run(rule, now);
	return ruleLevels()[rule];
}

/** Undo "Fewer like this" for one rule, or for all. */
export function resetRules(rule?: Rule): void {
	if (rule) getDb().prepare("DELETE FROM memory_rule WHERE rule = ?").run(rule);
	else getDb().exec("DELETE FROM memory_rule");
}

export function markSeen(id: string): void {
	getDb()
		.prepare(
			"INSERT INTO memory_seen (id, seen_at) VALUES (?, ?) ON CONFLICT (id) DO NOTHING",
		)
		.run(id.slice(0, 200), new Date().toISOString());
}

/**
 * Today's memories, newest-feeling first. `today` is the device's date
 * (YYYY-MM-DD), so "on this day" matches the user's calendar, not the server's.
 */
export function listMemories(today: string, now = new Date()): Memory[] {
	const level = ruleLevels();
	const out: Omit<Memory, "seen">[] = [];
	const [year, month, dom] = today.split("-").map(Number);

	// ---- on this day: kept around this week, 1 to 5 years back
	if (level.on_this_day < 2) {
		const back = level.on_this_day === 1 ? [1] : [1, 2, 3, 4, 5];
		for (const n of back) {
			const then = addYears(today, -n);
			const kept = keptBetween(addDays(then, -3), addDays(then, 3), 12);
			// Not kept anything then? What was saved that week will do.
			const links = kept.length
				? kept
				: level.on_this_day === 0
					? rows(
							`SELECT ${COLS} FROM link l WHERE l.created_at >= ? AND l.created_at < ?
							 ORDER BY l.created_at LIMIT 12`,
							addDays(then, -3),
							addDays(then, 4),
						)
					: [];
			if (!links.length) continue;
			out.push({
				id: `on_this_day:${weekOf(then)}`,
				rule: "on_this_day",
				kicker: n === 1 ? "1 year ago" : `${n} years ago`,
				title:
					links.length === 1
						? (links[0].title ?? links[0].site)
						: kept.length
							? `You kept ${things(links.length)} this week`
							: `You saved ${things(links.length)} this week`,
				summary: summarize(links),
				links,
			});
		}
	}

	// ---- last month's recap, in the first ten days of the month
	if (level.last_month < 2 && dom <= 10) {
		const prev = new Date(Date.UTC(year, month - 2, 1));
		const ym = prev.toISOString().slice(0, 7);
		const links = keptBetween(`${ym}-01`, `${ym}-31`, 40);
		if (links.length >= (level.last_month === 1 ? 5 : 2))
			out.push({
				id: `last_month:${ym}`,
				rule: "last_month",
				kicker: "Recap",
				title: `Your ${MONTHS[prev.getUTCMonth()]}`,
				summary: summarize(links),
				links,
			});
	}

	// ---- your year, from mid December into the first week of January
	if (level.your_year < 2) {
		const y =
			month === 12 && dom >= 15 ? year : month === 1 && dom <= 7 ? year - 1 : 0;
		if (y) {
			const links = keptBetween(`${y}-01-01`, `${y}-12-31`, 60);
			if (links.length >= (level.your_year === 1 ? 10 : 3))
				out.push({
					id: `your_year:${y}`,
					rule: "your_year",
					kicker: "Year in review",
					title: `Your ${y}`,
					summary: `${things(links.length)} stood out`,
					links,
				});
		}
	}

	// ---- rediscover a collection not opened in three months (one a week)
	if (level.rediscover < 2) {
		const cutoff = new Date(now.getTime() - 90 * 86_400_000).toISOString();
		const stale = getDb()
			.prepare(
				`SELECT c.id FROM collection c
				 WHERE COALESCE(c.opened_at, c.created_at) < ?
				 AND (SELECT COUNT(*) FROM collection_item ci WHERE ci.collection_id = c.id) >= ?
				 ORDER BY c.id`,
			)
			.all(cutoff, level.rediscover === 1 ? 6 : 2) as { id: string }[];
		if (stale.length) {
			const week = weekOf(today);
			const pick = stale[weekIndex(week) % stale.length].id;
			const c = getCollection(pick);
			if (c)
				out.push({
					id: `rediscover:${pick}:${week}`,
					rule: "rediscover",
					kicker: "Rediscover",
					title: c.collection.name,
					summary: describeCollection(c.collection),
					links: c.links.slice(0, 20),
					collectionId: pick,
				});
		}
	}

	// ---- kept two months ago or more and never opened since
	if (level.never_reopened < 2) {
		const cutoff = new Date(now.getTime() - 60 * 86_400_000).toISOString();
		const links = rows(
			`SELECT ${COLS} FROM link l WHERE l.kept_at IS NOT NULL AND l.kept_at < ?
			 AND (l.opened_at IS NULL OR l.opened_at < l.kept_at)
			 ORDER BY l.happened_on DESC LIMIT 60`,
			cutoff,
		);
		if (links.length >= (level.never_reopened === 1 ? 8 : 3)) {
			const week = weekOf(today);
			// A different handful each week.
			const start = (weekIndex(week) * 6) % links.length;
			const pick = [...links, ...links].slice(start, start + 6);
			const picked = [...new Map(pick.map((l) => [l.id, l])).values()];
			out.push({
				id: `never_reopened:${week}`,
				rule: "never_reopened",
				kicker: "Kept, never reopened",
				title: `${things(picked.length)} from ${seasonOf(picked)}`,
				summary: summarize(picked),
				links: picked,
			});
		}
	}

	// Seen ones go last, and drop out two days after they were seen.
	const seen = new Map(
		(
			getDb().prepare("SELECT id, seen_at FROM memory_seen").all() as {
				id: string;
				seen_at: string;
			}[]
		).map((r) => [r.id, r.seen_at]),
	);
	const gone = now.getTime() - 2 * 86_400_000;
	return out
		.filter((m) => {
			const at = seen.get(m.id);
			return !at || Date.parse(at) > gone;
		})
		.map((m) => ({ ...m, seen: seen.has(m.id) }))
		.sort((a, b) => Number(a.seen) - Number(b.seen));
}

/** Weeks since 2000: a stable number to rotate picks by. */
function weekIndex(monday: string): number {
	return Math.floor(
		(toDate(monday).getTime() - Date.UTC(2000, 0, 3)) / (7 * 86_400_000),
	);
}

function describeCollection(c: Collection): string {
	return things(c.count);
}

/** "the summer", "last winter", "2024": when most of them happened. */
function seasonOf(links: Link[]): string {
	const days = links
		.map((l) => l.kept?.happenedOn)
		.filter((d): d is string => Boolean(d))
		.sort();
	const mid = days[Math.floor(days.length / 2)];
	if (!mid) return "a while back";
	const [y, m] = mid.split("-").map(Number);
	const thisYear = new Date().getUTCFullYear();
	const season =
		m === 12 || m <= 2
			? "winter"
			: m <= 5
				? "spring"
				: m <= 8
					? "summer"
					: "autumn";
	return y === thisYear ? `the ${season}` : `${season} ${y}`;
}

/** Remember a link was opened (for "kept, never reopened"). */
export function markOpened(linkId: string): void {
	getDb()
		.prepare("UPDATE link SET opened_at = ? WHERE id = ?")
		.run(new Date().toISOString(), linkId);
}

export function markCollectionOpened(id: string): void {
	getDb()
		.prepare("UPDATE collection SET opened_at = ? WHERE id = ?")
		.run(new Date().toISOString(), id);
}
