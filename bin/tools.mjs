#!/usr/bin/env -S node --use-system-ca
/**
 * tools: Drop from the Mac terminal. Node builtins only, so it runs from
 * the repo with no install:
 *
 *   ln -s "$PWD/bin/tools.mjs" ~/.local/bin/tools
 *   tools login                 paste a token from Settings → Mac command line
 *
 *   tools push [file...]        send files (chunked, with progress)
 *   tools push -t "text"        send text
 *   echo hi | tools push        send stdin as text
 *   tools push                  (no args, no stdin) send the clipboard
 *   tools pull                  newest item: text → clipboard, file → ~/Downloads
 *   tools pull <id>             a specific item
 *   tools ls [n]                recent items
 *   tools open                  open Drop in the browser
 *
 *   tools save <url> [-n note] [-t tag,tag]   save to Links
 *   tools find <words>          search Links
 *   tools import-bookmarks [--profile name] [file]
 *                               Chrome bookmarks into Links (folders become tags);
 *                               default: the Chrome profile you used last
 *
 * --use-system-ca (in the shebang): trust the macOS keychain's certificates,
 * so it works behind a TLS-inspecting network (e.g. a work proxy) the way
 * curl and browsers do.
 *
 * Config: TOOLS_URL (default https://tools.otagera.xyz) and TOOLS_TOKEN, or
 * the token kept in the macOS keychain by `tools login` (service tools.token).
 */

import { execFileSync, spawnSync } from "node:child_process";
import {
	createWriteStream,
	existsSync,
	openAsBlob,
	readFileSync,
	statSync,
} from "node:fs";
import { homedir } from "node:os";
import { basename, extname, join } from "node:path";
import { createInterface } from "node:readline/promises";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";

const BASE = (process.env.TOOLS_URL ?? "https://tools.otagera.xyz").replace(
	/\/$/,
	"",
);
const KEYCHAIN = "tools.token";

function die(msg) {
	console.error(`tools: ${msg}`);
	process.exit(1);
}

function token() {
	if (process.env.TOOLS_TOKEN) return process.env.TOOLS_TOKEN.trim();
	try {
		return execFileSync(
			"security",
			["find-generic-password", "-s", KEYCHAIN, "-w"],
			{ encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] },
		).trim();
	} catch {
		die("not logged in. Run `tools login` with a token from Settings.");
	}
}

async function api(path, init = {}) {
	// 502/503/504 come from the proxy while the app restarts (a deploy takes
	// a few seconds), so the request never reached it: safe to retry.
	for (let attempt = 0; ; attempt++) {
		// A stream can only be sent once, so a retried upload asks for a new one.
		const body = typeof init.body === "function" ? init.body() : init.body;
		const res = await fetch(`${BASE}${path}`, {
			...init,
			...(body instanceof ReadableStream ? { duplex: "half" } : {}),
			headers: {
				Authorization: `Bearer ${token()}`,
				...(init.json ? { "Content-Type": "application/json" } : {}),
				...init.headers,
			},
			body: init.json ? JSON.stringify(init.json) : body,
		});
		if (res.status === 401) die("the token was refused. Run `tools login`.");
		if (![502, 503, 504].includes(res.status) || attempt >= 4) return res;
		if (attempt === 0) console.error("tools: server restarting, retrying...");
		await new Promise((r) => setTimeout(r, 2000 * (attempt + 1)));
	}
}

async function apiJson(path, init) {
	const res = await api(path, init);
	const data = await res.json().catch(() => ({}));
	if (!res.ok && res.status !== 409)
		die(data.error ?? `${path} failed (${res.status})`);
	return { status: res.status, data };
}

const size = (n) =>
	n < 1024
		? `${Math.round(n)} B`
		: n < 1048576
			? `${(n / 1024).toFixed(0)} KB`
			: n < 1073741824
				? `${(n / 1048576).toFixed(1)} MB`
				: `${(n / 1073741824).toFixed(2)} GB`;

const MIME = {
	".jpg": "image/jpeg",
	".jpeg": "image/jpeg",
	".png": "image/png",
	".gif": "image/gif",
	".webp": "image/webp",
	".heic": "image/heic",
	".pdf": "application/pdf",
	".mp4": "video/mp4",
	".mov": "video/quicktime",
	".mp3": "audio/mpeg",
	".m4a": "audio/mp4",
	".txt": "text/plain",
	".zip": "application/zip",
	".csv": "text/csv",
	".json": "application/json",
};

