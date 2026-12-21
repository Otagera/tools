/** Browser-side link types and helpers. */

export const KINDS = [
	"video",
	"music",
	"film",
	"book",
	"article",
	"code",
	"pdf",
	"site",
] as const;
export type Kind = (typeof KINDS)[number];

/** Sidebar and filter names, plural; `one` is for a single link. */
export const KIND_LABELS: Record<Kind, { many: string; one: string }> = {
	video: { many: "Videos", one: "Video" },
	music: { many: "Music", one: "Music" },
	film: { many: "Films & TV", one: "Film" },
	book: { many: "Books", one: "Book" },
	article: { many: "Articles", one: "Article" },
	code: { many: "Code", one: "Code" },
	pdf: { many: "PDFs", one: "PDF" },
	site: { many: "Sites", one: "Site" },
};

/** Tag colours: fixed by name, so a tag keeps its colour everywhere. */
const TAG_COLORS = [
	"#e88a2e",
	"#d9579b",
	"#3fa76b",
	"#3d8fe0",
	"#8a7cdb",
	"#c9a227",
	"#1a9aa0",
	"#e5534b",
];

export function tagColor(tag: string): string {
	let h = 0;
	for (const ch of tag) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
	return TAG_COLORS[h % TAG_COLORS.length];
}

export interface Link {
	id: string;
	url: string;
	title: string | null;
	description: string | null;
	site: string;
	icon: string | null;
	kind: Kind | null;
	/** The saved preview picture, served by this app. */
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
	/** Times it was listened to (watched, read). */
	listens: { count: number; last: string | null; thoughts: string | null };
	/** An album's artist. */
	artist: string | null;
	/** What MusicBrainz or Deezer knows about an album (null until looked up). */
	album: {
		status: "pending" | "found" | "none" | "failed" | "cleared";
		source: "musicbrainz" | "deezer" | null;
		year: number | null;
		tracks: number | null;
		label: string | null;
		url: string | null;
	} | null;
	snippet?: string | null;
}

/** One time it was listened to, watched or read. */
export interface Listen {
	id: string;
	linkId: string;
	/** YYYY, YYYY-MM or YYYY-MM-DD; null: a while back. */
	on: string | null;
	thoughts: string | null;
	device: string;
	byChat: boolean;
	createdAt: string;
	updatedAt: string;
}

/** "21 Dec 2026", "May 2024", "2019", or "A while back". */
export function roughLabel(on: string | null, short = false): string {
	if (!on) return "A while back";
	if (on.length === 4) return on;
	if (on.length === 7) return monthLabel(on, short);
	const label = dayLabel(on);
	return short && on.startsWith(String(new Date().getFullYear()))
		? label.replace(/ \d{4}$/, "")
		: label;
}

/** What "done" means for a kind, or null where it doesn't apply (a site, code). */
export function doneWord(kind: Kind | null): string | null {
	switch (kind) {
		case "music":
			return "Listened";
		case "video":
		case "film":
			return "Watched";
		case "book":
		case "article":
		case "pdf":
			return "Read";
		default:
			return null;
	}
}

/** Group by the month of a YYYY-MM-DD day, in the order given. */
export function byDayMonth<T>(
	items: T[],
	day: (t: T) => string,
): { month: string; items: T[] }[] {
	const out: { month: string; items: T[] }[] = [];
	for (const t of items) {
		const month = day(t).slice(0, 7);
		const last = out[out.length - 1];
		if (last?.month === month) last.items.push(t);
		else out.push({ month, items: [t] });
	}
	return out;
}

export interface Kept {
	keptAt: string;
	/** YYYY-MM-DD: when it happened. */
	happenedOn: string;
	why: string | null;
	/** A timestamp, a track or a quote. */
	moment: string | null;
}

export interface Collection {
	id: string;
	name: string;
	count: number;
	covers: string[];
	kinds: Kind[];
	createdAt: string;
	updatedAt: string;
}

/** The first http(s) URL in a piece of text. */
export function firstUrl(text: string | null | undefined): string | null {
	const m = (text ?? "").match(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/);
	return m ? m[0] : null;
}

