import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-links-"));
process.env.TOOLS_DATA_DIR = join(work, "data");
process.env.TOOLS_ALLOW_PRIVATE_FETCH = "1"; // the test site is on localhost

const { closeDb } = await import("../src/server/db/index.ts");
const page = await import("../src/server/links/page.ts");
const links = await import("../src/server/links/store.ts");

/** A real PNG signature, then filler: enough for the type check. */
const PNG = Buffer.concat([
	Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
	Buffer.alloc(64, 1),
]);

const PAGES: Record<
	string,
	{ status?: number; type?: string; body?: string | Buffer; location?: string }
> = {
	"/recipe": {
		body: `<!doctype html><html><head>
			<title>Ignored &amp; overridden</title>
			<meta property="og:title" content="Smoky Party Jollof">
			<meta name="description" content="How to get the party flavour at home.">
			<link rel="apple-touch-icon" href="/apple.png">
			<link rel="icon" href="/fav.png">
			<meta property="og:image" content="/hero.png">
			<meta property="og:type" content="article">
			</head><body>
			<nav>Home Recipes About</nav>
			<article><h1>Smoky Party Jollof</h1><p>The secret is letting the rice <b>burn</b> slightly at the bottom of the pot.</p>
			<script>var tracking = "nope";</script></article>
			<footer>copyright</footer></body></html>`,
	},
	"/moved": { status: 301, location: "/recipe" },
	"/hero.png": { type: "image/png", body: PNG },
	// Says it's a PNG, but it's SVG with script: must not be kept.
	"/fake.png": { type: "image/png", body: '<svg onload="alert(1)"></svg>' },
	"/svgpage": {
		body: '<html><head><title>Sneaky</title><meta property="og:image" content="/fake.png"></head><body>hi</body></html>',
	},
	"/paper.pdf": { type: "application/pdf", body: "%PDF-1.4" },
	"/gone": { status: 404, body: "no" },
};

let base = "";
const server = createServer((req, res) => {
	const p = PAGES[req.url ?? ""] ?? { status: 404 };
	res.writeHead(p.status ?? 200, {
		"Content-Type": p.type ?? "text/html; charset=utf-8",
		...(p.location ? { Location: p.location } : {}),
	});
	res.end(p.body ?? "");
});

