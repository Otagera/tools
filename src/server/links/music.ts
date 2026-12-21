/**
 * Album data from MusicBrainz, then Deezer: release year, track count,
 * label, and a stable artist id. Looked up in the background after an
 * album's page is fetched, one MusicBrainz request a second as they ask.
 *
 * Only confident matches are taken: the same title once tidied, by the same
 * artist. Title and artist on the link are never changed by a lookup.
 */

import { config } from "../config.ts";
import { getDb } from "../db/index.ts";
import { createLogger } from "../log.ts";
import { autoMergeArtist } from "./artists.ts";
import { changed, getLink, saveLinkImage } from "./store.ts";

const log = createLogger("music");

export interface AlbumMatch {
	source: "musicbrainz" | "deezer";
	year: number | null;
	tracks: number | null;
	label: string | null;
	mbReleaseGroup: string | null;
	deezerAlbum: string | null;
	/** mb:<id> or dz:<id>: the same artist under any name. */
	artistRef: string;
	coverUrl: string | null;
}

/** Fetches a URL and returns its JSON; throws on failure. */
export type Http = (url: string) => Promise<unknown>;

// ------------------------------------------------------------- matching

const EDITION =
	/\b(deluxe|edition|remaster(ed)?|expanded|bonus|anniversary|version|explicit|clean)\b/i;

/** A title or name for comparing: lowercase, no accents, no edition notes. */
export function norm(s: string): string {
	return s
		.normalize("NFKD")
		.replace(/\p{M}/gu, "")
		.toLowerCase()
		.replace(/[([][^)\]]*[)\]]/g, (m) => (EDITION.test(m) ? " " : m))
		.replace(/\s+-\s+(ep|single|album)$/i, "")
		.replace(/&/g, " and ")
		.replace(/[^\p{L}\p{N}]+/gu, " ")
		.trim();
}

const bare = (s: string) => norm(s.replace(/[([][^)\]]*[)\]]/g, " "));

export function sameTitle(a: string, b: string): boolean {
	return norm(a) === norm(b) || (bare(a) !== "" && bare(a) === bare(b));
}

/** Same name, or (loosely, for Deezer) one name's words all in the other's. */
export function sameArtist(a: string, b: string, loose = false): boolean {
	const x = norm(a);
	const y = norm(b);
	if (x === y) return true;
	if (!loose || !x || !y) return false;
	const [short, long] = x.length < y.length ? [x, y] : [y, x];
	const words = new Set(long.split(" "));
	return short.split(" ").every((w) => words.has(w));
}

/** A phrase for a MusicBrainz (Lucene) query. */
const phrase = (s: string) => `"${s.replace(/[\\"]/g, "\\$&")}"`;
/** Searches use the title without edition notes, so a deluxe finds its album. */
const searchTitle = (s: string) =>
	s.replace(/[([][^)\]]*[)\]]/g, (m) => (EDITION.test(m) ? " " : m)).trim();

interface ReleaseGroup {
	id: string;
	title: string;
	score?: number;
	count?: number;
	"primary-type"?: string;
	"secondary-types"?: string[];
	"first-release-date"?: string;
	"artist-credit"?: { name: string; artist: { id: string; name: string } }[];
	releases?: { id: string; status?: string }[];
}

const TYPE_RANK: Record<string, number> = { Album: 3, EP: 2, Single: 1 };

/** The original studio album first: then most releases, then earliest. */
function best(groups: ReleaseGroup[]): ReleaseGroup | undefined {
	const rank = (g: ReleaseGroup) =>
		(TYPE_RANK[g["primary-type"] ?? ""] ?? 0) +
		(g["secondary-types"]?.length ? 0 : 2);
	return [...groups].sort(
		(a, b) =>
			rank(b) - rank(a) ||
			(b.count ?? b.releases?.length ?? 0) -
				(a.count ?? a.releases?.length ?? 0) ||
			(a["first-release-date"] || "9999").localeCompare(
				b["first-release-date"] || "9999",
			),
	)[0];
}

const MB = "https://musicbrainz.org/ws/2";
const yearOf = (d: string | null | undefined) => {
	const y = Number(d?.slice(0, 4));
	return Number.isInteger(y) && y > 1800 ? y : null;
};

