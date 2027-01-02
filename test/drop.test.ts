import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-drop-"));
process.env.TOOLS_DATA_DIR = join(work, "data");
process.env.TOOLS_CHUNK_MB = "1";
process.env.TOOLS_QUOTA_MB = "3";

const { closeDb, getDb } = await import("../src/server/db/index.ts");
const store = await import("../src/server/drop/store.ts");
const files = await import("../src/server/drop/files.ts");
const { config } = await import("../src/server/config.ts");

after(() => {
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

const MB = 1024 * 1024;
const bytes = (n: number, fill = 7) => new Uint8Array(n).fill(fill);
const stream = (b: Uint8Array) =>
	new Response(b as Uint8Array<ArrayBuffer>).body;

async function upload(name: string, data: Uint8Array, device = "Android") {
	const { id, chunkBytes } = files.startUpload({
		name,
		mime: "application/octet-stream",
		size: data.length,
		device,
	});
	for (let off = 0; off < data.length; off += chunkBytes)
		await files.writeChunk(
			id,
			off,
			stream(data.subarray(off, off + chunkBytes)),
		);
	return files.finishUpload(id);
}

test("ids sort by time", () => {
	assert.ok(store.newId(1000) < store.newId(2000));
	assert.ok(store.newId(Date.now()).length >= 15);
});

test("text items list newest first, emit events, and delete", () => {
	const seen: string[] = [];
	const off = store.onDropEvent((e) => seen.push(e.type));
	const a = store.addText("first", "Mac");
	const b = store.addText("https://example.com", "Android");
	const { items } = store.listItems();
	assert.deepEqual(
		items.map((i) => i.id),
		[b.id, a.id],
	);
	store.deleteItem(a.id);
	assert.equal(store.getItem(a.id), null);
	assert.deepEqual(seen, ["added", "added", "removed"]);
	off();
	store.deleteItem(b.id);
});

test("listing pages with before", () => {
	const ids = ["one", "two", "three"].map((t) => store.addText(t, "Mac").id);
	const first = store.listItems({ limit: 2 });
	assert.equal(first.items.length, 2);
	assert.equal(first.more, true);
	const rest = store.listItems({ limit: 2, before: first.items[1].id });
	assert.deepEqual(
		rest.items.map((i) => i.id),
		[ids[0]],
	);
	for (const id of ids) store.deleteItem(id);
});

test("chunked upload: wrong offset reports what was received, oversize chunk is refused", async () => {
	const data = bytes(MB + 10);
	const { id } = files.startUpload({
		name: "a.bin",
		mime: "",
		size: data.length,
		device: "Mac",
	});
	await assert.rejects(
		files.writeChunk(id, 5, stream(data.subarray(0, 10))),
		(e: InstanceType<typeof files.DropError>) =>
			e.status === 409 && e.extra.received === 0,
	);
	await assert.rejects(
		files.writeChunk(id, 0, stream(bytes(MB + 1))),
		(e: InstanceType<typeof files.DropError>) => e.status === 413,
	);
	// The refused chunk left nothing behind.
	assert.deepEqual(
		await files.writeChunk(id, 0, stream(data.subarray(0, MB))),
		{
			received: MB,
		},
	);
	assert.throws(() => files.finishUpload(id), /incomplete/);
	await files.writeChunk(id, MB, stream(data.subarray(MB)));
	const item = files.finishUpload(id);
	assert.equal(item.size, MB + 10);
	assert.equal(item.local, true);
	assert.ok(item.expiresAt);
	files.removeItem(item.id);
});

test("too-big uploads are refused up front", () => {
	assert.throws(
		() =>
			files.startUpload({
				name: "huge",
				mime: "",
				size: config.drop.maxFileBytes + 1,
				device: "Mac",
			}),
		/Too big/,
	);
});

test("serving: full file, ranges, and safe disposition", async () => {
	const data = new TextEncoder().encode("hello world");
	const item = await upload("héllo <x>.html", data);
	const full = files.serveFile(item.id, { inline: true, range: null });
	assert.equal(await full.text(), "hello world");
	// HTML never renders inline from our origin.
	assert.match(full.headers.get("content-disposition") ?? "", /^attachment/);
	assert.match(full.headers.get("content-security-policy") ?? "", /sandbox/);
	const part = files.serveFile(item.id, { inline: false, range: "bytes=6-" });
	assert.equal(part.status, 206);
	assert.equal(await part.text(), "world");
	assert.equal(part.headers.get("content-range"), "bytes 6-10/11");
	const tail = files.serveFile(item.id, { inline: false, range: "bytes=-5" });
	assert.equal(await tail.text(), "world");
	files.removeItem(item.id);
});

test("an empty file uploads and downloads like any other", async () => {
	const item = await upload("empty.txt", new Uint8Array());
	assert.equal(item.size, 0);
	const res = files.serveFile(item.id, { inline: false, range: null });
	assert.equal(res.headers.get("content-length"), "0");
	assert.equal(await res.text(), "");
	files.removeItem(item.id);
});

test("expired: unpinned files past their date, never pinned ones", () => {
	const f = (
		id: string,
		o: Partial<import("../src/server/drop/store.ts").StoredFile>,
	) => ({
		id,
		name: id,
		mime: "x",
		size: MB,
		localPath: id,
		pinned: false,
		expiresAt: "2030-01-01T00:00:00Z",
		lastAccessAt: "2026-01-01T00:00:00Z",
		...o,
	});
	const now = Date.parse("2026-06-01T00:00:00Z");
	assert.deepEqual(
		files.expired(
			[
				f("old", { expiresAt: "2026-05-01T00:00:00Z" }),
				f("oldpinned", { expiresAt: "2026-05-01T00:00:00Z", pinned: true }),
				f("fresh", {}),
			],
			now,
		),
		["old"],
	);
});

test("quota: uploads that don't fit are refused, and uploads in progress count", async () => {
	const a = await upload("a.bin", bytes(MB, 2));
	const b = await upload("b.bin", bytes(MB, 3));
	assert.equal(files.usedBytes(), 2 * MB);
	// Reserve the last megabyte with an unfinished upload.
	const { id } = files.startUpload({
		name: "c.bin",
		mime: "",
		size: MB,
		device: "Mac",
	});
	assert.throws(
		() => files.startUpload({ name: "d", mime: "", size: 1, device: "Mac" }),
		(e: InstanceType<typeof files.DropError>) => e.status === 507,
	);
	files.cancelUpload(id);
	// Freed: it fits again.
	const c = files.startUpload({ name: "c", mime: "", size: MB, device: "Mac" });
	files.cancelUpload(c.id);
	for (const i of [a, b]) files.removeItem(i.id);
});

test("maintenance: expired files lose their bytes but keep their row; pinned ones stay", async () => {
	const keep = await upload("keep.bin", bytes(MB, 1));
	store.setPinned(keep.id, true);
	const old = await upload("old.bin", bytes(MB, 4));
	getDb()
		.prepare("UPDATE drop_item SET expires_at = ? WHERE id IN (?, ?)")
		.run("2000-01-01T00:00:00Z", keep.id, old.id);
	// An upload abandoned long ago.
	const stale = files.startUpload({
		name: "s",
		mime: "",
		size: 10,
		device: "Mac",
	});
	getDb()
		.prepare("UPDATE drop_upload SET created_at = ? WHERE id = ?")
		.run("2000-01-01T00:00:00Z", stale.id);

	assert.deepEqual(files.runMaintenance(), { expired: 1, abandoned: 1 });
	const gone = store.getItem(old.id);
	assert.ok(gone?.expiredAt);
	assert.equal(gone?.local, false);
	assert.throws(
		() => files.serveFile(old.id, { inline: false, range: null }),
		/expired/,
	);
	assert.equal(store.getItem(keep.id)?.local, true);
	assert.equal(files.usedBytes(), MB);

	files.removeItem(keep.id);
	files.removeItem(old.id);
	assert.deepEqual(readdirSync(config.filesDir), []);
});

test("share fallback writes a whole blob", async () => {
	const item = await files.saveBlob(
		new File(["hi"], "../../etc/passwd", { type: "text/plain" }),
		"Android",
		"caption",
	);
	assert.equal(item.name, "passwd");
	assert.equal(item.text, "caption");
	assert.equal(readFileSync(join(config.filesDir, item.id), "utf8"), "hi");
	files.removeItem(item.id);
});

test("cleanName strips paths and control characters", () => {
	assert.equal(files.cleanName("a\nb.txt"), "ab.txt");
	assert.equal(files.cleanName("C:\\Users\\me\\pic.jpg"), "pic.jpg");
	assert.equal(files.cleanName(""), "file");
});
