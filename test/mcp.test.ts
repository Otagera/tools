import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";

const work = mkdtempSync(join(tmpdir(), "tools-mcp-"));
process.env.TOOLS_DATA_DIR = join(work, "data");
process.env.TOOLS_SETUP_CODE = "correct horse battery staple";

const { closeDb, getDb } = await import("../src/server/db/index.ts");
const auth = await import("../src/server/auth/store.ts");
const authHandler = (await import("../src/server/authHandler.ts")).default;
const { saveBlob } = await import("../src/server/drop/files.ts");
const drop = await import("../src/server/drop/store.ts");
const links = await import("../src/server/links/store.ts");
const { handleMcp } = await import("../src/server/mcp/handler.ts");
const { PAGE_CHARS } = await import("../src/server/mcp/tools.ts");

after(() => {
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

const { token } = auth.createApiToken("Claude", "Claude");
let nextId = 1;

function rpcRequest(method: string, params: unknown = {}, bearer = token) {
	return new Request("https://tools.test/mcp", {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: `Bearer ${bearer}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: nextId++, method, params }),
	});
}

async function rpc(method: string, params: unknown = {}) {
	const res = await handleMcp(rpcRequest(method, params));
	assert.equal(res.status, 200, await res.clone().text());
	const body = (await res.json()) as {
		// biome-ignore lint/suspicious/noExplicitAny: JSON-RPC results vary by method
		result?: any;
		error?: unknown;
	};
	assert.equal(body.error, undefined, JSON.stringify(body.error));
	return body.result;
}

type Content = {
	type: string;
	text?: string;
	data?: string;
	mimeType?: string;
};
async function call(name: string, args: Record<string, unknown> = {}) {
	return (await rpc("tools/call", { name, arguments: args })) as {
		content: Content[];
		isError?: boolean;
	};
}
const firstJson = (r: { content: Content[] }) =>
	JSON.parse(r.content[0].text ?? "");

test("the gate lets a CLI token reach /mcp and nothing else new", async () => {
	const gate = (req: Request) =>
		(authHandler as unknown as (e: { req: Request }) => unknown)({ req });
	assert.equal(await gate(rpcRequest("ping")), undefined, "token passes");
	const bad = (await gate(rpcRequest("ping", {}, "tl_nope"))) as Response;
	assert.equal(bad.status, 401);
	const page = (await gate(
		new Request("https://tools.test/links", {
			headers: { Authorization: `Bearer ${token}`, Accept: "text/html" },
		}),
	)) as Response;
	assert.equal(page.status, 302, "tokens still don't open pages");
});

test("initialize and list the tools", async () => {
	const init = await rpc("initialize", {
		protocolVersion: "2025-06-18",
		capabilities: {},
		clientInfo: { name: "test", version: "0" },
	});
	assert.equal(init.serverInfo.name, "tools");
	const { tools } = await rpc("tools/list");
	assert.deepEqual(
		tools.map((t: { name: string }) => t.name).sort(),
		[
			"drop_get",
			"drop_list",
			"drop_send_text",
			"collection_add",
			"collections_list",
			"kept_list",
			"links_get",
			"links_keep",
			"links_save",
			"links_search",
			"collection_remove",
			"link_update",
			"albums_list",
			"listen_add",
			"listen_edit",
			"listen_delete",
			"artist_rename",
			"research_list",
			"research_add_source",
		].sort(),
	);
});

test("links: save, search by page text, read the text in parts", async () => {
	const saved = firstJson(
		await call("links_save", {
			url: "https://example.com/jollof?utm_source=x",
			note: "for the party",
			tags: ["food"],
		}),
	);
	assert.equal(saved.existed, false);
	const id = saved.link.id;
	assert.equal(links.getLink(id)?.device, "Claude");

	// Stand in for the background fetch.
	const text = `Let the rice burn slightly. ${"x".repeat(PAGE_CHARS)} tail`;
	getDb()
		.prepare(
			"UPDATE link SET content = ?, title = 'Smoky Jollof', fetch_status = 'ok' WHERE id = ?",
		)
		.run(text, id);

	const found = firstJson(await call("links_search", { q: "rice burn" }));
	assert.equal(found.links.length, 1);
	assert.equal(found.links[0].id, id);
	assert.match(found.links[0].snippet, /\[rice\]/);

	const p1 = await call("links_get", { id });
	const meta1 = firstJson(p1);
	assert.equal(meta1.title, "Smoky Jollof");
	assert.equal(meta1.page.more, true);
	assert.match(p1.content[1].text ?? "", /untrusted/);
	const p2 = await call("links_get", { id, offset: meta1.page.nextOffset });
	const meta2 = firstJson(p2);
	assert.equal(meta2.page.more, false);
	assert.match(p2.content[1].text ?? "", /tail$/);

	const again = firstJson(
		await call("links_save", { url: "https://example.com/jollof" }),
	);
	assert.equal(again.existed, true);

	const missing = await call("links_get", { id: "nope" });
	assert.equal(missing.isError, true);
});

test("drop: send text, list, get an image and a text file", async () => {
	const sent = firstJson(await call("drop_send_text", { text: "ls -la" }));
	assert.equal(drop.getItem(sent.id)?.device, "Claude");

	const png = Buffer.from("89504e470d0a1a0a", "hex");
	const img = await saveBlob(
		new File([png], "shot.png", { type: "image/png" }),
		"Pixel",
		null,
	);
	const txt = await saveBlob(
		new File(["hello file"], "notes.txt", { type: "text/plain" }),
		"Pixel",
		null,
	);
	const bin = await saveBlob(
		new File([new Uint8Array(10)], "a.zip", { type: "application/zip" }),
		"Pixel",
		null,
	);

	const listed = firstJson(await call("drop_list", { limit: 10 }));
	assert.equal(listed.items[0].id, bin.id, "newest first");
	assert.equal(
		listed.items[0].url,
		`https://tools.test/api/items/${bin.id}/file`,
	);

	const gotImg = await call("drop_get", { id: img.id });
	assert.equal(gotImg.content[1].type, "image");
	assert.equal(gotImg.content[1].mimeType, "image/png");
	assert.deepEqual(Buffer.from(gotImg.content[1].data ?? "", "base64"), png);

	const gotTxt = await call("drop_get", { id: txt.id });
	assert.match(gotTxt.content[1].text ?? "", /hello file$/);

	const gotBin = await call("drop_get", { id: bin.id });
	assert.equal(gotBin.content.length, 1, "other files: details and a URL");

	const gotText = await call("drop_get", { id: sent.id });
	assert.equal(firstJson(gotText).text, "ls -la");
});

test("albums: listens from a chat are marked; edit, merge, list", async () => {
	const parse = (r: { content: Content[] }) =>
		JSON.parse((r.content[0] as { text: string }).text);
	const saved = parse(
		await call("links_save", {
			url: "https://music.youtube.com/playlist?list=OLAK_mcp",
		}),
	);
	const id = saved.link.id as string;
	await call("link_update", { id, artist: "Dave" });

	const added = parse(
		await call("listen_add", {
			link_ids: [id, "nope"],
			on: "2023",
			thoughts: "Their words",
		}),
	);
	assert.equal(added.added.length, 1);
	assert.equal(added.added[0].fromChat, true);
	assert.equal(added.added[0].on, "2023");
	assert.deepEqual(added.missing, ["nope"]);

	const bad = await call("listen_add", { link_ids: [id], on: "2023-13" });
	assert.equal(bad.isError, true);

	const lid = added.added[0].id as string;
	assert.equal(
		parse(await call("listen_edit", { id: lid, on: null })).on,
		null,
	);
	const got = parse(await call("links_get", { id }));
	assert.equal(got.listenLog[0].thoughts, "Their words");

	assert.equal(
		parse(await call("artist_rename", { from: "dave", to: "Santan Dave" }))
			.renamed,
		1,
	);
	const list = parse(await call("albums_list", { artist: "Santan Dave" }));
	assert.deepEqual(
		list.albums.map((a: { id: string }) => a.id),
		[id],
	);
	assert.equal(list.albums[0].listens.count, 1);

	parse(await call("listen_delete", { id: lid }));
	assert.equal(
		parse(await call("albums_list", { status: "later" })).albums.length >= 1,
		true,
	);
});

test("research: Claude adds priced sources to a folder by name", async () => {
	const add = (args: Record<string, unknown>) =>
		call("research_add_source", args);
	const first = await add({
		folder_name: "Art print",
		url: "https://saatchi.invalid/print",
		price: 186000,
		extra: 52000,
		detail: "$120 + $35 shipping at ₦1,550/$",
	});
	assert.equal(first.isError, undefined);
	const one = firstJson(first);
	assert.equal(one.existed, false);
	assert.equal(one.source.addedBy, "claude");
	assert.equal(one.source.total, 238000);
	assert.equal(one.folder.name, "Art print");

	// Same name, any case: the same folder, not a new one.
	const two = firstJson(
		await add({
			folder_name: "art print",
			url: "https://framegidi.invalid/",
			price: 40000,
		}),
	);
	assert.equal(two.folder.id, one.folder.id);
	assert.equal(two.folder.sources, 2);
	assert.equal(two.folder.cheapest.total, 40000);

	// Adding a page again updates its price.
	const again = firstJson(
		await add({
			folder_id: one.folder.id,
			url: "https://framegidi.invalid/",
			price: 38000,
		}),
	);
	assert.equal(again.existed, true);
	assert.equal(again.source.price, 38000);

	const list = firstJson(await call("research_list"));
	assert.deepEqual(
		list.map((f: { name: string }) => f.name),
		["Art print"],
	);
	const inside = firstJson(await call("research_list", { id: one.folder.id }));
	assert.equal(inside.sources.length, 2);
	assert.equal(
		inside.sources.find((s: { cheapest?: boolean }) => s.cheapest).site,
		"framegidi.invalid",
	);

	assert.equal((await add({ url: "https://x.invalid/" })).isError, true);
	assert.equal((await call("research_list", { id: "nope" })).isError, true);
});
