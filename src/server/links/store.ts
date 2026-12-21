/**
 * Links: save, search, edit, import. Saving is instant; the page itself is
 * fetched in the background (two at a time) and fills in title, description,
 * icon and searchable text when it arrives.
 */

import { existsSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { config } from "../config.ts";
import { getDb } from "../db/index.ts";
import { emit, newId } from "../drop/store.ts";
import { createLogger } from "../log.ts";
import { resolveArtist } from "./artists.ts";
import { type KeepInput, keepLink } from "./kept.ts";
import { enqueueLookup, retryAlbumLookup } from "./music.ts";
import {
	artistOf,
	fetchImage,
	fetchPage,
	KINDS,
	type Kind,
	kindOf,
	normalizeUrl,
	parsePage,
	siteOf,
} from "./page.ts";

const log = createLogger("links");

export interface Link {
	id: string;
	url: string;
	title: string | null;
	description: string | null;
	site: string;
	icon: string | null;
	/** What it is; null until the page has been looked at. */
	kind: Kind | null;
	/** The saved preview picture's address in this app, or null. */
	image: string | null;
	note: string | null;
	tags: string[];
	fetchStatus: "pending" | "ok" | "failed";
	fetchError: string | null;
	device: string;
	createdAt: string;
	updatedAt: string;
	/** Set when it's kept: something that stood out. */
	kept: Kept | null;
	/** Ids of the collections it's in. */
	collections: string[];
	/** Times it was listened to (watched, read): how many, the latest. */
	listens: ListenSummary;
	/** An album's artist. */
	artist: string | null;
	/** What MusicBrainz or Deezer knows about an album (null until looked up). */
	album: AlbumData | null;
	/** Search results only: the matching bit of the page, with [ ] around hits. */
	snippet?: string | null;
}

export interface AlbumData {
	/** pending | found | none | failed | cleared ("not this album"). */
	status: string;
	source: "musicbrainz" | "deezer" | null;
	year: number | null;
	tracks: number | null;
	label: string | null;
	/** Where to see it: the MusicBrainz or Deezer page. */
	url: string | null;
}

export interface ListenSummary {
	count: number;
	/** The newest listen's rough date (YYYY, YYYY-MM or YYYY-MM-DD), or null. */
	last: string | null;
	/** The newest thoughts written on a listen. */
	thoughts: string | null;
}

export interface Kept {
	keptAt: string;
	/** YYYY-MM-DD: when it happened (watched, read, heard). */
	happenedOn: string;
	why: string | null;
	/** A timestamp, a track or a quote. */
	moment: string | null;
}

export interface Row {
	id: string;
	url: string;
	title: string | null;
	description: string | null;
	site: string;
	icon: string | null;
	kind: string | null;
	image: string | null;
	note: string | null;
	tags: string;
	fetch_status: Link["fetchStatus"];
	fetch_error: string | null;
	device: string;
	created_at: string;
	updated_at: string;
	kept_at: string | null;
	happened_on: string | null;
	why: string | null;
	moment: string | null;
	in_collections: string | null;
	listen_count: number;
	listen_last: string | null;
	listen_thoughts: string | null;
	artist: string | null;
	album_year: number | null;
	track_count: number | null;
	label: string | null;
	mb_release_group: string | null;
	deezer_album: string | null;
	meta_source: string | null;
	meta_status: string | null;
	snippet?: string | null;
}

/** Newest first, rough dates placed sensibly; see sortKey in listens.ts. */
const LISTEN_ORDER =
	"ORDER BY CASE length(x.on_day) WHEN 7 THEN x.on_day || '-99' WHEN 4 THEN x.on_day || '-00-00' ELSE x.on_day END DESC NULLS LAST, x.created_at DESC";
const LISTEN_COLS = [
	"(SELECT COUNT(*) FROM listen x WHERE x.link_id = l.id) AS listen_count",
	`(SELECT x.on_day FROM listen x WHERE x.link_id = l.id ${LISTEN_ORDER} LIMIT 1) AS listen_last`,
	`(SELECT x.thoughts FROM listen x WHERE x.link_id = l.id AND x.thoughts IS NOT NULL ${LISTEN_ORDER} LIMIT 1) AS listen_thoughts`,
].join(", ");

export const COLS = `l.id, l.url, l.title, l.description, l.site, l.icon, l.kind, l.image, l.note, l.tags, l.fetch_status, l.fetch_error, l.device, l.created_at, l.updated_at, l.kept_at, l.happened_on, l.why, l.moment, l.artist, l.album_year, l.track_count, l.label, l.mb_release_group, l.deezer_album, l.meta_source, l.meta_status, (SELECT group_concat(ci.collection_id) FROM collection_item ci WHERE ci.link_id = l.id) AS in_collections, ${LISTEN_COLS}`;

export const toLink = (r: Row): Link => ({
	id: r.id,
	url: r.url,
	title: r.title,
	description: r.description,
	site: r.site,
	icon: r.icon,
	kind: (KINDS as readonly string[]).includes(r.kind ?? "")
		? (r.kind as Kind)
		: null,
	// The file name changes when the picture does, so the address can be cached.
	image: r.image ? `/api/links/${r.id}/image?v=${r.image}` : null,
	note: r.note,
	tags: r.tags.split(",").filter(Boolean),
	fetchStatus: r.fetch_status,
	fetchError: r.fetch_error,
	device: r.device,
	createdAt: r.created_at,
	updatedAt: r.updated_at,
	kept: r.kept_at
		? {
				keptAt: r.kept_at,
				happenedOn: r.happened_on ?? r.kept_at.slice(0, 10),
				why: r.why,
				moment: r.moment,
			}
		: null,
	collections: r.in_collections ? r.in_collections.split(",") : [],
	listens: {
		count: Number(r.listen_count ?? 0),
		last: r.listen_last ?? null,
		thoughts: r.listen_thoughts ?? null,
	},
	artist: r.artist,
	album: r.meta_status
		? {
				status: r.meta_status,
				source:
					r.meta_source === "musicbrainz" || r.meta_source === "deezer"
						? r.meta_source
						: null,
				year: r.album_year,
				tracks: r.track_count,
				label: r.label,
				url: r.mb_release_group
					? `https://musicbrainz.org/release-group/${r.mb_release_group}`
					: r.deezer_album
						? `https://www.deezer.com/album/${r.deezer_album}`
						: null,
			}
		: null,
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

export const changed = (id: string) => emit({ type: "link", id });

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
	kind?: string;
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
	if (opts.kind && (KINDS as readonly string[]).includes(opts.kind)) {
		where.push("l.kind = ?");
		args.push(opts.kind);
	}
	let sql: string;
	if (fts) {
		// Weights per column: title, description, note, tags, url, content, why,
		// moment, thoughts. The page text's snippet, unless the hit was only
		// in what you wrote (why, moment, thoughts).
		sql = `SELECT ${COLS}, snippet(link_fts, 5, '[', ']', '…', 14) AS snippet,
		         snippet(link_fts, 6, '[', ']', '…', 14) AS snippet_why,
		         snippet(link_fts, 7, '[', ']', '…', 14) AS snippet_moment,
		         snippet(link_fts, 8, '[', ']', '…', 14) AS snippet_thoughts
		       FROM link_fts JOIN link l ON l.rowid = link_fts.rowid
		       WHERE link_fts MATCH ? ${where.length ? `AND ${where.join(" AND ")}` : ""}
		       ORDER BY bm25(link_fts, 10, 3, 6, 6, 3, 1, 6, 5, 6) LIMIT ? OFFSET ?`;
		args.unshift(fts);
	} else {
		sql = `SELECT ${COLS} FROM link l ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
		       ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?`;
	}
	args.push(limit + 1, offset);
	const rows = getDb()
		.prepare(sql)
		.all(...args) as unknown as (Row & {
		snippet_why?: string | null;
		snippet_moment?: string | null;
		snippet_thoughts?: string | null;
	})[];
	for (const r of rows) {
		if (fts && !r.snippet?.includes("["))
			r.snippet =
				[r.snippet_why, r.snippet_moment, r.snippet_thoughts].find((x) =>
					x?.includes("["),
				) ?? r.snippet;
		delete r.snippet_why;
		delete r.snippet_moment;
		delete r.snippet_thoughts;
	}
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

/** How many links of each kind, most first. Links not yet looked at are left out. */
export function kindCounts(): { kind: Kind; count: number }[] {
	return getDb()
		.prepare(
			"SELECT kind, COUNT(*) AS count FROM link WHERE kind IS NOT NULL GROUP BY kind ORDER BY count DESC, kind",
		)
		.all()
		.map((r) => ({ kind: r.kind as Kind, count: Number(r.count) }));
}

/** Where a link's picture lives on disk, if it has one. */
export function linkImagePath(id: string): string | null {
	const r = getDb().prepare("SELECT image FROM link WHERE id = ?").get(id) as
		| { image: string | null }
		| undefined;
	if (!r?.image) return null;
	const path = join(config.linkImagesDir, r.image);
	return existsSync(path) ? path : null;
}

function removeImageFile(name: string | null | undefined): void {
	if (name) rmSync(join(config.linkImagesDir, name), { force: true });
}

/** The kind when the address alone settles it, else null (wait for the page). */
function kindFromAddress(url: string): Kind | null {
	const k = kindOf(url);
	return k === "site" ? null : k;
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
	/** Keep it as it's saved (share sheet's Keep). */
	keep?: KeepInput;
}): { link: Link; existed: boolean } {
	const r = saveLinkOnly(input);
	if (input.keep) {
		keepLink(r.link.id, input.keep, { device: input.device });
		return { ...r, link: getLink(r.link.id) as Link };
	}
	return r;
}

function saveLinkOnly(input: {
	url: string;
	title?: string | null;
	note?: string | null;
	tags?: string[] | string | null;
	device: string;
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
			`INSERT INTO link (id, url, title, site, kind, note, tags, device, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			id,
			url,
			input.title?.trim().slice(0, 300) || null,
			siteOf(url),
			// The big sites are known from the address: an album is on Albums
			// straight away. Anything else waits for the page.
			kindFromAddress(url),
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
		artist?: string | null;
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
	const artist =
		patch.artist !== undefined
			? patch.artist?.replace(/\s+/g, " ").trim().slice(0, 200) || null
			: cur.artist;
	// A name typed on one album: merges by MusicBrainz leave it alone.
	const edited = artist !== cur.artist;
	getDb()
		.prepare(
			"UPDATE link SET title = ?, note = ?, tags = ?, artist = ?, artist_edited = MAX(artist_edited, ?), updated_at = ? WHERE id = ?",
		)
		.run(
			title,
			note,
			packTags(tags),
			artist,
			edited ? 1 : 0,
			new Date().toISOString(),
			id,
		);
	changed(id);
	// A corrected title or artist may find the album where it wasn't found.
	if (cur.kind === "music" && (edited || title !== cur.title))
		retryAlbumLookup(id);
	return getLink(id);
}

export function deleteLink(id: string): void {
	const r = getDb().prepare("SELECT image FROM link WHERE id = ?").get(id) as
		| { image: string | null }
		| undefined;
	getDb().prepare("DELETE FROM link WHERE id = ?").run(id);
	removeImageFile(r?.image);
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
					"UPDATE link SET fetch_status = 'ok', fetch_error = NULL, kind = ?, title = COALESCE(title, ?), updated_at = ? WHERE id = ?",
				)
				.run(
					kindOf(page.finalUrl, null, page.contentType),
					decodeURIComponent(
						new URL(page.finalUrl).pathname.split("/").pop() || link.site,
					),
					now(),
					id,
				);
		} else {
			const info = parsePage(page.html, page.finalUrl);
			const kind = kindOf(link.url, info.ogType, page.contentType);
			const pageArtist =
				kind === "music"
					? artistOf(link.url, info.title, info.description)
					: null;
			getDb()
				.prepare(
					`UPDATE link SET fetch_status = 'ok', fetch_error = NULL, kind = ?,
					 title = COALESCE(title, ?), description = ?, icon = ?, content = ?,
					 					 artist = COALESCE(artist, ?), artist_from_page = COALESCE(artist_from_page, ?),
					 updated_at = ?
					 WHERE id = ?`,
				)
				.run(
					kind,
					info.title,
					info.description,
					info.icon,
					info.content,
					// Under any merge rule: a new "Dave" album arrives as "Santan Dave".
					resolveArtist(pageArtist),
					pageArtist,
					now(),
					id,
				);
			if (info.image) await saveImage(id, info.image);
			if (kind === "music") enqueueLookup(id);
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
				"UPDATE link SET fetch_status = 'failed', fetch_error = ?, kind = COALESCE(kind, ?), updated_at = ? WHERE id = ?",
			)
			.run(msg.slice(0, 200), kindOf(link.url), now(), id);
		log.info("LINK_FETCH_FAILED", {
			site: link.site,
			reason: msg.slice(0, 80),
		});
	}
	changed(id);
}

/**
 * Keep a copy of the page's preview picture, so it shows even after the site
 * changes or goes. A picture that can't be fetched leaves any old one alone.
 */
export async function saveLinkImage(id: string, url: string): Promise<void> {
	return saveImage(id, url);
}

async function saveImage(id: string, url: string): Promise<void> {
	const cur = getDb()
		.prepare("SELECT image, image_url FROM link WHERE id = ?")
		.get(id) as { image: string | null; image_url: string | null } | undefined;
	if (!cur) return;
	if (
		cur.image &&
		cur.image_url === url &&
		existsSync(join(config.linkImagesDir, cur.image))
	)
		return;
	try {
		const img = await fetchImage(url, config.linkImageMaxBytes);
		if (!img) return;
		mkdirSync(config.linkImagesDir, { recursive: true });
		// A new name each time, so browsers holding the old one fetch the new.
		const name = `${id}-${Date.now().toString(36)}.${img.ext}`;
		writeFileSync(join(config.linkImagesDir, name), img.bytes);
		getDb()
			.prepare("UPDATE link SET image = ?, image_url = ? WHERE id = ?")
			.run(name, url, id);
		if (cur.image && cur.image !== name) removeImageFile(cur.image);
	} catch (error) {
		log.info("LINK_IMAGE_FAILED", {
			reason: error instanceof Error ? error.message.slice(0, 80) : "unknown",
		});
	}
}

/** After a restart: anything still pending, or never classified, goes back in the queue. */
export function resumePendingFetches(): number {
	const ids = (
		getDb()
			// Pending, or saved before kinds and pictures existed (looked at once).
			.prepare(
				"SELECT id FROM link WHERE fetch_status = 'pending' OR kind IS NULL ORDER BY id DESC",
			)
			.all() as {
			id: string;
		}[]
	).map((r) => r.id);
	for (const id of ids) enqueueFetch(id);
	return ids.length;
}
