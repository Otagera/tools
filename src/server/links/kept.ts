/**
 * Kept: links that stood out, looked back on by when they happened rather
 * than when they were saved. And collections: named, ordered sets of links
 * ("Late-night coding"), beside kinds and tags rather than instead of them.
 */

import { getDb } from "../db/index.ts";
import { emit, newId } from "../drop/store.ts";
import { listenIfNone } from "./listens.ts";
import {
	COLS,
	changed,
	getLink,
	type Link,
	LinkError,
	type Row,
	toLink,
} from "./store.ts";

export interface KeepInput {
	/** YYYY-MM-DD; defaults to the day it's kept (or stays as it was). */
	happenedOn?: string | null;
	why?: string | null;
	moment?: string | null;
}

const DAY = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day, not after tomorrow (time zones), not before 1900. */
export function validDay(day: string): boolean {
	if (!DAY.test(day)) return false;
	const d = new Date(`${day}T00:00:00Z`);
	if (Number.isNaN(d.getTime()) || d.toISOString().slice(0, 10) !== day)
		return false;
	return day >= "1900-01-01" && d.getTime() <= Date.now() + 2 * 86_400_000;
}

const line = (s: string | null | undefined, max: number) =>
	s?.replace(/\s+/g, " ").trim().slice(0, max) || null;

/**
 * Keep a link, or change how it's kept. Fields left out stay as they were;
 * null clears why or moment.
 */
export function keepLink(
	id: string,
	input: KeepInput = {},
	from: { device: string; byChat?: boolean } = { device: "Tools" },
): Link | null {
	const cur = getLink(id);
	if (!cur) return null;
	if (input.happenedOn && !validDay(input.happenedOn))
		throw new LinkError("That date doesn't look right.");
	const now = new Date().toISOString();
	const happenedOn =
		input.happenedOn || cur.kept?.happenedOn || now.slice(0, 10);
	const why =
		input.why !== undefined ? line(input.why, 300) : (cur.kept?.why ?? null);
	const moment =
		input.moment !== undefined
			? line(input.moment, 300)
			: (cur.kept?.moment ?? null);
	getDb()
		.prepare(
			`UPDATE link SET kept_at = COALESCE(kept_at, ?), happened_on = ?, why = ?, moment = ?, updated_at = ?
			 WHERE id = ?`,
		)
		.run(now, happenedOn, why, moment, now, id);
	// Keeping it means you got to it: a listen that day, if there's none.
	if (doneWord(cur.kind)) listenIfNone(id, happenedOn, from);
	changed(id);
	return getLink(id);
}

/** Kinds you listen to, watch or read: the ones with listens. */
export const doneWord = (kind: string | null): string | null =>
	kind === "music"
		? "Listened"
		: kind === "video" || kind === "film"
			? "Watched"
			: kind === "book" || kind === "article" || kind === "pdf"
				? "Read"
				: null;

/** Back to an ordinary link. Its collections are left alone. */
export function unkeepLink(id: string): Link | null {
	getDb()
		.prepare(
			"UPDATE link SET kept_at = NULL, happened_on = NULL, why = NULL, moment = NULL, updated_at = ? WHERE id = ?",
		)
		.run(new Date().toISOString(), id);
	changed(id);
	return getLink(id);
}

/** Kept links, latest happening first, optionally one year's. */
export function listKept(opts: {
	year?: number;
	limit?: number;
	offset?: number;
}): { links: Link[]; more: boolean } {
	const limit = Math.min(Math.max(opts.limit ?? 120, 1), 500);
	const offset = Math.max(opts.offset ?? 0, 0);
	const args: (string | number)[] = [];
	let where = "l.kept_at IS NOT NULL";
	if (opts.year) {
		where += " AND l.happened_on LIKE ?";
		args.push(`${opts.year}-%`);
	}
	const rows = getDb()
		.prepare(
			`SELECT ${COLS} FROM link l WHERE ${where}
			 ORDER BY l.happened_on DESC, l.kept_at DESC LIMIT ? OFFSET ?`,
		)
		.all(...args, limit + 1, offset) as unknown as Row[];
	return { links: rows.slice(0, limit).map(toLink), more: rows.length > limit };
}

/** Years with something kept, newest first. */
export function keptYears(): { year: number; count: number }[] {
	return getDb()
		.prepare(
			`SELECT substr(happened_on, 1, 4) AS year, COUNT(*) AS count FROM link
			 WHERE kept_at IS NOT NULL GROUP BY year ORDER BY year DESC`,
		)
		.all()
		.map((r) => ({ year: Number(r.year), count: Number(r.count) }));
}

export function keptCount(): number {
	return Number(
		(
			getDb()
				.prepare("SELECT COUNT(*) AS n FROM link WHERE kept_at IS NOT NULL")
				.get() as { n: number }
		).n,
	);
}

// ------------------------------------------------------------ collections

export interface Collection {
	id: string;
	name: string;
	count: number;
	/** Pictures of the first few links, for a mosaic cover. */
	covers: string[];
	/** The kinds inside, most first. */
	kinds: string[];
	createdAt: string;
	updatedAt: string;
}

const collectionChanged = (id: string) => emit({ type: "collection", id });

