/**
 * Research: deciding where to buy one thing. Each folder sits on the
 * Research canvas; inside it, each source is a saved link with a price,
 * placed on the folder's own canvas. The cheapest, the range and the totals
 * are worked out on read, never stored.
 *
 * Prices are naira for now, kept in kobo. A price seen in another currency
 * is converted by whoever types it in; the original can go in the detail.
 */

import { freeSpot } from "../../lib/research-layout.ts";
import { getDb } from "../db/index.ts";
import { emit, newId } from "../drop/store.ts";
import {
	COLS,
	getLink,
	type Link,
	LinkError,
	type Row,
	saveLink,
	toLink,
} from "../links/store.ts";

export const STATUSES = ["open", "bought", "dropped"] as const;
export type Status = (typeof STATUSES)[number];
export type AddedBy = "you" | "claude";

/** The largest price accepted, in naira: a typo guard, not a budget. */
export const MAX_NAIRA = 1_000_000_000;

export interface SourcePreview {
	linkId: string;
	/** The page's title, or its site. */
	name: string;
	site: string;
	/** Price plus extra, in naira; null if not priced yet. */
	total: number | null;
}

export interface Folder {
	id: string;
	name: string;
	status: Status;
	/** The source it was bought from, if marked. */
	boughtLinkId: string | null;
	bought: SourcePreview | null;
	x: number;
	y: number;
	count: number;
	/** How many sources have no price yet (left out of cheapest and range). */
	unpriced: number;
	cheapest: SourcePreview | null;
	/** Lowest and highest priced totals, in naira. */
	range: { low: number; high: number } | null;
	/** The first few sources, cheapest first, for the folder's mini cards. */
	preview: SourcePreview[];
	createdAt: string;
	updatedAt: string;
}

export interface Source {
	link: Link;
	/** Naira, as the shop shows it; null: not priced yet. */
	price: number | null;
	/** Delivery, framing, customs, in naira. */
	extra: number | null;
	/** price + extra, in naira; null when there's no price. */
	total: number | null;
	currency: "NGN";
	/** What this offer is: the size, framed or not, ships from abroad. */
	detail: string | null;
	addedBy: AddedBy;
	pricedAt: string | null;
	x: number;
	y: number;
	cheapest: boolean;
	addedAt: string;
}

interface FolderRow {
	id: string;
	name: string;
	status: Status;
	bought_link_id: string | null;
	x: number;
	y: number;
	created_at: string;
	updated_at: string;
}

interface SourceRow {
	link_id: string;
	price: number | null;
	extra: number | null;
	detail: string | null;
	added_by: AddedBy;
	priced_at: string | null;
	x: number;
	y: number;
	added_at: string;
}

const FOLDER_COLS =
	"id, name, status, bought_link_id, x, y, created_at, updated_at";
const SOURCE_COLS =
	"rs.link_id, rs.price, rs.extra, rs.detail, rs.added_by, rs.priced_at, rs.x, rs.y, rs.added_at";

const changed = (id: string) => emit({ type: "research", id });

const line = (s: string | null | undefined, max: number) =>
	s?.replace(/\s+/g, " ").trim().slice(0, max) || null;

/** Naira (a number, decimals allowed) to kobo; null clears; undefined leaves. */
export function toKobo(value: unknown): number | null | undefined {
	if (value === undefined) return undefined;
	if (value === null || (typeof value === "string" && !value.trim()))
		return null;
	const n =
		typeof value === "string" ? Number(value.replace(/[₦,\s]/g, "")) : value;
	if (typeof n !== "number" || !Number.isFinite(n) || n < 0 || n > MAX_NAIRA)
		throw new LinkError("That price doesn't look right.");
	return Math.round(n * 100);
}

const naira = (kobo: number | null) => (kobo === null ? null : kobo / 100);
const totalKobo = (r: { price: number | null; extra: number | null }) =>
	r.price === null ? null : r.price + (r.extra ?? 0);

function cleanName(name: unknown): string {
	const n = typeof name === "string" ? line(name, 80) : null;
	if (!n) throw new LinkError("Give the folder a name.");
	return n;
}

