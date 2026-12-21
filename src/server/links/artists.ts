/**
 * Artist names merged into one, as rules that last: "Dave" means "Santan
 * Dave", for the albums there now and the ones saved later. You make rules
 * by renaming; MusicBrainz makes them when two names turn out to be one
 * artist (the same artist id). Undoing a rule puts the page's names back,
 * and MusicBrainz won't make that one again.
 */

import { getDb } from "../db/index.ts";
import { changed, LinkError } from "./store.ts";

export interface ArtistRule {
	name: string;
	canonical: string;
	source: "you" | "musicbrainz";
	createdAt: string;
}

const clean = (s: string) => s.replace(/\s+/g, " ").trim().slice(0, 200);

/** The name to use for an artist, after any rule. */
export function resolveArtist(name: string | null): string | null {
	if (!name) return name;
	const r = getDb()
		.prepare("SELECT canonical FROM artist_rule WHERE name = ? AND active = 1")
		.get(clean(name)) as { canonical: string } | undefined;
	return r?.canonical ?? name;
}

function renameLinks(from: string, to: string, includeEdited: boolean): number {
	const db = getDb();
	const ids = (
		db
			.prepare(
				`SELECT id FROM link WHERE artist = ? COLLATE NOCASE ${includeEdited ? "" : "AND artist_edited = 0"}`,
			)
			.all(from) as { id: string }[]
	).map((r) => r.id);
	const now = new Date().toISOString();
	const set = db.prepare(
		"UPDATE link SET artist = ?, updated_at = ? WHERE id = ?",
	);
	for (const id of ids) {
		set.run(to, now, id);
		changed(id);
	}
	return ids.length;
}

function saveRule(
	name: string,
	canonical: string,
	source: ArtistRule["source"],
) {
	const db = getDb();
	// No loops: a rule from the new name would point back.
	db.prepare("DELETE FROM artist_rule WHERE name = ?").run(canonical);
	// Rules that ended at the old name now end at the new one.
	db.prepare(
		"UPDATE artist_rule SET canonical = ? WHERE canonical = ? COLLATE NOCASE",
	).run(canonical, name);
	db.prepare(
		`INSERT INTO artist_rule (name, canonical, source, active, created_at) VALUES (?, ?, ?, 1, ?)
		 ON CONFLICT (name) DO UPDATE SET canonical = excluded.canonical, source = excluded.source, active = 1`,
	).run(name, canonical, source, new Date().toISOString());
}

/**
 * One name for all an artist's albums ("Dave" into "Santan Dave"), now and
 * for albums saved later. Returns how many albums were renamed.
 */
export function renameArtist(from: string, to: string): number {
	const old = clean(from);
	const name = clean(to);
	if (!old || !name) throw new LinkError("Give both names.");
	if (old.toLowerCase() !== name.toLowerCase()) saveRule(old, name, "you");
	return renameLinks(old, name, true);
}

/**
 * When albums with the same artist id carry different names, use one: the
 * name a rule of yours says, else the one on the most albums. Names you
 * typed on an album, and merges you undid, are left alone.
 */
export function autoMergeArtist(ref: string): void {
	const db = getDb();
	const names = db
		.prepare(
			`SELECT artist AS name, COUNT(*) AS n, MIN(created_at) AS first FROM link
			 WHERE artist_ref = ? AND kind = 'music' AND artist IS NOT NULL AND artist_edited = 0
			 GROUP BY artist COLLATE NOCASE ORDER BY n DESC, first ASC`,
		)
		.all(ref)
		.map((r) => String(r.name));
	if (names.length < 2) return;
	const ruled = db
		.prepare(
			`SELECT canonical FROM artist_rule WHERE active = 1 AND source = 'you'
			 AND (${names.map(() => "name = ? OR canonical = ? COLLATE NOCASE").join(" OR ")})`,
		)
		.get(...names.flatMap((n) => [n, n])) as { canonical: string } | undefined;
	const keep = ruled?.canonical ?? names[0];
	for (const name of names) {
		if (name.toLowerCase() === keep.toLowerCase()) continue;
		const has = db
			.prepare("SELECT 1 FROM artist_rule WHERE name = ?")
			.get(name);
		if (has) continue;
		saveRule(name, keep, "musicbrainz");
		renameLinks(name, keep, false);
	}
}

/** Merges in force, newest first. */
export function listArtistRules(): ArtistRule[] {
	return getDb()
		.prepare(
			"SELECT name, canonical, source, created_at FROM artist_rule WHERE active = 1 ORDER BY created_at DESC",
		)
		.all()
		.map((r) => ({
			name: String(r.name),
			canonical: String(r.canonical),
			source: r.source === "musicbrainz" ? "musicbrainz" : "you",
			createdAt: String(r.created_at),
		}));
}

/**
 * Undo a merge: albums whose page said that name get it back (unless the
 * name was typed in by hand), and MusicBrainz won't merge it again.
 */
export function undoArtistRule(name: string): boolean {
	const db = getDb();
	const rule = db
		.prepare("SELECT canonical FROM artist_rule WHERE name = ? AND active = 1")
		.get(clean(name)) as { canonical: string } | undefined;
	if (!rule) return false;
	db.prepare("UPDATE artist_rule SET active = 0 WHERE name = ?").run(
		clean(name),
	);
	const ids = (
		db
			.prepare(
				`SELECT id FROM link WHERE artist_from_page = ? COLLATE NOCASE
				 AND artist = ? COLLATE NOCASE AND artist_edited = 0`,
			)
			.all(clean(name), rule.canonical) as { id: string }[]
	).map((r) => r.id);
	const set = db.prepare(
		"UPDATE link SET artist = artist_from_page, updated_at = ? WHERE id = ?",
	);
	const now = new Date().toISOString();
	for (const id of ids) {
		set.run(now, id);
		changed(id);
	}
	return true;
}
