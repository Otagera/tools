/**
 * Turning a URL into something searchable: normalise it, fetch the page
 * safely, and pull out title, description, icon and readable text.
 * Regex-based on purpose (no HTML parser dependency): good enough for
 * metadata and search text, which is all this is for.
 *
 * The server fetches whatever URL is saved, so it must never be steered at
 * lumina-1's own network (Coolify, other containers, the cloud metadata
 * service): every hop's address is checked, redirects included.
 */

import { lookup } from "node:dns/promises";
import { isIP } from "node:net";

const TRACKING =
	/^(utm_\w+|fbclid|gclid|dclid|gbraid|wbraid|mc_cid|mc_eid|igshid|si|ref_src|_hsenc|_hsmi|mkt_tok|yclid|msclkid)$/i;

/** Canonical form for de-duplication: tracking params and empty fragments go, host is lowercased. */
export function normalizeUrl(input: string): string | null {
	let u: URL;
	try {
		u = new URL(input.trim());
	} catch {
		return null;
	}
	if (u.protocol !== "http:" && u.protocol !== "https:") return null;
	u.hostname = u.hostname.toLowerCase();
	for (const key of [...u.searchParams.keys()])
		if (TRACKING.test(key)) u.searchParams.delete(key);
	let out = u.toString();
	// An empty fragment ("…#"), then an empty query left after removing
	// every param ("…?"): both are the same page.
	if (out.endsWith("#")) out = out.slice(0, -1);
	if (out.endsWith("?")) out = out.slice(0, -1);
	return out;
}

export function siteOf(url: string): string {
	try {
		return new URL(url).hostname.replace(/^www\./, "");
	} catch {
		return "";
	}
}

/** The first http(s) URL in a piece of text. */
export function firstUrl(text: string | null | undefined): string | null {
	const m = (text ?? "").match(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/);
	return m ? m[0] : null;
}

// ------------------------------------------------------------- SSRF guard

export function isPrivateAddress(ip: string): boolean {
	if (isIP(ip) === 4) {
		const [a, b] = ip.split(".").map(Number);
		return (
			a === 0 ||
			a === 10 ||
			a === 127 ||
			(a === 100 && b >= 64 && b <= 127) || // carrier-grade NAT
			(a === 169 && b === 254) || // link-local, cloud metadata
			(a === 172 && b >= 16 && b <= 31) ||
			(a === 192 && b === 168) ||
			a >= 224 // multicast, reserved
		);
	}
	const v6 = ip.toLowerCase();
	if (v6.startsWith("::ffff:")) return isPrivateAddress(v6.slice(7));
	return (
		v6 === "::" ||
		v6 === "::1" ||
		v6.startsWith("fc") ||
		v6.startsWith("fd") ||
		v6.startsWith("fe8") ||
		v6.startsWith("fe9") ||
		v6.startsWith("fea") ||
		v6.startsWith("feb")
	);
}

async function assertPublic(url: URL): Promise<void> {
	if (process.env.TOOLS_ALLOW_PRIVATE_FETCH === "1") return; // tests only
	const host = url.hostname.replace(/^\[|\]$/g, "");
	const addrs = isIP(host)
		? [{ address: host }]
		: await lookup(host, { all: true, verbatim: true });
	if (!addrs.length || addrs.some((a) => isPrivateAddress(a.address)))
		throw new Error("That address isn't on the public internet.");
}

// ------------------------------------------------------------------ fetch

const MAX_BYTES = 3 * 1024 * 1024;
const UA =
	"Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

export interface FetchedPage {
	finalUrl: string;
	contentType: string;
	html: string | null;
}

/**
 * GET with manual redirects, each hop's address checked, and a timeout.
 * Returns the final response unread, and where it ended up.
 */
async function guardedFetch(
	url: string,
	accept: string,
): Promise<{ res: Response; finalUrl: string }> {
	let current = new URL(url);
	for (let hop = 0; hop < 6; hop++) {
		await assertPublic(current);
		const res = await fetch(current, {
			redirect: "manual",
			headers: {
				"User-Agent": UA,
				Accept: accept,
				"Accept-Language": "en;q=0.9",
			},
			signal: AbortSignal.timeout(12_000),
		});
		if (res.status >= 300 && res.status < 400 && res.headers.get("location")) {
			current = new URL(res.headers.get("location") as string, current);
			if (current.protocol !== "http:" && current.protocol !== "https:")
				throw new Error("Redirected somewhere that isn't a web page.");
			await res.body?.cancel();
			continue;
		}
		if (!res.ok) {
			await res.body?.cancel();
			throw new Error(`The site answered ${res.status}.`);
		}
		return { res, finalUrl: current.toString() };
	}
	throw new Error("Too many redirects.");
}