async function fromMusicBrainz(
	title: string,
	artist: string,
	http: Http,
): Promise<AlbumMatch | null> {
	const t = phrase(searchTitle(title));
	const rgs = async (query: string) =>
		(
			(await http(
				`${MB}/release-group/?fmt=json&limit=10&query=${encodeURIComponent(query)}`,
			)) as { "release-groups"?: ReleaseGroup[] }
		)["release-groups"] ?? [];

	// By title and the credited name.
	let found = (
		await rgs(`releasegroup:${t} AND artist:${phrase(artist)}`)
	).filter(
		(g) =>
			sameTitle(g.title, title) &&
			(g["artist-credit"] ?? []).some(
				(c) => sameArtist(c.name, artist) || sameArtist(c.artist.name, artist),
			),
	);

	// Else find the artist by any of their names ("Santan Dave" is Dave),
	// then the album by that artist's id.
	if (!found.length) {
		const artists =
			(
				(await http(
					`${MB}/artist/?fmt=json&limit=5&query=${encodeURIComponent(
						`alias:${phrase(artist)} OR artist:${phrase(artist)}`,
					)}`,
				)) as {
					artists?: {
						id: string;
						name: string;
						score?: number;
						aliases?: { name: string }[];
					}[];
				}
			).artists ?? [];
		const who = artists.find(
			(a) =>
				(a.score ?? 0) >= 90 &&
				[a.name, ...(a.aliases ?? []).map((x) => x.name)].some((n) =>
					sameArtist(n, artist),
				),
		);
		if (who)
			found = (await rgs(`arid:${who.id} AND releasegroup:${t}`)).filter((g) =>
				sameTitle(g.title, title),
			);
	}

	const g = best(found);
	if (!g) return null;
	const credit = g["artist-credit"]?.[0]?.artist;
	if (!credit) return null;

	// Track count and label from the earliest official release: the
	// original, not a later reissue or box set.
	let tracks: number | null = null;
	let label: string | null = null;
	try {
		const r = (await http(
			`${MB}/release?release-group=${g.id}&status=official&inc=labels+media&fmt=json&limit=100`,
		)) as {
			releases?: {
				date?: string;
				media?: { "track-count"?: number }[];
				"label-info"?: { label?: { name?: string } | null }[];
			}[];
		};
		const count = (x: { media?: { "track-count"?: number }[] }) =>
			(x.media ?? []).reduce((n, m) => n + (m["track-count"] ?? 0), 0);
		const labelOf = (x: {
			"label-info"?: { label?: { name?: string } | null }[];
		}) => x["label-info"]?.find((l) => l.label?.name)?.label?.name ?? null;
		const dated = (r.releases ?? [])
			.filter((x) => count(x) > 0)
			.sort((x, y) => (x.date || "9999").localeCompare(y.date || "9999"));
		const first = dated[0];
		if (first) {
			tracks = count(first);
			// The label from the first release that names one, of the earliest date's year.
			label =
				labelOf(first) ??
				dated
					.filter(
						(x) =>
							(x.date ?? "").slice(0, 4) === (first.date ?? "").slice(0, 4),
					)
					.map(labelOf)
					.find(Boolean) ??
				null;
		}
	} catch {
		// The year and ids are still worth having.
	}
	return {
		source: "musicbrainz",
		year: yearOf(g["first-release-date"]),
		tracks,
		label,
		mbReleaseGroup: g.id,
		deezerAlbum: null,
		artistRef: `mb:${credit.id}`,
		coverUrl: `https://coverartarchive.org/release-group/${g.id}/front-500`,
	};
}

const DZ = "https://api.deezer.com";

async function fromDeezer(
	title: string,
	artist: string,
	http: Http,
): Promise<AlbumMatch | null> {
	const r = (await http(
		`${DZ}/search/album?limit=10&q=${encodeURIComponent(`${artist} ${searchTitle(title)}`)}`,
	)) as {
		data?: {
			id: number;
			title: string;
			artist: { id: number; name: string };
		}[];
	};
	const hit = (r.data ?? []).find(
		(a) => sameTitle(a.title, title) && sameArtist(a.artist.name, artist, true),
	);
	if (!hit) return null;
	const a = (await http(`${DZ}/album/${hit.id}`)) as {
		release_date?: string;
		nb_tracks?: number;
		label?: string;
		cover_xl?: string;
		error?: unknown;
	};
	if (a.error) return null;
	return {
		source: "deezer",
		year: yearOf(a.release_date),
		tracks: a.nb_tracks || null,
		label: a.label?.trim() || null,
		mbReleaseGroup: null,
		deezerAlbum: String(hit.id),
		artistRef: `dz:${hit.artist.id}`,
		coverUrl: a.cover_xl ?? null,
	};
}

/** MusicBrainz, then Deezer. Null: neither is sure it has this album. */
export async function lookupAlbum(
	title: string,
	artist: string,
	http: Http,
): Promise<AlbumMatch | null> {
	return (
		(await fromMusicBrainz(title, artist, http)) ??
		(await fromDeezer(title, artist, http))
	);
}

// ------------------------------------------------------------- the network

let lastMb = 0;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

/** One MusicBrainz request a second; its search is often busy, so retry. */
const realHttp: Http = async (url) => {
	const isMb = url.startsWith(MB);
	for (let attempt = 0; ; attempt++) {
		if (isMb) {
			const wait = lastMb + 1100 - Date.now();
			if (wait > 0) await sleep(wait);
			lastMb = Date.now();
		}
		const res = await fetch(url, {
			headers: {
				"User-Agent": config.music.userAgent,
				Accept: "application/json",
			},
			signal: AbortSignal.timeout(15_000),
		});
		if (res.ok) return res.json();
		if ((res.status === 503 || res.status === 429) && attempt < 7) {
			await sleep(2000 * (attempt + 1));
			continue;
		}
		throw new Error(`${new URL(url).host} answered ${res.status}`);
	}
};