before(async () => {
	await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
	base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => {
	server.close();
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

test("normalizeUrl drops tracking params and keeps real ones", () => {
	assert.equal(
		page.normalizeUrl("https://Example.com/a?utm_source=x&id=3&fbclid=y#"),
		"https://example.com/a?id=3",
	);
	assert.equal(
		page.normalizeUrl("https://example.com/?utm_medium=z"),
		"https://example.com/",
	);
	assert.equal(page.normalizeUrl("javascript:alert(1)"), null);
	assert.equal(page.normalizeUrl("not a url"), null);
	assert.equal(page.siteOf("https://www.youtube.com/watch?v=1"), "youtube.com");
	assert.equal(page.firstUrl("look https://a.com/x. nice"), "https://a.com/x");
});

test("private addresses are recognised", () => {
	for (const ip of [
		"127.0.0.1",
		"10.1.2.3",
		"172.20.0.5",
		"192.168.1.1",
		"169.254.169.254",
		"::1",
		"fd00::1",
		"::ffff:10.0.0.1",
		"100.64.0.1",
	])
		assert.equal(page.isPrivateAddress(ip), true, ip);
	for (const ip of ["8.8.8.8", "62.238.22.14", "172.32.0.1", "2a01:4f8::1"])
		assert.equal(page.isPrivateAddress(ip), false, ip);
});

test("fetching refuses private addresses unless allowed", async () => {
	process.env.TOOLS_ALLOW_PRIVATE_FETCH = "0";
	await assert.rejects(page.fetchPage(`${base}/recipe`), /public internet/);
	await assert.rejects(
		page.fetchPage("http://169.254.169.254/latest"),
		/public internet/,
	);
	process.env.TOOLS_ALLOW_PRIVATE_FETCH = "1";
});

test("parsePage: og title, description, plain icon, article text without script or chrome", () => {
	const info = page.parsePage(
		PAGES["/recipe"].body as string,
		`${base}/recipe`,
	);
	assert.equal(info.title, "Smoky Party Jollof");
	assert.equal(info.description, "How to get the party flavour at home.");
	assert.equal(info.icon, `${base}/fav.png`);
	assert.equal(info.image, `${base}/hero.png`);
	assert.equal(info.ogType, "article");
	assert.match(info.content ?? "", /burn slightly at the bottom/);
	assert.doesNotMatch(info.content ?? "", /tracking|copyright|About/);
	assert.equal(
		page.decodeEntities("a &amp; b &#39;c&#x27; &hellip;"),
		"a & b 'c' …",
	);
});

test("save, background fetch, search by page text with a snippet, stemming", async () => {
	const { link, existed } = links.saveLink({
		url: `${base}/moved`,
		device: "Android",
	});
	assert.equal(existed, false);
	assert.equal(link.fetchStatus, "pending");
	await links.fetchesIdle();
	const done = links.getLink(link.id);
	assert.equal(done?.fetchStatus, "ok");
	assert.equal(done?.title, "Smoky Party Jollof");
	assert.equal(done?.kind, "article");
	assert.match(
		done?.image ?? "",
		new RegExp(`^/api/links/${link.id}/image\\?v=`),
	);
	assert.ok(links.linkImagePath(link.id), "the picture is kept on disk");
	assert.equal(links.searchLinks({ kind: "article" }).links.length, 1);
	assert.equal(links.searchLinks({ kind: "video" }).links.length, 0);
	assert.deepEqual(links.kindCounts(), [{ kind: "article", count: 1 }]);

	const hit = links.searchLinks({ q: "burns pot" }).links;
	assert.equal(hit.length, 1);
	assert.match(hit[0].snippet ?? "", /\[burn\]/);
	assert.equal(
		links.searchLinks({ q: "party jol" }).links.length,
		1,
		"prefix match",
	);
	assert.equal(links.searchLinks({ q: "pizza" }).links.length, 0);
	// Punctuation in queries can't break FTS syntax.
	assert.doesNotThrow(() => links.searchLinks({ q: 'jollof" OR (' }));
});

test("saving again merges note and tags instead of duplicating", () => {
	const a = links.saveLink({
		url: `${base}/moved?utm_source=x`,
		note: "Tolu sent this",
		tags: "Food, recipes",
		device: "Mac",
	});
	assert.equal(a.existed, true);
	const b = links.saveLink({
		url: `${base}/moved`,
		tags: ["food", "Weekend"],
		device: "Mac",
	});
	assert.equal(b.existed, true);
	assert.deepEqual(b.link.tags, ["food", "recipes", "weekend"]);
	assert.equal(b.link.note, "Tolu sent this");
	assert.equal(
		links.searchLinks({ q: "tolu" }).links.length,
		1,
		"notes are searchable",
	);
	assert.equal(links.searchLinks({ tag: "recipes" }).links.length, 1);
	assert.equal(links.searchLinks({ tag: "nope" }).links.length, 0);
	assert.deepEqual(links.tagCounts()[0], { tag: "food", count: 1 });
});

test("non-HTML and failing pages", async () => {
	const pdf = links.saveLink({ url: `${base}/paper.pdf`, device: "Mac" }).link;
	const gone = links.saveLink({ url: `${base}/gone`, device: "Mac" }).link;
	await links.fetchesIdle();
	assert.equal(links.getLink(pdf.id)?.fetchStatus, "ok");
	assert.equal(links.getLink(pdf.id)?.title, "paper.pdf");
	assert.equal(links.getLink(pdf.id)?.kind, "pdf");
	const g = links.getLink(gone.id);
	assert.equal(g?.fetchStatus, "failed");
	assert.equal(
		g?.kind,
		"site",
		"a failed page still gets a kind from its address",
	);
	assert.match(g?.fetchError ?? "", /404/);
	assert.ok(links.searchLinks({ site: "127.0.0.1" }).links.length >= 3);
	assert.throws(
		() => links.saveLink({ url: "ftp://x", device: "Mac" }),
		/web address/,
	);
});

test("only real raster pictures are kept", async () => {
	const l = links.saveLink({ url: `${base}/svgpage`, device: "Mac" }).link;
	await links.fetchesIdle();
	const got = links.getLink(l.id);
	assert.equal(got?.fetchStatus, "ok");
	assert.equal(got?.image, null);
	assert.equal(got?.kind, "site");
	assert.equal(page.imageType(PNG)?.ext, "png");
	assert.equal(page.imageType(Buffer.from("<svg></svg>   padding")), null);
});

test("kind comes from the address, then og:type", () => {
	const k = page.kindOf;
	assert.equal(k("https://www.youtube.com/watch?v=abc"), "video");
	assert.equal(k("https://youtu.be/abc"), "video");
	assert.equal(k("https://music.youtube.com/watch?v=abc"), "music");
	assert.equal(k("https://open.spotify.com/album/123"), "music");
	assert.equal(k("https://music.apple.com/ng/album/x/1"), "music");
	assert.equal(k("https://letterboxd.com/film/past-lives/"), "film");
	assert.equal(k("https://www.imdb.com/title/tt13238346/"), "film");
	assert.equal(k("https://www.goodreads.com/book/show/37781"), "book");
	assert.equal(k("https://github.com/asg017/sqlite-vec"), "code");
	assert.equal(k("https://github.com/"), "site");
	assert.equal(k("https://example.com/paper.pdf"), "pdf");
	assert.equal(k("https://example.com/x", null, "application/pdf"), "pdf");
	assert.equal(k("https://example.com/x", "video.movie"), "film");
	assert.equal(k("https://example.com/x", "video.other"), "video");
	assert.equal(k("https://example.com/x", "music.album"), "music");
	assert.equal(k("https://example.com/x", "article"), "article");
	assert.equal(k("https://example.com/x", "website"), "site");
	assert.equal(k("not a url"), "site");
});

test("edit and delete keep the search index in step", () => {
	const l = links.searchLinks({ q: "jollof" }).links[0];
	const picture = links.linkImagePath(l.id);
	links.updateLink(l.id, { note: "make this for the birthday", tags: "party" });
	assert.equal(links.searchLinks({ q: "birthday" }).links.length, 1);
	assert.equal(
		links.searchLinks({ q: "tolu" }).links.length,
		0,
		"old note gone from the index",
	);
	links.deleteLink(l.id);
	assert.equal(links.searchLinks({ q: "jollof" }).links.length, 0);
	assert.ok(picture && !existsSync(picture), "its picture goes too");
	assert.equal(links.getLink(l.id), null);
});

test("import keeps original dates, orders newest first, and skips junk", async () => {
	const r = links.importLinks(
		[
			{
				url: "https://old.example/a",
				title: "Old",
				tags: ["Dev", "Rust"],
				addedAt: "2023-01-05T00:00:00Z",
			},
			{
				url: "https://newer.example/b",
				title: "Newer",
				addedAt: "2025-06-01T00:00:00Z",
			},
			{ url: "chrome://settings" },
			{ url: "https://old.example/a" },
		],
		"Mac",
	);
	assert.deepEqual(r, { added: 2, existing: 1, invalid: 1 });
	const list = links.searchLinks({ site: "example" }).links;
	assert.ok(list.length >= 2);
	const titles = links.searchLinks({}).links.map((l) => l.title);
	assert.ok(titles.indexOf("Newer") < titles.indexOf("Old"));
	assert.equal(
		links.getLinkByUrl("https://old.example/a")?.createdAt,
		"2023-01-05T00:00:00.000Z",
	);
	assert.deepEqual(links.getLinkByUrl("https://old.example/a")?.tags, [
		"dev",
		"rust",
	]);
	// These hosts don't resolve: they fail in the background, which is fine.
	await links.fetchesIdle();
});

test("tags normalise", () => {
	assert.deepEqual(links.normalizeTags(" Machine Learning, #ai ,AI, c++ "), [
		"machine-learning",
		"ai",
		"c",
	]);
	assert.equal(links.ftsQuery("  "), null);
	assert.equal(links.ftsQuery("Jollof, rice!"), '"jollof"* "rice"*');
});
