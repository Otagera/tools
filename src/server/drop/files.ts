/**
 * Where a drop's bytes live: on the Hetzner volume (the one comics' cache
 * also uses), under TOOLS_DATA_DIR.
 *
 * Uploads arrive in chunks (Traefik cuts any single request off after 60s,
 * which a phone on mobile data would hit with one big PUT), land in
 * uploadsDir, and are renamed into filesDir when complete.
 *
 * The volume is shared with comics, so Tools has a hard quota: an upload
 * that wouldn't fit is refused up front. Maintenance deletes unpinned files
 * past their expiry (keeping the row as history) and clears abandoned
 * uploads. Pinned files never expire and count against the quota.
 */

import {
	createReadStream,
	createWriteStream,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	statSync,
	truncateSync,
	writeFileSync,
} from "node:fs";
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import { config } from "../config.ts";
import { getDb } from "../db/index.ts";
import { createLogger } from "../log.ts";
import {
	addFile,
	type DropItem,
	deleteItem,
	getFile,
	liveFiles,
	localBytes,
	markExpired,
	newId,
	type StoredFile,
	touch,
} from "./store.ts";

const log = createLogger("drop");

export class DropError extends Error {
	readonly status: number;
	readonly extra: Record<string, unknown>;
	constructor(
		message: string,
		status: number,
		extra: Record<string, unknown> = {},
	) {
		super(message);
		this.status = status;
		this.extra = extra;
	}
}

const localFile = (rel: string) => join(config.filesDir, rel);
const uploadFile = (id: string) => join(config.uploadsDir, id);

export function cleanName(name: string | null | undefined): string {
	const n = (name ?? "")
		// biome-ignore lint/suspicious/noControlCharactersInRegex: stripping them is the point
		.replace(/[\x00-\x1f\x7f]/g, "")
		.split(/[/\\]/)
		.pop()
		?.trim();
	return (n || "file").slice(0, 200);
}

function checkRoom(size: number): void {
	if (!Number.isFinite(size) || size < 0)
		throw new DropError("Missing file size.", 400);
	if (size > config.drop.maxFileBytes)
		throw new DropError(
			`Too big: the limit is ${Math.round(config.drop.maxFileBytes / 1048576)} MB.`,
			413,
		);
	if (usedBytes() + size > config.drop.quotaBytes)
		throw new DropError(
			"Storage is full. Delete or unpin some files first.",
			507,
		);
}

/** Stored files plus uploads in progress (they're promised space). */
export function usedBytes(): number {
	const pending = (
		getDb()
			.prepare("SELECT COALESCE(SUM(size), 0) AS n FROM drop_upload")
			.get() as { n: number }
	).n;
	return localBytes() + pending;
}

// ---------------------------------------------------------- chunked uploads

interface UploadRow {
	id: string;
	name: string;
	mime: string;
	size: number;
	received: number;
	text: string | null;
	device: string;
}

export function startUpload(u: {
	name: string;
	mime: string;
	size: number;
	text?: string | null;
	device: string;
}): { id: string; chunkBytes: number } {
	checkRoom(u.size);
	mkdirSync(config.uploadsDir, { recursive: true });
	const id = newId();
	getDb()
		.prepare(
			"INSERT INTO drop_upload (id, name, mime, size, text, device, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
		)
		.run(
			id,
			cleanName(u.name),
			u.mime || "application/octet-stream",
			u.size,
			u.text?.trim() || null,
			u.device,
			new Date().toISOString(),
		);
	// An empty file has no chunks, so this is all it gets.
	writeFileSync(uploadFile(id), "");
	return { id, chunkBytes: config.drop.chunkBytes };
}

function uploadRow(id: string): UploadRow {
	const r = getDb().prepare("SELECT * FROM drop_upload WHERE id = ?").get(id) as
		| UploadRow
		| undefined;
	if (!r) throw new DropError("No such upload; start again.", 404);
	return r;
}