/** A live progress line on stderr (only in a terminal), at most ~10 redraws a second. */
function progressBar(name, total) {
	const tty = process.stderr.isTTY;
	const started = Date.now();
	let last = 0;
	const label = name.length > 28 ? `${name.slice(0, 25)}...` : name;
	return {
		update(done, force = false) {
			if (!tty) return;
			const now = Date.now();
			if (!force && now - last < 100) return;
			last = now;
			const frac = total ? Math.min(done / total, 1) : 1;
			const width = 24;
			const filled = Math.round(frac * width);
			const secs = Math.max((now - started) / 1000, 0.001);
			const rate = done / secs;
			const eta =
				rate > 0 && done < total ? Math.ceil((total - done) / rate) : 0;
			const line = `${label}  ${"█".repeat(filled)}${"░".repeat(width - filled)} ${String(Math.floor(frac * 100)).padStart(3)}%  ${size(done)} / ${size(total)}  ${size(rate)}/s${eta ? `  ${eta}s left` : ""}`;
			process.stderr.write(`\r${line}\x1b[K`);
		},
		clear() {
			if (tty) process.stderr.write("\r\x1b[K");
		},
	};
}

/** A chunk of the file as a stream that reports each piece as it's sent. */
function countingStream(blob, onBytes) {
	const reader = blob.stream().getReader();
	return new ReadableStream({
		async pull(controller) {
			const { done, value } = await reader.read();
			if (done) return controller.close();
			onBytes(value.byteLength);
			controller.enqueue(value);
		},
		cancel(reason) {
			return reader.cancel(reason);
		},
	});
}

async function pushFile(path) {
	if (!existsSync(path)) die(`no such file: ${path}`);
	const st = statSync(path);
	if (!st.isFile()) die(`not a file: ${path}`);
	const blob = await openAsBlob(path);
	const name = basename(path);
	const { data: up } = await apiJson("/api/uploads", {
		method: "POST",
		json: {
			name,
			mime: MIME[extname(path).toLowerCase()] ?? "application/octet-stream",
			size: st.size,
		},
	});
	const bar = progressBar(name, st.size);
	bar.update(0, true);
	let offset = 0;
	let failures = 0;
	while (offset < st.size) {
		const start = offset;
		let sent = 0;
		try {
			const { status, data } = await apiJson(
				`/api/uploads/${up.id}?offset=${offset}`,
				{
					method: "PUT",
					body: () => {
						sent = 0;
						return countingStream(
							blob.slice(start, start + up.chunkBytes),
							(n) => {
								sent += n;
								bar.update(start + sent);
							},
						);
					},
				},
			);
			if (status === 409 && typeof data.received !== "number") {
				bar.clear();
				die(data.error ?? "upload rejected");
			}
			// The server says how much it has; resume from there.
			offset = data.received;
			failures = 0;
			bar.update(offset, true);
		} catch (e) {
			if (++failures > 4) {
				bar.clear();
				die(`upload failed: ${e.message}`);
			}
			await new Promise((r) => setTimeout(r, 1000 * failures));
		}
	}
	const { data: item } = await apiJson(`/api/uploads/${up.id}/finish`, {
		method: "POST",
	});
	bar.clear();
	console.log(`sent ${item.name} (${size(item.size)})`);
}

async function pushText(text) {
	if (!text.trim()) die("nothing to send");
	await apiJson("/api/items", { method: "POST", json: { text } });
	const one = text.trim().replace(/\s+/g, " ");
	console.log(`sent "${one.length > 60 ? `${one.slice(0, 57)}...` : one}"`);
}

async function readStdin() {
	const chunks = [];
	for await (const c of process.stdin) chunks.push(c);
	return Buffer.concat(chunks).toString("utf8");
}

function freeName(dir, name) {
	let target = join(dir, name);
	const ext = extname(name);
	const stem = name.slice(0, name.length - ext.length);
	for (let i = 1; existsSync(target); i++)
		target = join(dir, `${stem} (${i})${ext}`);
	return target;
}