function coord(v: unknown): number | undefined {
	if (v === undefined || v === null) return undefined;
	const n = Number(v);
	if (!Number.isFinite(n) || Math.abs(n) > 100_000)
		throw new LinkError("That position is off the canvas.");
	return Math.round(n);
}

// ------------------------------------------------------------------ reads

function sourceRows(researchId: string): (SourceRow & Row)[] {
	return getDb()
		.prepare(
			`SELECT ${SOURCE_COLS}, ${COLS} FROM research_source rs
			 JOIN link l ON l.id = rs.link_id
			 WHERE rs.research_id = ? ORDER BY rs.added_at, rs.link_id`,
		)
		.all(researchId) as unknown as (SourceRow & Row)[];
}

/** Cheapest first; unpriced last, in the order they were added. */
function byTotal<T extends { price: number | null; extra: number | null }>(
	rows: T[],
): T[] {
	return [...rows].sort((a, b) => {
		const ta = totalKobo(a);
		const tb = totalKobo(b);
		if (ta === null || tb === null)
			return ta === null ? (tb === null ? 0 : 1) : -1;
		return ta - tb;
	});
}

function preview(r: SourceRow & Row): SourcePreview {
	return {
		linkId: r.link_id,
		name: r.title || r.site,
		site: r.site,
		total: naira(totalKobo(r)),
	};
}

function toFolder(r: FolderRow): Folder {
	const rows = byTotal(sourceRows(r.id));
	const priced = rows.filter((s) => s.price !== null);
	const totals = priced.map((s) => totalKobo(s) as number);
	return {
		id: r.id,
		name: r.name,
		status: r.status,
		boughtLinkId: r.bought_link_id,
		bought: (() => {
			const b = rows.find((s) => s.link_id === r.bought_link_id);
			return b ? preview(b) : null;
		})(),
		x: r.x,
		y: r.y,
		count: rows.length,
		unpriced: rows.length - priced.length,
		cheapest: priced[0] ? preview(priced[0]) : null,
		range: totals.length
			? { low: totals[0] / 100, high: totals[totals.length - 1] / 100 }
			: null,
		preview: rows.slice(0, 3).map(preview),
		createdAt: r.created_at,
		updatedAt: r.updated_at,
	};
}

/** Every folder, most recently changed first. */
export function listResearch(): Folder[] {
	return (
		getDb()
			.prepare(
				`SELECT ${FOLDER_COLS} FROM research ORDER BY updated_at DESC, id DESC`,
			)
			.all() as unknown as FolderRow[]
	).map(toFolder);
}

function folderRow(id: string): FolderRow | undefined {
	return getDb()
		.prepare(`SELECT ${FOLDER_COLS} FROM research WHERE id = ?`)
		.get(id) as unknown as FolderRow | undefined;
}

export function getFolder(id: string): Folder | null {
	const r = folderRow(id);
	return r ? toFolder(r) : null;
}

/** A folder by name, ignoring case and spacing. */
export function findFolderByName(name: string): Folder | null {
	const n = line(name, 80)?.toLowerCase();
	if (!n) return null;
	const r = (
		getDb()
			.prepare(
				`SELECT ${FOLDER_COLS} FROM research ORDER BY updated_at DESC, id DESC`,
			)
			.all() as unknown as FolderRow[]
	).find((f) => f.name.toLowerCase() === n);
	return r ? toFolder(r) : null;
}

/** A folder with its sources, in the order they were added. */
export function getResearch(
	id: string,
): { folder: Folder; sources: Source[] } | null {
	const r = folderRow(id);
	if (!r) return null;
	const folder = toFolder(r);
	const sources = sourceRows(id).map(
		(s): Source => ({
			link: toLink(s),
			price: naira(s.price),
			extra: naira(s.extra),
			total: naira(totalKobo(s)),
			currency: "NGN",
			detail: s.detail,
			addedBy: s.added_by,
			pricedAt: s.priced_at,
			x: s.x,
			y: s.y,
			cheapest: folder.cheapest?.linkId === s.link_id,
			addedAt: s.added_at,
		}),
	);
	return { folder, sources };
}

// ----------------------------------------------------------------- writes

function touch(id: string): void {
	getDb()
		.prepare("UPDATE research SET updated_at = ? WHERE id = ?")
		.run(new Date().toISOString(), id);
}