function sizeOf(path: string): number {
	try {
		return statSync(path).size;
	} catch {
		return 0;
	}
}

/** Append one chunk at `offset`. A wrong offset answers with what was received, so a client can resume. */
export async function writeChunk(
	id: string,
	offset: number,
	body: ReadableStream<Uint8Array> | null,
): Promise<{ received: number }> {
	const u = uploadRow(id);
	const have = sizeOf(uploadFile(id));
	if (offset !== have)
		throw new DropError("Offset mismatch.", 409, { received: have });
	if (!body) throw new DropError("Empty chunk.", 400);
	const limit = Math.min(config.drop.chunkBytes, u.size - have);
	let seen = 0;
	const cap = new Transform({
		transform(chunk: Buffer, _enc, cb) {
			seen += chunk.length;
			if (seen > limit) cb(new DropError("Chunk too large.", 413));
			else cb(null, chunk);
		},
	});
	try {
		await pipeline(
			Readable.fromWeb(body as never),
			cap,
			createWriteStream(uploadFile(id), { flags: "a" }),
		);
	} catch (error) {
		// Keep only whole chunks: cut back to where this one started.
		truncateSync(uploadFile(id), have);
		if (error instanceof DropError) throw error;
		throw new DropError("Upload interrupted.", 400, { received: have });
	}
	const received = sizeOf(uploadFile(id));
	getDb()
		.prepare("UPDATE drop_upload SET received = ? WHERE id = ?")
		.run(received, id);
	return { received };
}

export function finishUpload(id: string): DropItem {
	const u = uploadRow(id);
	const have = sizeOf(uploadFile(id));
	if (have !== u.size)
		throw new DropError("Upload incomplete.", 409, { received: have });
	mkdirSync(config.filesDir, { recursive: true });
	renameSync(uploadFile(id), localFile(id));
	getDb().prepare("DELETE FROM drop_upload WHERE id = ?").run(id);
	const item = addFile({
		id,
		name: u.name,
		mime: u.mime,
		size: u.size,
		localPath: id,
		text: u.text,
		device: u.device,
	});
	log.info("DROP_FILE_ADDED", { size: u.size, device: u.device });
	scheduleMaintenance();
	return item;
}

export function cancelUpload(id: string): void {
	getDb().prepare("DELETE FROM drop_upload WHERE id = ?").run(id);
	rmSync(uploadFile(id), { force: true });
}

/** For the share fallback (no service worker): a whole file already in memory. */
export async function saveBlob(
	file: Blob & { name?: string },
	device: string,
	text: string | null,
): Promise<DropItem> {
	checkRoom(file.size);
	mkdirSync(config.filesDir, { recursive: true });
	const id = newId();
	await writeFile(localFile(id), Buffer.from(await file.arrayBuffer()));
	const item = addFile({
		id,
		name: cleanName(file.name),
		mime: file.type || "application/octet-stream",
		size: file.size,
		localPath: id,
		text,
		device,
	});
	scheduleMaintenance();
	return item;
}

// ----------------------------------------------------------------- serving

/** Shown in the page only when the browser can't run it as script. */
const INLINE_SAFE =
	/^(image\/(png|jpe?g|gif|webp|avif|heic|heif|bmp)|video\/|audio\/|application\/pdf$)/;

