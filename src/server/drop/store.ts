/**
 * Drop items: rows, and the live event bus the feed listens to.
 * Dependency-free so the maintenance CLI can import it.
 */

import { randomBytes } from "node:crypto";
import { config } from "../config.ts";
import { getDb } from "../db/index.ts";

export interface DropItem {
	id: string;
	kind: "text" | "file";
	text: string | null;
	name: string | null;
	mime: string | null;
	size: number | null;
	device: string;
	pinned: boolean;
	createdAt: string;
	expiresAt: string | null;
	expiredAt: string | null;
	/** The bytes are still there (always true for text). */
	local: boolean;
}

interface Row {
	id: string;
	kind: "text" | "file";
	text: string | null;
	name: string | null;
	mime: string | null;
	size: number | null;
	local_path: string | null;
	device: string;
	pinned: number;
	created_at: string;
	expires_at: string | null;
	expired_at: string | null;
	last_access_at: string;
}

export interface StoredFile {
	id: string;
	name: string;
	mime: string;
	size: number;
	localPath: string | null;
	pinned: boolean;
	expiresAt: string | null;
	lastAccessAt: string;
}

const toItem = (r: Row): DropItem => ({
	id: r.id,
	kind: r.kind,
	text: r.text,
	name: r.name,
	mime: r.mime,
	size: r.size,
	device: r.device,
	pinned: Boolean(r.pinned),
	createdAt: r.created_at,
	expiresAt: r.pinned ? null : r.expires_at,
	expiredAt: r.expired_at,
	local: r.kind === "text" || Boolean(r.local_path),
});

const toFile = (r: Row): StoredFile => ({
	id: r.id,
	name: r.name ?? "file",
	mime: r.mime ?? "application/octet-stream",
	size: r.size ?? 0,
	localPath: r.local_path,
	pinned: Boolean(r.pinned),
	expiresAt: r.expires_at,
	lastAccessAt: r.last_access_at,
});

let lastMs = 0;
let seq = 0;

/**
 * Time-sortable id: 9 base36 chars of milliseconds, a 3-char counter so ids
 * made in the same millisecond still sort in order, then randomness.
 */
export function newId(now = Date.now()): string {
	if (now <= lastMs) seq++;
	else {
		lastMs = now;
		seq = 0;
	}
	return (
		lastMs.toString(36).padStart(9, "0") +
		seq.toString(36).padStart(3, "0") +
		randomBytes(4).toString("base64url")
	);
}

// ------------------------------------------------------------- live events

export type DropEvent =
	| { type: "added"; item: DropItem }
	| { type: "updated"; item: DropItem }
	| { type: "removed"; id: string }
	/** A link was saved, changed, fetched or deleted: refetch it by id. */
	| { type: "link"; id: string }
	/** A collection was made, renamed, reordered, filled or deleted. */
	| { type: "collection"; id: string }
	/** A research folder or one of its sources changed. */
	| { type: "research"; id: string };

const listeners = new Set<(e: DropEvent) => void>();

export function onDropEvent(fn: (e: DropEvent) => void): () => void {
	listeners.add(fn);
	return () => listeners.delete(fn);
}

export function emit(e: DropEvent): void {
	for (const fn of listeners) {
		try {
			fn(e);
		} catch {}
	}
}

// ------------------------------------------------------------------- reads

export function listItems(opts: { limit?: number; before?: string } = {}): {
	items: DropItem[];
	more: boolean;
} {
	const limit = Math.min(Math.max(opts.limit ?? 50, 1), 200);
	const rows = (opts.before
		? getDb()
				.prepare(
					"SELECT * FROM drop_item WHERE id < ? ORDER BY id DESC LIMIT ?",
				)
				.all(opts.before, limit + 1)
		: getDb()
				.prepare("SELECT * FROM drop_item ORDER BY id DESC LIMIT ?")
				.all(limit + 1)) as unknown as Row[];
	return { items: rows.slice(0, limit).map(toItem), more: rows.length > limit };
}

function row(id: string): Row | undefined {
	return getDb().prepare("SELECT * FROM drop_item WHERE id = ?").get(id) as
		| Row
		| undefined;
}

export function getItem(id: string): DropItem | null {
	const r = row(id);
	return r ? toItem(r) : null;
}

export function getFile(id: string): StoredFile | null {
	const r = row(id);
	return r && r.kind === "file" ? toFile(r) : null;
}

/** Every file whose bytes still exist somewhere. */
export function liveFiles(): StoredFile[] {
	return (
		getDb()
			.prepare(
				"SELECT * FROM drop_item WHERE kind = 'file' AND local_path IS NOT NULL",
			)
			.all() as unknown as Row[]
	).map(toFile);
}

export function localBytes(): number {
	return (
		getDb()
			.prepare(
				"SELECT COALESCE(SUM(size), 0) AS n FROM drop_item WHERE local_path IS NOT NULL",
			)
			.get() as { n: number }
	).n;
}

// ------------------------------------------------------------------ writes

export function addText(text: string, device: string): DropItem {
	const now = new Date().toISOString();
	const id = newId();
	getDb()
		.prepare(
			"INSERT INTO drop_item (id, kind, text, device, created_at, last_access_at) VALUES (?, 'text', ?, ?, ?, ?)",
		)
		.run(id, text, device, now, now);
	const item = getItem(id) as DropItem;
	emit({ type: "added", item });
	return item;
}

export function addFile(f: {
	id: string;
	name: string;
	mime: string;
	size: number;
	localPath: string;
	text: string | null;
	device: string;
}): DropItem {
	const now = new Date();
	const expires = new Date(now.getTime() + config.drop.fileDays * 86_400_000);
	getDb()
		.prepare(
			`INSERT INTO drop_item (id, kind, text, name, mime, size, local_path, device, created_at, expires_at, last_access_at)
			 VALUES (?, 'file', ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			f.id,
			f.text,
			f.name,
			f.mime,
			f.size,
			f.localPath,
			f.device,
			now.toISOString(),
			expires.toISOString(),
			now.toISOString(),
		);
	const item = getItem(f.id) as DropItem;
	emit({ type: "added", item });
	return item;
}

function changed(id: string): DropItem | null {
	const item = getItem(id);
	if (item) emit({ type: "updated", item });
	return item;
}

export function setPinned(id: string, pinned: boolean): DropItem | null {
	const now = Date.now();
	// Unpinning starts the expiry clock again rather than expiring at once.
	const expires = new Date(
		now + config.drop.fileDays * 86_400_000,
	).toISOString();
	getDb()
		.prepare(
			`UPDATE drop_item SET pinned = ?,
			 expires_at = CASE WHEN kind = 'file' AND ? = 0 THEN ? ELSE expires_at END
			 WHERE id = ?`,
		)
		.run(pinned ? 1 : 0, pinned ? 1 : 0, expires, id);
	return changed(id);
}

export function markExpired(id: string): void {
	getDb()
		.prepare(
			"UPDATE drop_item SET local_path = NULL, expired_at = ? WHERE id = ?",
		)
		.run(new Date().toISOString(), id);
	changed(id);
}

export function touch(id: string): void {
	getDb()
		.prepare("UPDATE drop_item SET last_access_at = ? WHERE id = ?")
		.run(new Date().toISOString(), id);
}

export function deleteItem(id: string): void {
	getDb().prepare("DELETE FROM drop_item WHERE id = ?").run(id);
	emit({ type: "removed", id });
}