/** Read a body up to `max` bytes; `cut` says whether to stop there or give up. */
async function readCapped(
	res: Response,
	max: number,
	overflow: "cut" | "refuse",
): Promise<Buffer | null> {
	const reader = res.body?.getReader();
	const chunks: Uint8Array[] = [];
	let total = 0;
	while (reader) {
		const { done, value } = await reader.read();
		if (done) break;
		chunks.push(value);
		total += value.byteLength;
		if (total >= max) {
			await reader.cancel();
			if (overflow === "refuse") return null;
			break;
		}
	}
	return Buffer.concat(chunks);
}

/** GET a page: redirects checked, a timeout, and a size cap. */
export async function fetchPage(url: string): Promise<FetchedPage> {
	const { res, finalUrl } = await guardedFetch(
		url,
		"text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
	);
	const contentType = res.headers.get("content-type") ?? "";
	if (!/html|xml/i.test(contentType)) {
		await res.body?.cancel();
		return { finalUrl, contentType, html: null };
	}
	// Pages bigger than MAX_BYTES are cut, not refused.
	const bytes = (await readCapped(res, MAX_BYTES, "cut")) as Buffer;
	const charset = /charset=([\w-]+)/i.exec(contentType)?.[1] ?? "utf-8";
	let decoder: TextDecoder;
	try {
		decoder = new TextDecoder(charset);
	} catch {
		decoder = new TextDecoder("utf-8");
	}
	return { finalUrl, contentType, html: decoder.decode(bytes) };
}

/** Picture types kept, by what their bytes start with (never by what the site says). */
const IMAGE_SIGNATURES: {
	ext: string;
	mime: string;
	test: (b: Buffer) => boolean;
}[] = [
	{
		ext: "jpg",
		mime: "image/jpeg",
		test: (b) => b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff,
	},
	{
		ext: "png",
		mime: "image/png",
		test: (b) =>
			b
				.subarray(0, 8)
				.equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])),
	},
	{
		ext: "gif",
		mime: "image/gif",
		test: (b) => b.subarray(0, 4).toString("latin1") === "GIF8",
	},
	{
		ext: "webp",
		mime: "image/webp",
		test: (b) =>
			b.subarray(0, 4).toString("latin1") === "RIFF" &&
			b.subarray(8, 12).toString("latin1") === "WEBP",
	},
	{
		ext: "avif",
		mime: "image/avif",
		test: (b) => b.subarray(4, 12).toString("latin1").startsWith("ftypavi"),
	},
];

export function imageType(bytes: Buffer): { ext: string; mime: string } | null {
	const hit = IMAGE_SIGNATURES.find((s) => bytes.length > 12 && s.test(bytes));
	return hit ? { ext: hit.ext, mime: hit.mime } : null;
}

export const imageMime = (ext: string): string =>
	IMAGE_SIGNATURES.find((s) => s.ext === ext)?.mime ??
	"application/octet-stream";

/**
 * A page's preview picture. Only real raster images are kept (no SVG, which
 * could carry script), and only up to `max` bytes.
 */
export async function fetchImage(
	url: string,
	max: number,
): Promise<{ bytes: Buffer; ext: string } | null> {
	const { res } = await guardedFetch(
		url,
		"image/avif,image/webp,image/*;q=0.8",
	);
	const bytes = await readCapped(res, max, "refuse");
	if (!bytes) return null;
	const type = imageType(bytes);
	return type ? { bytes, ext: type.ext } : null;
}

// ------------------------------------------------------------------- kind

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

/**
 * What a link is, from its address first (the big sites are unambiguous),
 * then the page's og:type, then the response type. Anything else is a site.
 */