function toCollection(r: {
	id: string;
	name: string;
	created_at: string;
	updated_at: string;
}): Collection {
	const db = getDb();
	const items = db
		.prepare(
			`SELECT l.id, l.image, l.kind FROM collection_item ci JOIN link l ON l.id = ci.link_id
			 WHERE ci.collection_id = ? ORDER BY ci.position`,
		)
		.all(r.id) as { id: string; image: string | null; kind: string | null }[];
	const kinds = new Map<string, number>();
	for (const it of items)
		if (it.kind) kinds.set(it.kind, (kinds.get(it.kind) ?? 0) + 1);
	return {
		id: r.id,
		name: r.name,
		count: items.length,
		covers: items
			.filter((it) => it.image)
			.slice(0, 4)
			.map((it) => `/api/links/${it.id}/image?v=${it.image}`),
		kinds: [...kinds].sort((a, b) => b[1] - a[1]).map(([k]) => k),
		createdAt: r.created_at,
		updatedAt: r.updated_at,
	};
}

/** Most recently changed first. */
export function listCollections(): Collection[] {
	return (
		getDb()
			.prepare(
				"SELECT id, name, created_at, updated_at FROM collection ORDER BY updated_at DESC",
			)
			.all() as {
			id: string;
			name: string;
			created_at: string;
			updated_at: string;
		}[]
	).map(toCollection);
}

export function getCollection(
	id: string,
): { collection: Collection; links: Link[] } | null {
	const r = getDb()
		.prepare(
			"SELECT id, name, created_at, updated_at FROM collection WHERE id = ?",
		)
		.get(id) as
		| { id: string; name: string; created_at: string; updated_at: string }
		| undefined;
	if (!r) return null;
	const rows = getDb()
		.prepare(
			`SELECT ${COLS} FROM collection_item ci JOIN link l ON l.id = ci.link_id
			 WHERE ci.collection_id = ? ORDER BY ci.position`,
		)
		.all(id) as unknown as Row[];
	return { collection: toCollection(r), links: rows.map(toLink) };
}

function cleanName(name: unknown): string {
	const n = typeof name === "string" ? line(name, 80) : null;
	if (!n) throw new LinkError("Give the collection a name.");
	return n;
}

export function createCollection(name: unknown): Collection {
	const n = cleanName(name);
	const now = new Date().toISOString();
	const id = newId();
	getDb()
		.prepare(
			"INSERT INTO collection (id, name, created_at, updated_at) VALUES (?, ?, ?, ?)",
		)
		.run(id, n, now, now);
	collectionChanged(id);
	return getCollection(id)?.collection as Collection;
}

export function renameCollection(id: string, name: unknown): Collection | null {
	const n = cleanName(name);
	getDb()
		.prepare("UPDATE collection SET name = ?, updated_at = ? WHERE id = ?")
		.run(n, new Date().toISOString(), id);
	collectionChanged(id);
	return getCollection(id)?.collection ?? null;
}

/** The links stay; only the collection goes. */
export function deleteCollection(id: string): void {
	const linkIds = (
		getDb()
			.prepare("SELECT link_id FROM collection_item WHERE collection_id = ?")
			.all(id) as { link_id: string }[]
	).map((r) => r.link_id);
	getDb().prepare("DELETE FROM collection WHERE id = ?").run(id);
	collectionChanged(id);
	for (const l of linkIds) changed(l);
}

function touch(id: string): void {
	getDb()
		.prepare("UPDATE collection SET updated_at = ? WHERE id = ?")
		.run(new Date().toISOString(), id);
}

/** Add a link at the end. Adding one that's already in is a no-op. */
export function addToCollection(id: string, linkId: string): boolean {
	const db = getDb();
	if (!db.prepare("SELECT 1 FROM collection WHERE id = ?").get(id))
		throw new LinkError("No such collection.", 404);
	if (!getLink(linkId)) throw new LinkError("No such link.", 404);
	const { next } = db
		.prepare(
			"SELECT COALESCE(MAX(position), 0) + 1 AS next FROM collection_item WHERE collection_id = ?",
		)
		.get(id) as { next: number };
	const r = db
		.prepare(
			`INSERT OR IGNORE INTO collection_item (collection_id, link_id, position, added_at)
			 VALUES (?, ?, ?, ?)`,
		)
		.run(id, linkId, next, new Date().toISOString());
	if (r.changes) {
		touch(id);
		collectionChanged(id);
		changed(linkId);
	}
	return Boolean(r.changes);
}

export function removeFromCollection(id: string, linkId: string): void {
	const r = getDb()
		.prepare(
			"DELETE FROM collection_item WHERE collection_id = ? AND link_id = ?",
		)
		.run(id, linkId);
	if (r.changes) {
		touch(id);
		collectionChanged(id);
		changed(linkId);
	}
}

/** Put the collection's links in this order; ids not given keep their place after. */
export function reorderCollection(id: string, order: string[]): void {
	const db = getDb();
	const current = (
		db
			.prepare(
				"SELECT link_id FROM collection_item WHERE collection_id = ? ORDER BY position",
			)
			.all(id) as { link_id: string }[]
	).map((r) => r.link_id);
	const wanted = order.filter((l) => current.includes(l));
	const rest = current.filter((l) => !wanted.includes(l));
	const set = db.prepare(
		"UPDATE collection_item SET position = ? WHERE collection_id = ? AND link_id = ?",
	);
	db.exec("BEGIN");
	try {
		[...wanted, ...rest].forEach((l, i) => {
			set.run(i + 1, id, l);
		});
		db.exec("COMMIT");
	} catch (e) {
		db.exec("ROLLBACK");
		throw e;
	}
	touch(id);
	collectionChanged(id);
}