async function pull(id) {
	let item;
	if (id) item = (await apiJson(`/api/items/${id}`)).data;
	else {
		const { data } = await apiJson("/api/items?limit=1");
		item = data.items[0];
		if (!item) die("nothing dropped yet");
	}
	if (item.kind === "text") {
		spawnSync("pbcopy", { input: item.text });
		console.log(item.text);
		console.error("(copied to the clipboard)");
		return;
	}
	if (!item.local) die(`${item.name} has expired`);
	const res = await api(`/api/items/${item.id}/file`);
	if (!res.ok) die(`download failed (${res.status})`);
	const target = freeName(join(homedir(), "Downloads"), item.name);
	await pipeline(Readable.fromWeb(res.body), createWriteStream(target));
	console.log(target);
}

async function ls(n) {
	const { data } = await apiJson(`/api/items?limit=${n}`);
	for (const i of data.items) {
		const when = new Date(i.createdAt).toLocaleString(undefined, {
			month: "short",
			day: "numeric",
			hour: "2-digit",
			minute: "2-digit",
		});
		const what =
			i.kind === "file"
				? `${i.name} (${size(i.size)})${i.expiredAt ? " [expired]" : ""}`
				: (i.text ?? "").replace(/\s+/g, " ").slice(0, 70);
		console.log(`${i.id}  ${when.padEnd(14)}  ${i.device.padEnd(8)}  ${what}`);
	}
}

async function login() {
	const rl = createInterface({ input: process.stdin, output: process.stderr });
	const t = (
		await rl.question(`Token (from ${BASE}/settings → Mac command line): `)
	).trim();
	rl.close();
	if (!t.startsWith("tl_")) die("that doesn't look like a Tools token");
	const res = await fetch(`${BASE}/api/status`, {
		headers: { Authorization: `Bearer ${t}` },
	});
	if (!res.ok) die(`the server refused it (${res.status})`);
	execFileSync("security", [
		"add-generic-password",
		"-U",
		"-s",
		KEYCHAIN,
		"-a",
		"tools",
		"-w",
		t,
	]);
	console.log("Logged in; the token is in your keychain.");
}

// ------------------------------------------------------------------ links

function flag(args, name) {
	const i = args.indexOf(name);
	if (i < 0) return undefined;
	const v = args[i + 1];
	args.splice(i, 2);
	return v;
}

async function saveLink(args) {
	const note = flag(args, "-n");
	const tags = flag(args, "-t");
	const url = args[0];
	if (!url) die("usage: tools save <url> [-n note] [-t tag,tag]");
	const { data } = await apiJson("/api/links", {
		method: "POST",
		json: { url, note, tags },
	});
	console.log(
		`${data.existed ? "already saved" : "saved"}: ${data.link.title ?? data.link.url}`,
	);
}

async function findLinks(words) {
	const q = words.join(" ");
	const { data } = await apiJson(
		`/api/links?limit=15${q ? `&q=${encodeURIComponent(q)}` : ""}`,
	);
	if (!data.links.length) return console.log("nothing matches");
	const bold = (s) => (process.stdout.isTTY ? `\x1b[1m${s}\x1b[0m` : s);
	const dim = (s) => (process.stdout.isTTY ? `\x1b[2m${s}\x1b[0m` : s);
	for (const l of data.links) {
		console.log(bold(l.title ?? l.url));
		console.log(`  ${l.url}`);
		const extra = [l.tags.map((t) => `#${t}`).join(" "), l.note].filter(
			Boolean,
		);
		if (extra.length) console.log(dim(`  ${extra.join("  ·  ")}`));
		if (l.snippet)
			console.log(dim(`  ${l.snippet.replace(/\s+/g, " ").slice(0, 160)}`));
	}
}

const CHROME_DIR = join(homedir(), "Library/Application Support/Google/Chrome");

/**
 * The bookmark files of the Chrome profile you use: the last-used one per
 * Chrome's "Local State" (or the one named with --profile), plus its
 * AccountBookmarks file (bookmarks synced with a Google account live there
 * in newer Chrome, separately from Bookmarks).
 */