export function kindOf(
	url: string,
	ogType?: string | null,
	contentType?: string | null,
): Kind {
	let u: URL;
	try {
		u = new URL(url);
	} catch {
		return "site";
	}
	const host = u.hostname.replace(/^(www|m)\./, "");
	const path = u.pathname;
	if (/pdf/i.test(contentType ?? "") || /\.pdf$/i.test(path)) return "pdf";
	if (host === "music.youtube.com") return "music";
	if (
		(host === "youtube.com" && /^\/(watch|shorts|live|embed)/.test(path)) ||
		host === "youtu.be" ||
		(host === "vimeo.com" && /^\/\d/.test(path)) ||
		host === "tiktok.com" ||
		host === "twitch.tv"
	)
		return "video";
	if (
		(host === "open.spotify.com" &&
			/^\/(intl-\w+\/)?(album|track|playlist|artist|episode|show)/.test(
				path,
			)) ||
		host === "music.apple.com" ||
		host === "podcasts.apple.com" ||
		host.endsWith("bandcamp.com") ||
		host === "soundcloud.com" ||
		host === "audiomack.com" ||
		host === "deezer.com" ||
		host === "tidal.com"
	)
		return "music";
	if (
		(host === "imdb.com" && path.startsWith("/title/")) ||
		(host === "letterboxd.com" && path.startsWith("/film/")) ||
		(host === "themoviedb.org" && /^\/(movie|tv)\//.test(path)) ||
		host === "tv.apple.com" ||
		(host === "netflix.com" && path.includes("/title/"))
	)
		return "film";
	if (
		(host === "goodreads.com" && path.startsWith("/book/")) ||
		(host === "openlibrary.org" && /^\/(works|books)\//.test(path)) ||
		host === "books.apple.com" ||
		host === "books.google.com" ||
		(host === "amazon.com" && /\/dp\//.test(path) && /book/i.test(ogType ?? ""))
	)
		return "book";
	if (
		(host === "github.com" ||
			host === "gitlab.com" ||
			host === "codeberg.org") &&
		path.split("/").filter(Boolean).length >= 2
	)
		return "code";
	if (
		host === "npmjs.com" ||
		host === "jsr.io" ||
		host === "crates.io" ||
		host === "pypi.org"
	)
		return "code";
	const og = (ogType ?? "").toLowerCase();
	if (
		og.startsWith("video.movie") ||
		og.startsWith("video.tv_show") ||
		og === "video.episode"
	)
		return "film";
	if (og.startsWith("video")) return "video";
	if (og.startsWith("music")) return "music";
	if (og === "book" || og.startsWith("books")) return "book";
	if (og === "article") return "article";
	return "site";
}

// ------------------------------------------------------------------ parse

const ENTITIES: Record<string, string> = {
	amp: "&",
	lt: "<",
	gt: ">",
	quot: '"',
	apos: "'",
	nbsp: " ",
	mdash: "—",
	ndash: "–",
	hellip: "…",
	rsquo: "’",
	lsquo: "‘",
	rdquo: "”",
	ldquo: "“",
	copy: "©",
	reg: "®",
	trade: "™",
};

/**
 * An album's artist from what its page says, for the music sites that say it
 * in a fixed way. Null when it can't tell; it can be typed in.
 */
export function artistOf(
	url: string,
	title: string | null | undefined,
	description: string | null | undefined,
): string | null {
	let host = "";
	try {
		host = new URL(url).hostname.replace(/^(www|m)\./, "");
	} catch {
		return null;
	}
	const d = description ?? "";
	const t = title ?? "";
	let m: RegExpMatchArray | null = null;
	// YT Music: "Album • Pink Floyd" (or EP, Single, with a year after).
	if (host === "music.youtube.com")
		m = d.match(/^(?:Album|EP|Single|Playlist)\s*•\s*([^•]+)/i);
	// Spotify: "Artist · album · 2023 · 10 songs", sometimes after
	// "Listen to X on Spotify.".
	else if (host === "open.spotify.com")
		m = d
			.replace(/^Listen to .*? on Spotify[.·]\s*/i, "")
			.match(/^([^·]+?)\s*·\s*(?:album|single|ep|compilation)\b/i);
	// Apple Music: "Album by Artist on Apple Music".
	else if (host === "music.apple.com")
		m = t.match(/\bby (.+?)(?: on Apple Music|\s+-\s+Apple Music|$)/);
	// Bandcamp: "Album | Artist".
	else if (host.endsWith("bandcamp.com")) m = t.match(/\|\s*(.+)$/);
	const artist = m?.[1]?.replace(/\s+/g, " ").trim();
	return artist ? artist.slice(0, 200) : null;
}

export function decodeEntities(s: string): string {
	return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (m, e: string) => {
		if (e[0] === "#") {
			const code =
				e[1] === "x" || e[1] === "X"
					? Number.parseInt(e.slice(2), 16)
					: Number.parseInt(e.slice(1), 10);
			try {
				return String.fromCodePoint(code);
			} catch {
				return m;
			}
		}
		return ENTITIES[e.toLowerCase()] ?? m;
	});
}

const clean = (s: string | undefined | null) =>
	s ? decodeEntities(s).replace(/\s+/g, " ").trim() || null : null;

function attr(tag: string, name: string): string | undefined {
	const m = new RegExp(
		`\\b${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)'|([^\\s>]+))`,
		"i",
	).exec(tag);
	return m ? (m[1] ?? m[2] ?? m[3]) : undefined;
}

function meta(html: string, keys: string[]): string | null {
	for (const tag of html.match(/<meta\b[^>]*>/gi) ?? []) {
		const key = (
			attr(tag, "property") ??
			attr(tag, "name") ??
			""
		).toLowerCase();
		if (keys.includes(key)) {
			const v = clean(attr(tag, "content"));
			if (v) return v;
		}
	}
	return null;
}

export interface PageInfo {
	title: string | null;
	description: string | null;
	icon: string | null;
	/** The page's preview picture (og:image), absolute. */
	image: string | null;
	ogType: string | null;
	content: string | null;
}

const CONTENT_CAP = 60_000;

/** The text a person would read: main/article if present, minus scripts, styles and page chrome. */
export function readableText(html: string): string | null {
	let body =
		/<article\b[^>]*>([\s\S]*?)<\/article>/i.exec(html)?.[1] ??
		/<main\b[^>]*>([\s\S]*?)<\/main>/i.exec(html)?.[1] ??
		/<body\b[^>]*>([\s\S]*)<\/body>/i.exec(html)?.[1] ??
		html;
	body = body
		.replace(/<!--[\s\S]*?-->/g, " ")
		.replace(
			/<(script|style|noscript|svg|template|iframe|nav|header|footer|aside|form|button|select)\b[\s\S]*?<\/\1>/gi,
			" ",
		)
		.replace(
			/<(br|p|div|li|h[1-6]|tr|section|article|blockquote|pre)\b[^>]*>/gi,
			"\n",
		)
		.replace(/<[^>]+>/g, " ");
	const text = decodeEntities(body)
		.replace(/[ \t\f\v\r]+/g, " ")
		.replace(/\s*\n\s*/g, "\n")
		.replace(/\n{2,}/g, "\n")
		.trim();
	return text ? text.slice(0, CONTENT_CAP) : null;
}

export function parsePage(html: string, pageUrl: string): PageInfo {
	const head =
		/<head\b[\s\S]*?<\/head>/i.exec(html)?.[0] ?? html.slice(0, 200_000);
	const title =
		meta(head, ["og:title", "twitter:title"]) ??
		clean(/<title\b[^>]*>([\s\S]*?)<\/title>/i.exec(head)?.[1]);
	const description = meta(head, [
		"og:description",
		"description",
		"twitter:description",
	]);
	let icon: string | null = null;
	for (const tag of head.match(/<link\b[^>]*>/gi) ?? []) {
		const rel = (attr(tag, "rel") ?? "").toLowerCase();
		const href = attr(tag, "href");
		if (href && /\bicon\b/.test(rel)) {
			try {
				icon = new URL(decodeEntities(href), pageUrl).toString();
				if (!rel.includes("apple")) break; // prefer a plain icon
			} catch {}
		}
	}
	if (!icon)
		try {
			icon = new URL("/favicon.ico", pageUrl).toString();
		} catch {}
	let image: string | null = null;
	const rawImage = meta(head, [
		"og:image:secure_url",
		"og:image",
		"og:image:url",
		"twitter:image",
		"twitter:image:src",
	]);
	if (rawImage)
		try {
			const u = new URL(rawImage, pageUrl);
			if (u.protocol === "http:" || u.protocol === "https:")
				image = u.toString();
		} catch {}
	const ogType = meta(head, ["og:type"]);
	return {
		title,
		description,
		icon,
		image,
		ogType,
		content: readableText(html),
	};
}
