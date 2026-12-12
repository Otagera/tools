/**
 * Links: save, search, edit, import. Saving is instant; the page itself is
 * fetched in the background (two at a time) and fills in title, description,
 * icon and searchable text when it arrives.
 */

import { getDb } from "../db/index.ts";
import { emit, newId } from "../drop/store.ts";
import { createLogger } from "../log.ts";
import { fetchPage, normalizeUrl, parsePage, siteOf } from "./page.ts";

const log = createLogger("links");

export interface Link {
	id: string;
	url: string;
	title: string | null;
	description: string | null;
	site: string;
	icon: string | null;
	note: string | null;
	tags: string[];
	fetchStatus: "pending" | "ok" | "failed";
	fetchError: string | null;
	device: string;
	createdAt: string;
	updatedAt: string;
	/** Search results only: the matching bit of the page, with [ ] around hits. */
	snippet?: string | null;
}

interface Row {
	id: string;
	url: string;
	title: string | null;
	description: string | null;
	site: string;
	icon: string | null;
	note: string | null;
	tags: string;
	fetch_status: Link["fetchStatus"];
	fetch_error: string | null;
	device: string;
	created_at: string;
	updated_at: string;
	snippet?: string | null;
}

const COLS =
	"l.id, l.url, l.title, l.description, l.site, l.icon, l.note, l.tags, l.fetch_status, l.fetch_error, l.device, l.created_at, l.updated_at";

const toLink = (r: Row): Link => ({
	id: r.id,
	url: r.url,
	title: r.title,
	description: r.description,
	site: r.site,
	icon: r.icon,
	note: r.note,
	tags: r.tags.split(",").filter(Boolean),
	fetchStatus: r.fetch_status,
	fetchError: r.fetch_error,
	device: r.device,
	createdAt: r.created_at,
	updatedAt: r.updated_at,
	...(r.snippet !== undefined ? { snippet: r.snippet } : {}),
});

export class LinkError extends Error {
	readonly status: number;
	constructor(message: string, status = 400) {
		super(message);
		this.status = status;
	}
}

