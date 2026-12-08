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

/** GET with manual redirects (each hop checked), a timeout and a size cap. */
export async function fetchPage(url: string): Promise<FetchedPage> {
	let current = new URL(url);
	for (let hop = 0; hop < 6; hop++) {
		await assertPublic(current);
		const res = await fetch(current, {
			redirect: "manual",
			headers: {
				"User-Agent": UA,
				Accept: "text/html,application/xhtml+xml;q=0.9,*/*;q=0.5",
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
		const contentType = res.headers.get("content-type") ?? "";
		if (!/html|xml/i.test(contentType)) {
			await res.body?.cancel();
			return { finalUrl: current.toString(), contentType, html: null };
		}
		// Read at most MAX_BYTES; pages bigger than that are cut, not refused.
		const reader = res.body?.getReader();
		const chunks: Uint8Array[] = [];
		let total = 0;
		while (reader) {
			const { done, value } = await reader.read();
			if (done) break;
			chunks.push(value);
			total += value.byteLength;
			if (total >= MAX_BYTES) {
				await reader.cancel();
				break;
			}
		}
		const charset = /charset=([\w-]+)/i.exec(contentType)?.[1] ?? "utf-8";
		let decoder: TextDecoder;
		try {
			decoder = new TextDecoder(charset);
		} catch {
			decoder = new TextDecoder("utf-8");
		}
		return {
			finalUrl: current.toString(),
			contentType,
			html: decoder.decode(Buffer.concat(chunks)),
		};
	}
	throw new Error("Too many redirects.");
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
	return { title, description, icon, content: readableText(html) };
}