/** Where a new thing goes when no place is given: the next free slot. */
function nextSlot(
	taken: { x: number; y: number }[],
	opts: { w: number; h: number; cols: number; x0: number; y0: number },
): { x: number; y: number } {
	for (let i = 0; ; i++) {
		const x = opts.x0 + (i % opts.cols) * opts.w;
		const y = opts.y0 + Math.floor(i / opts.cols) * opts.h;
		if (
			!taken.some(
				(t) => Math.abs(t.x - x) < opts.w / 2 && Math.abs(t.y - y) < opts.h / 2,
			)
		)
			return { x, y };
	}
}

export function createFolder(input: {
	name?: unknown;
	x?: unknown;
	y?: unknown;
}): Folder {
	const name = cleanName(input.name);
	const x = coord(input.x);
	const y = coord(input.y);
	// Asked for a spot (the page asks for the middle of the screen) or not
	// (the connector), it never lands on top of a folder already there.
	const place = freeSpot(
		getDb()
			.prepare("SELECT x, y FROM research WHERE status = 'open'")
			.all() as { x: number; y: number }[],
		x !== undefined && y !== undefined ? { x, y } : { x: 100, y: 40 },
	);
	const now = new Date().toISOString();
	const id = newId();
	getDb()
		.prepare(
			`INSERT INTO research (id, name, x, y, created_at, updated_at)
			 VALUES (?, ?, ?, ?, ?, ?)`,
		)
		.run(id, name, place.x, place.y, now, now);
	changed(id);
	return getFolder(id) as Folder;
}

/**
 * Rename, move, or mark bought, dropped or open again. Bought can name the
 * source it was bought from; that source must be in the folder.
 */
export function updateFolder(
	id: string,
	patch: {
		name?: unknown;
		x?: unknown;
		y?: unknown;
		status?: unknown;
		boughtLinkId?: unknown;
	},
): Folder | null {
	const cur = folderRow(id);
	if (!cur) return null;
	const name = patch.name !== undefined ? cleanName(patch.name) : cur.name;
	const x = coord(patch.x) ?? cur.x;
	const y = coord(patch.y) ?? cur.y;
	let status = cur.status;
	if (patch.status !== undefined) {
		if (!(STATUSES as readonly unknown[]).includes(patch.status))
			throw new LinkError("Status is open, bought or dropped.");
		status = patch.status as Status;
	}
	let bought = cur.bought_link_id;
	if (patch.boughtLinkId !== undefined) {
		bought = typeof patch.boughtLinkId === "string" ? patch.boughtLinkId : null;
		if (
			bought &&
			!getDb()
				.prepare(
					"SELECT 1 FROM research_source WHERE research_id = ? AND link_id = ?",
				)
				.get(id, bought)
		)
			throw new LinkError("That source isn't in this folder.");
	}
	if (status !== "bought") bought = null;
	// Moving a folder isn't a change worth putting it first for.
	const moved =
		patch.name === undefined &&
		patch.status === undefined &&
		patch.boughtLinkId === undefined;
	getDb()
		.prepare(
			"UPDATE research SET name = ?, x = ?, y = ?, status = ?, bought_link_id = ?, updated_at = ? WHERE id = ?",
		)
		.run(
			name,
			x,
			y,
			status,
			bought,
			moved ? cur.updated_at : new Date().toISOString(),
			id,
		);
	changed(id);
	return getFolder(id);
}

/** The folder goes; its links stay saved in Links. */
export function deleteFolder(id: string): void {
	getDb().prepare("DELETE FROM research WHERE id = ?").run(id);
	changed(id);
}

export interface SourceInput {
	price?: unknown;
	extra?: unknown;
	detail?: unknown;
	x?: unknown;
	y?: unknown;
}

/**
 * Put a link in a folder as a source, saving the URL first if it's new.
 * Adding one that's already there updates what's given (a new price, say)
 * and keeps the rest.
 */
