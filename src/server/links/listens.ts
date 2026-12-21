/**
 * Listens: each time something was listened to (or watched, or read), with a
 * rough date and what was thought of it then. Apart from kept, which is only
 * for what stood out. Albums are music links seen through their listens.
 */

import { getDb } from "../db/index.ts";
import { newId } from "../drop/store.ts";
import { validDay } from "./kept.ts";
import {
	COLS,
	changed,
	ftsQuery,
	getLink,
	type Link,
	LinkError,
	type Row,
	toLink,
} from "./store.ts";

export interface Listen {
	id: string;
	linkId: string;
	/** YYYY, YYYY-MM or YYYY-MM-DD; null: a while back. */
	on: string | null;
	thoughts: string | null;
	device: string;
	/** Added from a Claude chat. */
	byChat: boolean;
	createdAt: string;
	updatedAt: string;
}

interface ListenRow {
	id: string;
	link_id: string;
	on_day: string | null;
	thoughts: string | null;
	device: string;
	by_chat: number;
	created_at: string;
	updated_at: string;
}

const toListen = (r: ListenRow): Listen => ({
	id: r.id,
	linkId: r.link_id,
	on: r.on_day,
	thoughts: r.thoughts,
	device: r.device,
	byChat: r.by_chat === 1,
	createdAt: r.created_at,
	updatedAt: r.updated_at,
});

/**
 * Sorts rough dates newest first among their neighbours: a month-only date
 * at the top of its month, a year-only one after its year's months.
 */
export const sortKey = (col: string) =>
	`CASE length(${col}) WHEN 7 THEN ${col} || '-99' WHEN 4 THEN ${col} || '-00-00' ELSE ${col} END`;

/** A rough date: a year, a month or a day, not in the future, from 1900. */
export function validRough(on: string): boolean {
	if (/^\d{4}-\d{2}-\d{2}$/.test(on)) return validDay(on);
	const now = new Date();
	const m = on.match(/^(\d{4})(?:-(\d{2}))?$/);
	if (!m) return false;
	const y = Number(m[1]);
	if (y < 1900 || y > now.getFullYear()) return false;
	if (m[2] === undefined) return true;
	const mo = Number(m[2]);
	if (mo < 1 || mo > 12) return false;
	return y < now.getFullYear() || mo <= now.getMonth() + 2; // time zones
}

const today = () => new Date().toISOString().slice(0, 10);

function roughOrThrow(on: string | null | undefined): string | null {
	if (on === undefined) return today();
	if (on === null || on === "") return null;
	if (!validRough(on))
		throw new LinkError("Use a year (2019), a month (2019-05) or a day.");
	return on;
}

const cleanThoughts = (s: string | null | undefined) =>
	s?.trim().slice(0, 5000) || null;

/** The link's thoughts column, which search reads, from its listens. */
function refreshThoughts(linkId: string): void {
	getDb()
		.prepare(
			`UPDATE link SET thoughts = (
				SELECT group_concat(thoughts, char(10)) FROM listen
				WHERE link_id = ? AND thoughts IS NOT NULL
			), updated_at = ? WHERE id = ?`,
		)
		.run(linkId, new Date().toISOString(), linkId);
	changed(linkId);
}

export function listListens(linkId: string): Listen[] {
	return (
		getDb()
			.prepare(
				`SELECT * FROM listen WHERE link_id = ?
				 ORDER BY ${sortKey("on_day")} DESC NULLS LAST, created_at DESC`,
			)
			.all(linkId) as unknown as ListenRow[]
	).map(toListen);
}

export function getListen(id: string): Listen | null {
	const r = getDb().prepare("SELECT * FROM listen WHERE id = ?").get(id) as
		| ListenRow
		| undefined;
	return r ? toListen(r) : null;
}