/** Lowercase, hyphenated, unique, at most 12 of 30 chars each. */
export function normalizeTags(
	input: string[] | string | null | undefined,
): string[] {
	const list = Array.isArray(input) ? input : (input ?? "").split(/[,#]/);
	const out: string[] = [];
	for (const t of list) {
		const tag = t
			.toLowerCase()
			.trim()
			.replace(/\s+/g, "-")
			.replace(/[^\p{L}\p{N}_-]/gu, "")
			.slice(0, 30);
		if (tag && !out.includes(tag)) out.push(tag);
	}
	return out.slice(0, 12);
}

const packTags = (tags: string[]) => `,${tags.join(",")},`.replace(/^,,$/, ",");

const changed = (id: string) => emit({ type: "link", id });

// ------------------------------------------------------------------ reads

export function getLink(id: string): Link | null {
	const r = getDb()
		.prepare(`SELECT ${COLS} FROM link l WHERE l.id = ?`)
		.get(id) as Row | undefined;
	return r ? toLink(r) : null;
}

/** The page's saved readable text (null until fetched, or if the fetch failed). */
export function getLinkContent(id: string): string | null {
	const r = getDb().prepare("SELECT content FROM link WHERE id = ?").get(id) as
		| { content: string | null }
		| undefined;
	return r?.content ?? null;
}

export function getLinkByUrl(url: string): Link | null {
	const n = normalizeUrl(url);
	if (!n) return null;
	const r = getDb()
		.prepare(`SELECT ${COLS} FROM link l WHERE l.url = ?`)
		.get(n) as Row | undefined;
	return r ? toLink(r) : null;
}

/** Search words to an FTS5 query: every word must match, each as a prefix. */
export function ftsQuery(q: string): string | null {
	const words = q
		.toLowerCase()
		.split(/[^\p{L}\p{N}]+/u)
		.filter(Boolean)
		.slice(0, 12);
	return words.length ? words.map((w) => `"${w}"*`).join(" ") : null;
}

export function searchLinks(opts: {
	q?: string;
	tag?: string;
	site?: string;
	limit?: number;
	offset?: number;
}): { links: Link[]; more: boolean } {
	const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
	const offset = Math.max(opts.offset ?? 0, 0);
	const where: string[] = [];
	const args: (string | number)[] = [];
	const fts = opts.q ? ftsQuery(opts.q) : null;
	if (opts.tag) {
		where.push("l.tags LIKE ?");
		args.push(`%,${normalizeTags(opts.tag)[0] ?? ""},%`);
	}
	if (opts.site) {
		where.push("(l.site = ? OR l.site LIKE ?)");
		args.push(opts.site, `%.${opts.site}`);
	}
	let sql: string;
	if (fts) {
		// Weights per column: title, description, note, tags, url, content.
		sql = `SELECT ${COLS}, snippet(link_fts, 5, '[', ']', '…', 14) AS snippet
		       FROM link_fts JOIN link l ON l.rowid = link_fts.rowid
		       WHERE link_fts MATCH ? ${where.length ? `AND ${where.join(" AND ")}` : ""}
		       ORDER BY bm25(link_fts, 10, 3, 6, 6, 3, 1) LIMIT ? OFFSET ?`;
		args.unshift(fts);
	} else {
		sql = `SELECT ${COLS} FROM link l ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
		       ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`;
	}
	args.push(limit + 1, offset);
	const rows = getDb()
		.prepare(sql)
		.all(...args) as unknown as Row[];
	return { links: rows.slice(0, limit).map(toLink), more: rows.length > limit };
}

export function tagCounts(): { tag: string; count: number }[] {
	const counts = new Map<string, number>();
	for (const { tags } of getDb().prepare("SELECT tags FROM link").all() as {
		tags: string;
	}[])
		for (const t of tags.split(",").filter(Boolean))
			counts.set(t, (counts.get(t) ?? 0) + 1);
	return [...counts]
		.map(([tag, count]) => ({ tag, count }))
		.sort((a, b) => b.count - a.count || a.tag.localeCompare(b.tag));
}

export function linkCount(): number {
	return (
		getDb().prepare("SELECT COUNT(*) AS n FROM link").get() as { n: number }
	).n;
}

// ----------------------------------------------------------------- writes

/**
 * Save a URL. Saving one that exists returns it (`existed`), adding any new
 * note or tags rather than duplicating it.
 */
export function saveLink(input: {
	url: string;
	title?: string | null;
	note?: string | null;
	tags?: string[] | string | null;
	device: string;
	/** Import: keep the bookmark's original date. */
	createdAt?: string;
}): { link: Link; existed: boolean } {
	const url = normalizeUrl(input.url);
	if (!url) throw new LinkError("That isn't a web address.");
	const note = input.note?.trim() || null;
	const tags = normalizeTags(input.tags);
	const existing = getLinkByUrl(url);
	if (existing) {
		const merged = normalizeTags([...existing.tags, ...tags]);
		const newNote =
			note && note !== existing.note
				? existing.note
					? `${existing.note}\n${note}`
					: note
				: existing.note;
		if (merged.length !== existing.tags.length || newNote !== existing.note) {
			getDb()
				.prepare(
					"UPDATE link SET tags = ?, note = ?, updated_at = ? WHERE id = ?",
				)
				.run(packTags(merged), newNote, new Date().toISOString(), existing.id);
			changed(existing.id);
		}
		return { link: getLink(existing.id) as Link, existed: true };
	}
	const now = new Date().toISOString();
	const created =
		input.createdAt && !Number.isNaN(Date.parse(input.createdAt))
			? new Date(input.createdAt)
			: new Date();
	const id = newId();
	getDb()
		.prepare(
			`INSERT INTO link (id, url, title, site, note, tags, device, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			id,
			url,
			input.title?.trim().slice(0, 300) || null,
			siteOf(url),
			note,
			packTags(tags),
			input.device,
			created.toISOString(),
			now,
		);
	log.info("LINK_SAVED", { site: siteOf(url), device: input.device });
	changed(id);
	enqueueFetch(id);
	return { link: getLink(id) as Link, existed: false };
}

export function updateLink(
	id: string,
	patch: {
		title?: string | null;
		note?: string | null;
		tags?: string[] | string | null;
	},
): Link | null {
	const cur = getLink(id);
	if (!cur) return null;
	const title =
		patch.title !== undefined
			? patch.title?.trim().slice(0, 300) || null
			: cur.title;
	const note = patch.note !== undefined ? patch.note?.trim() || null : cur.note;
	const tags = patch.tags !== undefined ? normalizeTags(patch.tags) : cur.tags;
	getDb()
		.prepare(
			"UPDATE link SET title = ?, note = ?, tags = ?, updated_at = ? WHERE id = ?",
		)
		.run(title, note, packTags(tags), new Date().toISOString(), id);
	changed(id);
	return getLink(id);
}

export function deleteLink(id: string): void {
	getDb().prepare("DELETE FROM link WHERE id = ?").run(id);
	changed(id);
}

export function importLinks(
	items: { url: string; title?: string; tags?: string[]; addedAt?: string }[],
	device: string,
): { added: number; existing: number; invalid: number } {
	let added = 0;
	let existing = 0;
	let invalid = 0;
	for (const it of items.slice(0, 5000)) {
		try {
			const r = saveLink({
				url: it.url,
				title: it.title,
				tags: it.tags,
				createdAt: it.addedAt,
				device,
			});
			if (r.existed) existing++;
			else added++;
		} catch {
			invalid++;
		}
	}
	log.info("LINKS_IMPORTED", { added, existing, invalid });
	return { added, existing, invalid };
}

// --------------------------------------------------------- background fetch

const queue: string[] = [];
let active = 0;
const CONCURRENCY = 2;

export function enqueueFetch(id: string): void {
	if (!queue.includes(id)) queue.push(id);
	pump();
}

function pump(): void {
	while (active < CONCURRENCY && queue.length) {
		const id = queue.shift() as string;
		active++;
		fetchLink(id)
			.catch((e) => log.warn("LINK_FETCH_CRASHED", { id }, e))
			.finally(() => {
				active--;
				pump();
			});
	}
}

/** Waits for the queue to drain (tests, and the CLI's maintenance). */
export async function fetchesIdle(): Promise<void> {
	while (active || queue.length) await new Promise((r) => setTimeout(r, 20));
}

export async function fetchLink(id: string): Promise<void> {
	const link = getLink(id);
	if (!link) return;
	const now = () => new Date().toISOString();
	try {
		const page = await fetchPage(link.url);
		if (!page.html) {
			// A PDF, an image, a download: nothing to read, but it's not a failure.
			getDb()
				.prepare(
					"UPDATE link SET fetch_status = 'ok', fetch_error = NULL, title = COALESCE(title, ?), updated_at = ? WHERE id = ?",
				)
				.run(
					decodeURIComponent(
						new URL(page.finalUrl).pathname.split("/").pop() || link.site,
					),
					now(),
					id,
				);
		} else {
			const info = parsePage(page.html, page.finalUrl);
			getDb()
				.prepare(
					`UPDATE link SET fetch_status = 'ok', fetch_error = NULL,
					 title = COALESCE(title, ?), description = ?, icon = ?, content = ?, updated_at = ?
					 WHERE id = ?`,
				)
				.run(info.title, info.description, info.icon, info.content, now(), id);
		}
	} catch (error) {
		const msg =
			error instanceof Error
				? error.name === "TimeoutError"
					? "The site took too long to answer."
					: error.message
				: String(error);
		getDb()
			.prepare(
				"UPDATE link SET fetch_status = 'failed', fetch_error = ?, updated_at = ? WHERE id = ?",
			)
			.run(msg.slice(0, 200), now(), id);
		log.info("LINK_FETCH_FAILED", {
			site: link.site,
			reason: msg.slice(0, 80),
		});
	}
	changed(id);
}

/** After a restart: anything still pending goes back in the queue. */
export function resumePendingFetches(): number {
	const ids = (
		getDb()
			.prepare("SELECT id FROM link WHERE fetch_status = 'pending' ORDER BY id")
			.all() as {
			id: string;
		}[]
	).map((r) => r.id);
	for (const id of ids) enqueueFetch(id);
	return ids.length;
}