export function addSource(
	researchId: string,
	input: SourceInput & {
		url?: unknown;
		linkId?: unknown;
		/** Goes on the link, as when saving it in Links. */
		note?: unknown;
		addedBy: AddedBy;
		device: string;
	},
): { source: Source; existed: boolean } {
	if (!folderRow(researchId)) throw new LinkError("No such folder.", 404);
	let linkId: string;
	if (typeof input.linkId === "string" && input.linkId) {
		if (!getLink(input.linkId)) throw new LinkError("No such link.", 404);
		linkId = input.linkId;
	} else if (typeof input.url === "string" && input.url.trim()) {
		linkId = saveLink({
			url: input.url,
			note: typeof input.note === "string" ? input.note.slice(0, 5000) : null,
			device: input.device,
		}).link.id;
	} else throw new LinkError("Give a web address or a saved link.");

	const db = getDb();
	const existed = Boolean(
		db
			.prepare(
				"SELECT 1 FROM research_source WHERE research_id = ? AND link_id = ?",
			)
			.get(researchId, linkId),
	);
	if (existed) {
		updateSource(researchId, linkId, input);
	} else {
		const price = toKobo(input.price) ?? null;
		const extra = toKobo(input.extra) ?? null;
		const x = coord(input.x);
		const y = coord(input.y);
		const place =
			x !== undefined && y !== undefined
				? { x, y }
				: nextSlot(
						db
							.prepare("SELECT x, y FROM research_source WHERE research_id = ?")
							.all(researchId) as { x: number; y: number }[],
						// Right of the summary card, over the canvas's top left.
						{ w: 290, h: 260, cols: 3, x0: 360, y0: 40 },
					);
		const now = new Date().toISOString();
		db.prepare(
			`INSERT INTO research_source
			 (research_id, link_id, price, extra, detail, added_by, priced_at, x, y, added_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
		).run(
			researchId,
			linkId,
			price,
			extra,
			typeof input.detail === "string" ? line(input.detail, 300) : null,
			input.addedBy,
			price !== null || extra !== null ? now : null,
			place.x,
			place.y,
			now,
		);
		touch(researchId);
		changed(researchId);
	}
	const source = getResearch(researchId)?.sources.find(
		(s) => s.link.id === linkId,
	) as Source;
	return { source, existed };
}

/** Change a source's price, extra, detail or place. Null clears a price. */
export function updateSource(
	researchId: string,
	linkId: string,
	patch: SourceInput,
): Source | null {
	const db = getDb();
	const cur = db
		.prepare(
			"SELECT price, extra, detail, priced_at, x, y FROM research_source WHERE research_id = ? AND link_id = ?",
		)
		.get(researchId, linkId) as
		| {
				price: number | null;
				extra: number | null;
				detail: string | null;
				priced_at: string | null;
				x: number;
				y: number;
		  }
		| undefined;
	if (!cur) return null;
	const p = toKobo(patch.price);
	const e = toKobo(patch.extra);
	const price = p === undefined ? cur.price : p;
	const extra = e === undefined ? cur.extra : e;
	const repriced = price !== cur.price || extra !== cur.extra;
	const detail =
		patch.detail === undefined
			? cur.detail
			: typeof patch.detail === "string"
				? line(patch.detail, 300)
				: null;
	db.prepare(
		`UPDATE research_source SET price = ?, extra = ?, detail = ?, priced_at = ?, x = ?, y = ?
		 WHERE research_id = ? AND link_id = ?`,
	).run(
		price,
		extra,
		detail,
		repriced ? new Date().toISOString() : cur.priced_at,
		coord(patch.x) ?? cur.x,
		coord(patch.y) ?? cur.y,
		researchId,
		linkId,
	);
	// A move alone doesn't count as the folder changing.
	if (repriced || detail !== cur.detail) touch(researchId);
	changed(researchId);
	return (
		getResearch(researchId)?.sources.find((s) => s.link.id === linkId) ?? null
	);
}

/** Take a source out of a folder. The link stays saved. */
export function removeSource(researchId: string, linkId: string): void {
	const r = getDb()
		.prepare(
			"DELETE FROM research_source WHERE research_id = ? AND link_id = ?",
		)
		.run(researchId, linkId);
	if (!r.changes) return;
	getDb()
		.prepare(
			"UPDATE research SET bought_link_id = NULL WHERE id = ? AND bought_link_id = ?",
		)
		.run(researchId, linkId);
	touch(researchId);
	changed(researchId);
}