/** Another listen. `on` left out means today; null means a while back. */
export function addListen(
	linkId: string,
	input: { on?: string | null; thoughts?: string | null },
	from: { device: string; byChat?: boolean },
): Listen | null {
	if (!getLink(linkId)) return null;
	const on = roughOrThrow(input.on);
	const now = new Date().toISOString();
	const id = newId();
	getDb()
		.prepare(
			`INSERT INTO listen (id, link_id, on_day, thoughts, device, by_chat, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			id,
			linkId,
			on,
			cleanThoughts(input.thoughts),
			from.device,
			from.byChat ? 1 : 0,
			now,
			now,
		);
	refreshThoughts(linkId);
	return getListen(id);
}

/** Change a listen's date or thoughts; what's left out stays. */
export function updateListen(
	id: string,
	patch: { on?: string | null; thoughts?: string | null },
): Listen | null {
	const cur = getListen(id);
	if (!cur) return null;
	const on = patch.on !== undefined ? roughOrThrow(patch.on) : cur.on;
	const thoughts =
		patch.thoughts !== undefined ? cleanThoughts(patch.thoughts) : cur.thoughts;
	getDb()
		.prepare(
			"UPDATE listen SET on_day = ?, thoughts = ?, updated_at = ? WHERE id = ?",
		)
		.run(on, thoughts, new Date().toISOString(), id);
	refreshThoughts(cur.linkId);
	return getListen(id);
}

export function deleteListen(id: string): boolean {
	const cur = getListen(id);
	if (!cur) return false;
	getDb().prepare("DELETE FROM listen WHERE id = ?").run(id);
	refreshThoughts(cur.linkId);
	return true;
}

/** One artist's name for all their albums ("Dave" into "Santan Dave"). */
export function renameArtist(from: string, to: string): number {
	const name = to.replace(/\s+/g, " ").trim().slice(0, 200);
	if (!from.trim() || !name) throw new LinkError("Give both names.");
	const ids = (
		getDb()
			.prepare("SELECT id FROM link WHERE artist = ? COLLATE NOCASE")
			.all(from.trim()) as { id: string }[]
	).map((r) => r.id);
	getDb()
		.prepare(
			"UPDATE link SET artist = ?, updated_at = ? WHERE artist = ? COLLATE NOCASE",
		)
		.run(name, new Date().toISOString(), from.trim());
	for (const id of ids) changed(id);
	return ids.length;
}

// ------------------------------------------------------------------ albums

export const ALBUM_STATUSES = [
	"all",
	"later",
	"listened",
	"nothoughts",
	"kept",
] as const;
export type AlbumStatus = (typeof ALBUM_STATUSES)[number];

const STATUS_SQL: Record<AlbumStatus, string> = {
	all: "1",
	later: "NOT EXISTS (SELECT 1 FROM listen x WHERE x.link_id = l.id)",
	listened: "EXISTS (SELECT 1 FROM listen x WHERE x.link_id = l.id)",
	nothoughts:
		"EXISTS (SELECT 1 FROM listen x WHERE x.link_id = l.id) AND l.thoughts IS NULL",
	kept: "l.kept_at IS NOT NULL",
};

export interface AlbumsResult {
	albums: Link[];
	more: boolean;
	/** For the filters: across all albums, whatever is filtered. */
	counts: Record<AlbumStatus, number>;
	artists: { name: string; count: number }[];
	years: { year: string; count: number }[];
}

/**
 * Albums: music links, newest listen first, then the ones not listened to
 * yet (newest saved first). Filters combine.
 */
export function listAlbums(
	opts: {
		status?: AlbumStatus;
		artist?: string;
		year?: string;
		q?: string;
		limit?: number;
		offset?: number;
	} = {},
): AlbumsResult {
	const db = getDb();
	const limit = Math.min(Math.max(opts.limit ?? 200, 1), 500);
	const offset = Math.max(opts.offset ?? 0, 0);
	const where = ["l.kind = 'music'", STATUS_SQL[opts.status ?? "all"]];
	const args: (string | number)[] = [];
	if (opts.artist) {
		where.push("l.artist = ? COLLATE NOCASE");
		args.push(opts.artist);
	}
	if (opts.year && /^\d{4}$/.test(opts.year)) {
		where.push(
			"EXISTS (SELECT 1 FROM listen x WHERE x.link_id = l.id AND substr(x.on_day, 1, 4) = ?)",
		);
		args.push(opts.year);
	}
	const fts = opts.q ? ftsQuery(opts.q) : null;
	if (fts) {
		where.push(
			"l.rowid IN (SELECT rowid FROM link_fts WHERE link_fts MATCH ?)",
		);
		args.push(fts);
	}
	const rows = db
		.prepare(
			`SELECT ${COLS} FROM link l WHERE ${where.join(" AND ")}
			 ORDER BY (SELECT COUNT(*) FROM listen x WHERE x.link_id = l.id) > 0 DESC,
			   (SELECT MAX(${sortKey("x.on_day")}) FROM listen x WHERE x.link_id = l.id) DESC NULLS LAST,
			   l.created_at DESC, l.id DESC
			 LIMIT ? OFFSET ?`,
		)
		.all(...args, limit + 1, offset) as unknown as Row[];

	const counts = {} as Record<AlbumStatus, number>;
	for (const s of ALBUM_STATUSES)
		counts[s] = Number(
			(
				db
					.prepare(
						`SELECT COUNT(*) AS n FROM link l WHERE l.kind = 'music' AND ${STATUS_SQL[s]}`,
					)
					.get() as { n: number }
			).n,
		);
	const artists = db
		.prepare(
			`SELECT artist AS name, COUNT(*) AS count FROM link
			 WHERE kind = 'music' AND artist IS NOT NULL
			 GROUP BY artist COLLATE NOCASE ORDER BY count DESC, artist COLLATE NOCASE`,
		)
		.all()
		.map((r) => ({ name: String(r.name), count: Number(r.count) }));
	const years = db
		.prepare(
			`SELECT substr(x.on_day, 1, 4) AS year, COUNT(DISTINCT x.link_id) AS count
			 FROM listen x JOIN link l ON l.id = x.link_id
			 WHERE l.kind = 'music' AND x.on_day IS NOT NULL
			 GROUP BY year ORDER BY year DESC`,
		)
		.all()
		.map((r) => ({ year: String(r.year), count: Number(r.count) }));

	return {
		albums: rows.slice(0, limit).map(toLink),
		more: rows.length > limit,
		counts,
		artists,
		years,
	};
}

/** Keeping something means it was got to: a listen on that day, if none yet. */
export function listenIfNone(
	linkId: string,
	on: string,
	from: { device: string; byChat?: boolean },
): void {
	const has = getDb()
		.prepare("SELECT 1 FROM listen WHERE link_id = ? LIMIT 1")
		.get(linkId);
	if (!has) addListen(linkId, { on }, from);
}