function disposition(name: string, inline: boolean): string {
	const ascii = name.replace(/[^\x20-\x7e]|["\\]/g, "_");
	return `${inline ? "inline" : "attachment"}; filename="${ascii}"; filename*=UTF-8''${encodeURIComponent(name)}`;
}

/** A stored file's bytes, for callers that cannot take a Response (MCP). */
export function readFileBytes(id: string): { file: StoredFile; bytes: Buffer } {
	const f = getFile(id);
	if (!f?.localPath) throw new DropError("That file has expired.", 410);
	touch(id);
	return { file: f, bytes: readFileSync(localFile(f.localPath)) };
}

export function serveFile(
	id: string,
	opts: { inline: boolean; range: string | null },
): Response {
	const f = getFile(id);
	if (!f?.localPath) throw new DropError("That file has expired.", 410);
	touch(id);
	const inline = opts.inline && INLINE_SAFE.test(f.mime);
	const headers = new Headers({
		"Content-Type": inline ? f.mime : f.mime || "application/octet-stream",
		"Content-Disposition": disposition(f.name, inline),
		"X-Content-Type-Options": "nosniff",
		// Even if something renders, it runs with no script and no origin.
		"Content-Security-Policy":
			"sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src 'self'; media-src 'self'",
		"Cache-Control": "private, max-age=3600",
	});

	{
		const path = localFile(f.localPath);
		const size = sizeOf(path);
		headers.set("Accept-Ranges", "bytes");
		const m = opts.range?.match(/^bytes=(\d*)-(\d*)$/);
		if (m && (m[1] || m[2])) {
			let start = m[1] ? Number(m[1]) : size - Number(m[2]);
			let end = m[1] && m[2] ? Number(m[2]) : size - 1;
			start = Math.max(0, start);
			end = Math.min(end, size - 1);
			if (start > end) {
				headers.set("Content-Range", `bytes */${size}`);
				return new Response(null, { status: 416, headers });
			}
			headers.set("Content-Range", `bytes ${start}-${end}/${size}`);
			headers.set("Content-Length", String(end - start + 1));
			return new Response(
				Readable.toWeb(createReadStream(path, { start, end })) as never,
				{ status: 206, headers },
			);
		}
		headers.set("Content-Length", String(size));
		return new Response(Readable.toWeb(createReadStream(path)) as never, {
			headers,
		});
	}
}

// ---------------------------------------------------------------- deletion

function removeBytes(f: StoredFile): void {
	if (f.localPath) rmSync(localFile(f.localPath), { force: true });
}

export function removeItem(id: string): void {
	const f = getFile(id);
	deleteItem(id);
	if (f) removeBytes(f);
}

// ------------------------------------------------------------- maintenance

/** Pure: which files are past their expiry. Pinned files never are. */
export function expired(files: StoredFile[], now: number): string[] {
	return files
		.filter((f) => !f.pinned && f.expiresAt && Date.parse(f.expiresAt) <= now)
		.map((f) => f.id);
}

let pending: ReturnType<typeof setTimeout> | undefined;

/** Run maintenance soon (debounced), e.g. after an upload. */
export function scheduleMaintenance(delayMs = 2000): void {
	if (pending) return;
	pending = setTimeout(() => {
		pending = undefined;
		try {
			runMaintenance();
		} catch (e) {
			log.error("DROP_MAINTENANCE_FAILED", undefined, e);
		}
	}, delayMs);
	pending.unref?.();
}

export function runMaintenance(): { expired: number; abandoned: number } {
	const files = liveFiles();
	const byId = new Map(files.map((f) => [f.id, f]));
	const gone = expired(files, Date.now());
	for (const id of gone) {
		removeBytes(byId.get(id) as StoredFile);
		markExpired(id);
	}

	// Uploads abandoned half-way.
	const cutoff = new Date(Date.now() - config.drop.uploadStaleMs).toISOString();
	const stale = getDb()
		.prepare("SELECT id FROM drop_upload WHERE created_at < ?")
		.all(cutoff) as { id: string }[];
	for (const { id } of stale) cancelUpload(id);
	// Files in uploadsDir with no row (a crash between steps).
	try {
		const known = new Set(
			(
				getDb().prepare("SELECT id FROM drop_upload").all() as {
					id: string;
				}[]
			).map((r) => r.id),
		);
		for (const name of readdirSync(config.uploadsDir))
			if (!known.has(name))
				rmSync(join(config.uploadsDir, name), { force: true });
	} catch {}

	if (gone.length || stale.length)
		log.info("DROP_MAINTENANCE", {
			expired: gone.length,
			abandoned: stale.length,
		});
	return { expired: gone.length, abandoned: stale.length };
}