function chromeProfile(wanted) {
	let info = {};
	let last = "Default";
	try {
		const state = JSON.parse(
			readFileSync(join(CHROME_DIR, "Local State"), "utf8"),
		);
		info = state.profile?.info_cache ?? {};
		last = state.profile?.last_used ?? last;
	} catch {}
	let dir = last;
	if (wanted) {
		const match = Object.entries(info).find(
			([d, v]) =>
				d === wanted || v.name?.toLowerCase() === wanted.toLowerCase(),
		);
		if (!match)
			die(
				`no Chrome profile "${wanted}". Profiles: ${Object.entries(info)
					.map(([d, v]) => `${v.name} (${d})`)
					.join(", ")}`,
			);
		dir = match[0];
	}
	const files = ["Bookmarks", "AccountBookmarks"]
		.map((f) => join(CHROME_DIR, dir, f))
		.filter((f) => existsSync(f));
	return { dir, name: info[dir]?.name ?? dir, files };
}

/** Chrome's Bookmarks JSON, flattened: folder path → tags, WebKit time → ISO. */
function readChromeBookmarks(file) {
	const json = JSON.parse(readFileSync(file, "utf8"));
	const out = [];
	const walk = (node, path) => {
		if (node.type === "url") {
			if (!/^https?:/i.test(node.url)) return;
			// date_added: microseconds since 1601-01-01.
			const ms = Number(node.date_added) / 1000 - 11644473600000;
			out.push({
				url: node.url,
				title: node.name || undefined,
				tags: path,
				addedAt: ms > 0 ? new Date(ms).toISOString() : undefined,
			});
		} else
			for (const c of node.children ?? [])
				walk(c, node.root ? path : [...path, node.name]);
	};
	for (const root of Object.values(json.roots ?? {}))
		if (root && typeof root === "object" && root.children)
			walk({ ...root, root: true }, []);
	return out;
}

async function importBookmarks(args) {
	const profileName = flag(args, "--profile");
	let files;
	let from;
	if (args[0]) {
		if (!existsSync(args[0])) die(`no bookmarks file at ${args[0]}`);
		files = [args[0]];
		from = args[0];
	} else {
		const p = chromeProfile(profileName);
		if (!p.files.length)
			die(`Chrome profile "${p.name}" has no bookmarks file`);
		files = p.files;
		from = `Chrome profile "${p.name}" (${p.dir})`;
	}
	const seen = new Set();
	const links = files
		.flatMap((f) => readChromeBookmarks(f))
		.filter((l) => !seen.has(l.url) && seen.add(l.url));
	if (!links.length) die("no web bookmarks found");
	console.log(`reading ${links.length} bookmarks from ${from}`);
	const { data } = await apiJson("/api/links/import", {
		method: "POST",
		json: { links },
	});
	console.log(
		`imported ${data.added} new, ${data.existing} already saved${data.invalid ? `, ${data.invalid} skipped` : ""}. Pages are being fetched in the background.`,
	);
}

const [cmd = "help", ...args] = process.argv.slice(2);

// A network failure should say so, not dump a stack trace.
process.on("uncaughtException", (e) => {
	if (e instanceof TypeError && e.message === "fetch failed") {
		const code = e.cause?.code ?? e.cause?.message ?? "unknown error";
		die(`couldn't reach ${BASE} (${code})`);
	}
	throw e;
});

switch (cmd) {
	case "push": {
		if (args[0] === "-t") await pushText(args.slice(1).join(" "));
		else if (args.length) for (const f of args) await pushFile(f);
		else if (!process.stdin.isTTY) await pushText(await readStdin());
		else await pushText(execFileSync("pbpaste", { encoding: "utf8" }));
		break;
	}
	case "pull":
		await pull(args[0]);
		break;
	case "ls":
		await ls(Number(args[0]) || 10);
		break;
	case "login":
		await login();
		break;
	case "save":
		await saveLink(args);
		break;
	case "find":
		await findLinks(args);
		break;
	case "import-bookmarks":
		await importBookmarks(args);
		break;
	case "open":
		spawnSync("open", [`${BASE}/drop`]);
		break;
	default:
		console.log(
			"usage: tools push [file...] | push -t text | pull [id] | ls [n] | open | login\n       tools save <url> [-n note] [-t tags] | find <words> | import-bookmarks [--profile name] [file]",
		);
		process.exit(cmd === "help" ? 0 : 1);
}