/** Split an FTS snippet ("…the [recipe] for…") into plain and highlighted parts, keyed by offset. */
export function snippetParts(
	s: string,
): { text: string; hit: boolean; key: string }[] {
	let at = 0;
	return s
		.split(/(\[[^\]]*\])/)
		.filter(Boolean)
		.map((p) => {
			const key = String(at);
			at += p.length;
			return p.startsWith("[") && p.endsWith("]")
				? { text: p.slice(1, -1), hit: true, key }
				: { text: p, hit: false, key };
		});
}

export const bookmarklet = (origin: string) =>
	`javascript:(()=>{window.open('${origin}/links/save?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title),'tools-save','width=440,height=560')})()`;

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "12:14" today, "14 Dec" this year, "14 Dec 2025" before. */
export function shortDate(iso: string): string {
	const d = new Date(iso);
	const now = new Date();
	if (d.toDateString() === now.toDateString())
		return d.toTimeString().slice(0, 5);
	const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
	return d.getFullYear() === now.getFullYear()
		? day
		: `${day} ${d.getFullYear()}`;
}

const LONG_MONTHS =
	"January February March April May June July August September October November December".split(
		" ",
	);

/** "2026-12" to "December 2026" (or just "December" in the current year if short). */
export function monthLabel(ym: string, short = false): string {
	const [y, m] = ym.split("-").map(Number);
	const name = LONG_MONTHS[m - 1] ?? ym;
	return short && y === new Date().getFullYear() ? name : `${name} ${y}`;
}

/** "14 Dec 2026" from YYYY-MM-DD, without time-zone shifts. */
export function dayLabel(day: string): string {
	const [y, m, d] = day.split("-").map(Number);
	return `${d} ${MONTHS[m - 1]} ${y}`;
}

/** Today as YYYY-MM-DD on this device. */
export function today(): string {
	const d = new Date();
	return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
}

/** What the moment field means for each kind. */
export function momentHint(kind: Kind | null): string {
	switch (kind) {
		case "video":
		case "film":
			return "A timestamp, like 23:10";
		case "music":
			return "A track";
		case "book":
		case "article":
		case "pdf":
			return "A line worth keeping";
		default:
			return "A part, or a line";
	}
}

/** "1:02:03" or "23:10" to seconds; null if it isn't a timestamp. */
export function timestampSeconds(s: string): number | null {
	const m = s.trim().match(/^(?:(\d{1,2}):)?(\d{1,2}):(\d{2})$/);
	if (!m) return null;
	return Number(m[1] ?? 0) * 3600 + Number(m[2]) * 60 + Number(m[3]);
}

/** A video address that starts at the moment, when the moment is a timestamp. */
export function momentUrl(url: string, moment: string | null): string | null {
	const secs = moment ? timestampSeconds(moment) : null;
	if (secs === null) return null;
	try {
		const u = new URL(url);
		const host = u.hostname.replace(/^(www|m|music)\./, "");
		if (host === "youtube.com" || host === "youtu.be") {
			u.searchParams.set("t", `${secs}s`);
			return u.toString();
		}
		if (host === "vimeo.com") {
			u.hash = `t=${secs}s`;
			return u.toString();
		}
	} catch {}
	return null;
}

/** Group kept links by the month they happened in, newest first. */
export function byMonth<T extends { kept: Kept | null }>(
	links: T[],
): { month: string; links: T[] }[] {
	const out: { month: string; links: T[] }[] = [];
	for (const l of links) {
		const month = l.kept?.happenedOn.slice(0, 7) ?? "";
		const last = out[out.length - 1];
		if (last?.month === month) last.links.push(l);
		else out.push({ month, links: [l] });
	}
	return out;
}

/** Note that a link's page was opened (memories leave out what you went back to). */
export function noteOpened(id: string): void {
	fetch(`/api/links/${id}/opened`, { method: "POST", keepalive: true }).catch(
		() => {},
	);
}

export type MemoryRule =
	| "on_this_day"
	| "last_month"
	| "rediscover"
	| "never_reopened"
	| "your_year";

export interface Memory {
	id: string;
	rule: MemoryRule;
	kicker: string;
	title: string;
	summary: string;
	links: Link[];
	collectionId?: string;
	seen: boolean;
}

export const RULE_FEWER: Record<MemoryRule, string> = {
	on_this_day: "fewer “on this day”",
	last_month: "fewer monthly recaps",
	rediscover: "fewer rediscovered collections",
	never_reopened: "fewer “never reopened”",
	your_year: "fewer year reviews",
};