let http: Http | null =
	config.music.lookups && !process.env.NODE_TEST_CONTEXT ? realHttp : null;

/** Tests: answer lookups from saved replies (null turns lookups off). */
export function setMusicHttp(fn: Http | null): void {
	http = fn;
}

// ---------------------------------------------------------------- the queue

const queue: string[] = [];
let running = false;

/** Look an album up in the background (if lookups are on). */
export function enqueueLookup(id: string): void {
	if (!http) return;
	getDb()
		.prepare(
			"UPDATE link SET meta_status = 'pending' WHERE id = ? AND kind = 'music' AND (meta_status IS NULL OR meta_status != 'cleared')",
		)
		.run(id);
	if (!queue.includes(id)) queue.push(id);
	void pump();
}

async function pump(): Promise<void> {
	if (running) return;
	running = true;
	try {
		while (queue.length) {
			const id = queue.shift() as string;
			await lookupLink(id);
		}
	} finally {
		running = false;
	}
}

export async function lookupsIdle(): Promise<void> {
	while (running || queue.length) await sleep(10);
}

async function lookupLink(id: string): Promise<void> {
	const link = getLink(id);
	if (link?.kind !== "music" || !http) return; // gone, or not an album
	const status = (
		getDb().prepare("SELECT meta_status FROM link WHERE id = ?").get(id) as {
			meta_status: string | null;
		}
	).meta_status;
	if (status === "cleared") return;
	const now = new Date().toISOString();
	if (!link.title || !link.artist) {
		getDb()
			.prepare(
				"UPDATE link SET meta_status = 'none', meta_checked_at = ? WHERE id = ?",
			)
			.run(now, id);
		changed(id);
		return;
	}
	try {
		const m = await lookupAlbum(link.title, link.artist, http);
		if (!m) {
			getDb()
				.prepare(
					"UPDATE link SET meta_status = 'none', meta_checked_at = ? WHERE id = ?",
				)
				.run(now, id);
			log.info("ALBUM_NOT_FOUND", {});
		} else {
			getDb()
				.prepare(
					`UPDATE link SET album_year = ?, track_count = ?, label = ?, mb_release_group = ?,
					 deezer_album = ?, artist_ref = ?, meta_source = ?, meta_status = 'found',
					 meta_checked_at = ? WHERE id = ?`,
				)
				.run(
					m.year,
					m.tracks,
					m.label,
					m.mbReleaseGroup,
					m.deezerAlbum,
					m.artistRef,
					m.source,
					now,
					id,
				);
			// Only from the real network: tests answer from saved replies.
			if (!link.image && m.coverUrl && http === realHttp)
				await saveLinkImage(id, m.coverUrl);
			autoMergeArtist(m.artistRef);
			log.info("ALBUM_FOUND", { source: m.source });
		}
	} catch (error) {
		getDb()
			.prepare(
				"UPDATE link SET meta_status = 'failed', meta_checked_at = ? WHERE id = ?",
			)
			.run(now, id);
		log.info("ALBUM_LOOKUP_FAILED", {
			reason: error instanceof Error ? error.message.slice(0, 80) : "unknown",
		});
	}
	changed(id);
}

/** "Not this album": forget the match and don't look again by itself. */
export function clearAlbumData(id: string): void {
	getDb()
		.prepare(
			`UPDATE link SET album_year = NULL, track_count = NULL, label = NULL, mb_release_group = NULL,
			 deezer_album = NULL, artist_ref = NULL, meta_source = NULL, meta_status = 'cleared',
			 meta_checked_at = ? WHERE id = ?`,
		)
		.run(new Date().toISOString(), id);
	changed(id);
}

/** "Look again": a fresh lookup, even after "not this album". */
export function retryAlbumLookup(id: string): void {
	getDb().prepare("UPDATE link SET meta_status = NULL WHERE id = ?").run(id);
	enqueueLookup(id);
}

/** Lookups that failed (MusicBrainz busy, say) get another go after an hour. */
export function retryFailedLookups(): number {
	const before = new Date(Date.now() - 3600_000).toISOString();
	const ids = (
		getDb()
			.prepare(
				"SELECT id FROM link WHERE kind = 'music' AND meta_status = 'failed' AND (meta_checked_at IS NULL OR meta_checked_at < ?)",
			)
			.all(before) as { id: string }[]
	).map((r) => r.id);
	for (const id of ids) enqueueLookup(id);
	return ids.length;
}

/** After a restart: albums never looked up, or whose lookup didn't finish. */
export function resumeLookups(): number {
	const ids = (
		getDb()
			.prepare(
				"SELECT id FROM link WHERE kind = 'music' AND fetch_status != 'pending' AND (meta_status IS NULL OR meta_status IN ('pending', 'failed')) ORDER BY created_at",
			)
			.all() as { id: string }[]
	).map((r) => r.id);
	for (const id of ids) enqueueLookup(id);
	return ids.length;
}
