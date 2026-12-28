/**
 * The JSON API under /api/*, shared by the web pages and the Mac CLI. The
 * sign-in gate (authHandler) has already run: a session cookie or a CLI
 * bearer token got the request this far.
 *
 *   GET    /api/status                      storage, limits, build
 *   GET    /api/items?limit=&before=        newest first
 *   POST   /api/items            {text}     send text
 *   GET    /api/items/:id
 *   GET    /api/items/:id/file?inline=1     bytes (Range supported for local files)
 *   POST   /api/items/:id/pin    {pinned}
 *   DELETE /api/items/:id
 *   POST   /api/uploads          {name, mime, size, text?}  -> {id, chunkBytes}
 *   PUT    /api/uploads/:id?offset=N        one chunk       -> {received}
 *   POST   /api/uploads/:id/finish                          -> item
 *   DELETE /api/uploads/:id
 *   GET    /api/events                      Server-Sent Events: added/updated/removed
 *   GET    /api/push/key | POST /api/push/subscribe | /unsubscribe | /test
 *   GET    /api/tokens | POST /api/tokens {name, device} | DELETE /api/tokens/:id   (browser only)
 *   GET    /api/oauth/grants | DELETE /api/oauth/grants/:id    apps connected over OAuth (browser only)
 *   GET    /api/links?q=&tag=&site=&kind=&limit=&offset=    search (newest first without q)
 *   POST   /api/links            {url, title?, note?, tags?}  -> {link, existed}
 *   POST   /api/links/import     {links: [{url, title?, tags?, addedAt?}]}
 *   GET    /api/links/tags | GET /api/links/kinds
 *   GET    /api/links/:id/image             the saved preview picture
 *   GET    /api/links/:id | PATCH {title?, note?, tags?, artist?} | DELETE
 *   POST   /api/links/:id/refetch
 *   PUT    /api/links/:id/keep  {happenedOn?, why?, moment?}  keep it | DELETE: unkeep
 *   GET    /api/links/:id/listens | POST {on?, thoughts?}   on: YYYY[-MM[-DD]], null: a while back, left out: today
 *   PATCH  /api/listens/:id {on?, thoughts?} | DELETE
 *   GET    /api/albums?status=&artist=&year=&decade=&q=&limit=&offset=   music links by newest listen, + filter counts
 *   POST   /api/artists/rename {from, to}   one name for all an artist's albums, now and later
 *   GET    /api/artists/rules | DELETE /api/artists/rules/:name   merges in force; undo one
 *   POST   /api/links/:id/album {action: "clear" | "retry"}   not this album | look it up again
 *   GET    /api/kept?year=&limit=&offset=   kept links by when they happened, + years
 *   GET    /api/collections | POST {name, linkId?}
 *   GET    /api/collections/:id | PATCH {name?, order?} | DELETE (links stay)
 *   POST   /api/collections/:id/items {linkId} | DELETE /api/collections/:id/items/:linkId
 *   POST   /api/links/:id/opened            the page was opened (for memories)
 *   GET    /api/memories?today=YYYY-MM-DD   today's memories, worked out now
 *   POST   /api/memories/seen {id} | POST /api/memories/fewer {rule}
 *   GET    /api/memories/settings | DELETE /api/memories/rules[/:rule] (undo "fewer")
 *   PUT    /api/nudge {on}                  the one "Tools exists" reminder
 *   GET    /api/research | POST {name, x?, y?}             folders on the Research canvas
 *   GET    /api/research/:id | PATCH {name?, x?, y?, status?, boughtLinkId?} | DELETE (links stay)
 *   POST   /api/research/:id/sources {url | linkId, price?, extra?, detail?, note?, x?, y?}
 *   PATCH  /api/research/:id/sources/:linkId {price?, extra?, detail?, x?, y?} | DELETE
 *          Prices are naira (decimals allowed); null clears.
 */

import { readFile } from "node:fs/promises";
import { extname } from "node:path";
import { defineEventHandler } from "h3";
import {
	bearer,
	callerDevice,
	createApiToken,
	listApiTokens,
	revokeApiToken,
} from "./auth/store.ts";
import { config } from "./config.ts";
import {
	cancelUpload,
	DropError,
	finishUpload,
	removeItem,
	serveFile,
	startUpload,
	usedBytes,
	writeChunk,
} from "./drop/files.ts";
import { notifyNewItem } from "./drop/notify.ts";
import {
	addText,
	getItem,
	listItems,
	onDropEvent,
	setPinned,
} from "./drop/store.ts";
import {
	listArtistRules,
	renameArtist,
	undoArtistRule,
} from "./links/artists.ts";
import {
	addToCollection,
	createCollection,
	deleteCollection,
	getCollection,
	keepLink,
	keptCount,
	keptYears,
	listCollections,
	listKept,
	removeFromCollection,
	renameCollection,
	reorderCollection,
	unkeepLink,
	validDay,
} from "./links/kept.ts";
import {
	ALBUM_STATUSES,
	type AlbumStatus,
	addListen,
	deleteListen,
	listAlbums,
	listListens,
	updateListen,
} from "./links/listens.ts";
import {
	fewerLikeThis,
	listMemories,
	markCollectionOpened,
	markOpened,
	markSeen,
	RULE_LABELS,
	RULES,
	type Rule,
	resetRules,
	ruleLevels,
} from "./links/memories.ts";
import { clearAlbumData, retryAlbumLookup } from "./links/music.ts";
import { imageMime } from "./links/page.ts";
import {
	deleteLink,
	enqueueFetch,
	getLink,
	importLinks,
	kindCounts,
	LinkError,
	linkCount,
	linkImagePath,
	saveLink,
	searchLinks,
	tagCounts,
	updateLink,
} from "./links/store.ts";
import { createLogger } from "./log.ts";
import { noteVisit, nudgeOn, setNudge } from "./nudge.ts";
import { listGrants, revokeGrant } from "./oauth/store.ts";
import {
	addSource,
	createFolder,
	deleteFolder,
	getResearch,
	listResearch,
	removeSource,
	type SourceInput,
	updateFolder,
	updateSource,
} from "./research/store.ts";
import {
	removeSubscription,
	saveSubscription,
	sendToAll,
	vapidKeys,
} from "./push.ts";

const log = createLogger("api");
const MAX_TEXT = 100_000;

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
		},
	});
}

async function body<T>(req: Request): Promise<Partial<T>> {
	try {
		return (await req.json()) as Partial<T>;
	} catch {
		return {};
	}
}

function events(req: Request): Response {
	const enc = new TextEncoder();
	let cleanup = () => {};
	const stream = new ReadableStream<Uint8Array>({
		start(controller) {
			const send = (s: string) => {
				try {
					controller.enqueue(enc.encode(s));
				} catch {
					cleanup();
				}
			};
			send("retry: 3000\n\n");
			const off = onDropEvent((e) => send(`data: ${JSON.stringify(e)}\n\n`));
			// Keeps proxies and phones from deciding the connection is dead.
			const ping = setInterval(() => send(": ping\n\n"), 25_000);
			cleanup = () => {
				off();
				clearInterval(ping);
			};
			req.signal?.addEventListener("abort", () => {
				cleanup();
				try {
					controller.close();
				} catch {}
			});
		},
		cancel() {
			cleanup();
		},
	});
	return new Response(stream, {
		headers: {
			"Content-Type": "text/event-stream",
			"Cache-Control": "no-store",
			"X-Accel-Buffering": "no",
		},
	});
}

async function route(req: Request): Promise<Response> {
	const url = new URL(req.url);
	const path = url.pathname.replace(/\/$/, "");
	const m = req.method;
	const parts = path.split("/").slice(2); // after "/api"
	const device = callerDevice(req);
	// Someone opened Tools in a browser (scripts and Claude don't count).
	if (!bearer(req)) noteVisit();

	if (path === "/api/status" && m === "GET")
		return json({
			device,
			localBytes: usedBytes(),
			quotaBytes: config.drop.quotaBytes,
			maxFileBytes: config.drop.maxFileBytes,
			chunkBytes: config.drop.chunkBytes,
			fileDays: config.drop.fileDays,
			version: (process.env.TOOLS_VERSION ?? "dev").slice(0, 7),
		});

	if (path === "/api/events" && m === "GET") return events(req);

	// ---- items
	if (parts[0] === "items") {
		const id = parts[1];
		if (!id && m === "GET") {
			const limit = Number(url.searchParams.get("limit")) || undefined;
			const before = url.searchParams.get("before") ?? undefined;
			return json(listItems({ limit, before }));
		}
		if (!id && m === "POST") {
			const b = await body<{ text: string }>(req);
			const text = typeof b.text === "string" ? b.text : "";
			if (!text.trim()) return json({ error: "Nothing to send." }, 400);
			if (text.length > MAX_TEXT)
				return json({ error: "Too long; send it as a file." }, 413);
			const item = addText(text, device);
			notifyNewItem(item);
			return json(item, 201);
		}
		if (id && !parts[2] && m === "GET") {
			const item = getItem(id);
			return item ? json(item) : json({ error: "Not found." }, 404);
		}
		if (id && !parts[2] && m === "DELETE") {
			removeItem(id);
			return json({ ok: true });
		}
		if (id && parts[2] === "file" && m === "GET")
			return serveFile(id, {
				inline: url.searchParams.get("inline") === "1",
				range: req.headers.get("range"),
			});
		if (id && parts[2] === "pin" && m === "POST") {
			const b = await body<{ pinned: boolean }>(req);
			const item = setPinned(id, b.pinned !== false);
			return item ? json(item) : json({ error: "Not found." }, 404);
		}
	}

	// ---- chunked uploads
	if (parts[0] === "uploads") {
		const id = parts[1];
		if (!id && m === "POST") {
			const b = await body<{
				name: string;
				mime: string;
				size: number;
				text: string;
			}>(req);
			return json(
				startUpload({
					name: String(b.name ?? ""),
					mime: String(b.mime ?? ""),
					size: Number(b.size),
					text: typeof b.text === "string" ? b.text.slice(0, MAX_TEXT) : null,
					device,
				}),
				201,
			);
		}
		if (id && !parts[2] && m === "PUT")
			return json(
				await writeChunk(id, Number(url.searchParams.get("offset")), req.body),
			);
		if (id && parts[2] === "finish" && m === "POST") {
			const item = finishUpload(id);
			notifyNewItem(item);
			return json(item, 201);
		}
		if (id && !parts[2] && m === "DELETE") {
			cancelUpload(id);
			return json({ ok: true });
		}
	}

	// ---- notifications
	if (parts[0] === "push") {
		if (parts[1] === "key" && m === "GET")
			return json({ publicKey: vapidKeys().publicKey });
		if (parts[1] === "subscribe" && m === "POST") {
			const b = await body<{
				endpoint: string;
				keys: { p256dh: string; auth: string };
			}>(req);
			if (!b.endpoint || !b.keys?.p256dh || !b.keys?.auth)
				return json({ error: "Bad subscription." }, 400);
			saveSubscription(
				{ endpoint: b.endpoint, p256dh: b.keys.p256dh, auth: b.keys.auth },
				device,
			);
			return json({ ok: true });
		}
		if (parts[1] === "unsubscribe" && m === "POST") {
			const b = await body<{ endpoint: string }>(req);
			if (b.endpoint) removeSubscription(b.endpoint);
			return json({ ok: true });
		}
		if (parts[1] === "test" && m === "POST")
			return json(
				await sendToAll({
					title: "Tools",
					body: "Notifications work.",
					url: "/settings",
					tag: "test",
				}),
			);
	}

	// ---- CLI tokens: managed from a signed-in browser only, so a leaked
	// token can't mint more.
	if (parts[0] === "tokens") {
		if (bearer(req))
			return json({ error: "Manage tokens from the browser." }, 403);
		if (!parts[1] && m === "GET") return json(listApiTokens());
		if (!parts[1] && m === "POST") {
			const b = await body<{ name: string; device: string }>(req);
			const t = createApiToken(
				b.name?.trim() || "CLI",
				b.device?.trim() || "Mac",
			);
			log.info("API_TOKEN_CREATED");
			return json(t, 201);
		}
		if (parts[1] && m === "DELETE") {
			revokeApiToken(Number(parts[1]));
			return json({ ok: true });
		}
	}

	// ---- apps connected over OAuth (MCP): browser only, like tokens.
	if (parts[0] === "oauth" && parts[1] === "grants") {
		if (bearer(req))
			return json({ error: "Manage connected apps from the browser." }, 403);
		if (!parts[2] && m === "GET") return json(listGrants());
		if (parts[2] && m === "DELETE") {
			revokeGrant(Number(parts[2]));
			log.info("OAUTH_GRANT_REVOKED");
			return json({ ok: true });
		}
	}

	// ---- links
	if (parts[0] === "links") {
		const id = parts[1];
		if (!id && m === "GET") {
			const p = url.searchParams;
			return json({
				...searchLinks({
					q: p.get("q") ?? undefined,
					tag: p.get("tag") ?? undefined,
					site: p.get("site") ?? undefined,
					kind: p.get("kind") ?? undefined,
					limit: Number(p.get("limit")) || undefined,
					offset: Number(p.get("offset")) || undefined,
				}),
				total: linkCount(),
			});
		}
		if (!id && m === "POST") {
			const b = await body<{
				url: string;
				title: string;
				note: string;
				tags: string[] | string;
				keep: boolean | KeepBody;
			}>(req);
			const r = saveLink({
				url: String(b.url ?? ""),
				title: typeof b.title === "string" ? b.title : null,
				note: typeof b.note === "string" ? b.note.slice(0, 5000) : null,
				tags: b.tags ?? null,
				keep: b.keep ? keepInput(b.keep === true ? {} : b.keep) : undefined,
				device,
			});
			return json(r, r.existed ? 200 : 201);
		}
		if (id === "import" && m === "POST") {
			const b = await body<{
				links: {
					url: string;
					title?: string;
					tags?: string[];
					addedAt?: string;
				}[];
			}>(req);
			if (!Array.isArray(b.links))
				return json({ error: "Expected links: []." }, 400);
			return json(importLinks(b.links, device));
		}
		if (id === "tags" && m === "GET") return json(tagCounts());
		if (id === "kinds" && m === "GET") return json(kindCounts());
		if (id && parts[2] === "image" && m === "GET") {
			const path = linkImagePath(id);
			if (!path) return json({ error: "No picture." }, 404);
			return new Response(await readFile(path), {
				headers: {
					"Content-Type": imageMime(extname(path).slice(1)),
					// The file name is in the address and changes with the picture.
					"Cache-Control": "private, max-age=31536000, immutable",
					"X-Content-Type-Options": "nosniff",
					"Content-Security-Policy": "default-src 'none'; sandbox",
				},
			});
		}
		if (id && !parts[2]) {
			if (m === "GET") {
				const link = getLink(id);
				return link ? json(link) : json({ error: "Not found." }, 404);
			}
			if (m === "PATCH") {
				const b = await body<{
					title: string | null;
					note: string | null;
					tags: string[] | string | null;
					artist: string | null;
				}>(req);
				const link = updateLink(id, b);
				return link ? json(link) : json({ error: "Not found." }, 404);
			}
			if (m === "DELETE") {
				deleteLink(id);
				return json({ ok: true });
			}
		}
		if (id && parts[2] === "keep" && (m === "PUT" || m === "DELETE")) {
			const link =
				m === "PUT"
					? keepLink(id, keepInput(await body<KeepBody>(req)), { device })
					: unkeepLink(id);
			return link ? json(link) : json({ error: "Not found." }, 404);
		}
		if (id && parts[2] === "album" && m === "POST") {
			if (!getLink(id)) return json({ error: "Not found." }, 404);
			const b = await body<{ action: string }>(req);
			if (b.action === "clear") clearAlbumData(id);
			else if (b.action === "retry") retryAlbumLookup(id);
			else return json({ error: "Use clear or retry." }, 400);
			return json(getLink(id));
		}
		if (id && parts[2] === "listens") {
			if (m === "GET") return json(listListens(id));
			if (m === "POST") {
				const b = await body<{ on: string | null; thoughts: string | null }>(
					req,
				);
				const listen = addListen(id, b, { device });
				return listen ? json(listen, 201) : json({ error: "Not found." }, 404);
			}
		}
		if (id && parts[2] === "opened" && m === "POST") {
			markOpened(id);
			return json({ ok: true });
		}
		if (id && parts[2] === "refetch" && m === "POST") {
			if (!getLink(id)) return json({ error: "Not found." }, 404);
			enqueueFetch(id);
			return json({ ok: true });
		}
	}

	// ---- listens, albums, artists
	if (parts[0] === "listens" && parts[1] && !parts[2]) {
		if (m === "PATCH") {
			const b = await body<{ on: string | null; thoughts: string | null }>(req);
			const listen = updateListen(parts[1], b);
			return listen ? json(listen) : json({ error: "Not found." }, 404);
		}
		if (m === "DELETE")
			return deleteListen(parts[1])
				? json({ ok: true })
				: json({ error: "Not found." }, 404);
	}
	if (parts[0] === "albums" && !parts[1] && m === "GET") {
		const p = url.searchParams;
		const status = p.get("status") as AlbumStatus | null;
		return json(
			listAlbums({
				status: status && ALBUM_STATUSES.includes(status) ? status : undefined,
				artist: p.get("artist") ?? undefined,
				year: p.get("year") ?? undefined,
				decade: p.get("decade") ?? undefined,
				q: p.get("q") ?? undefined,
				limit: Number(p.get("limit")) || undefined,
				offset: Number(p.get("offset")) || undefined,
			}),
		);
	}
	if (parts[0] === "artists" && parts[1] === "rules") {
		if (!parts[2] && m === "GET") return json(listArtistRules());
		if (parts[2] && m === "DELETE")
			return undoArtistRule(decodeURIComponent(parts[2]))
				? json({ ok: true })
				: json({ error: "Not found." }, 404);
	}
	if (parts[0] === "artists" && parts[1] === "rename" && m === "POST") {
		const b = await body<{ from: string; to: string }>(req);
		return json({
			renamed: renameArtist(String(b.from ?? ""), String(b.to ?? "")),
		});
	}

	// ---- kept and collections
	if (parts[0] === "kept" && !parts[1] && m === "GET") {
		const p = url.searchParams;
		return json({
			...listKept({
				year: Number(p.get("year")) || undefined,
				limit: Number(p.get("limit")) || undefined,
				offset: Number(p.get("offset")) || undefined,
			}),
			years: keptYears(),
			total: keptCount(),
		});
	}
	if (parts[0] === "collections") {
		const id = parts[1];
		if (!id && m === "GET") return json(listCollections());
		if (!id && m === "POST") {
			const b = await body<{ name: string; linkId: string }>(req);
			const c = createCollection(b.name);
			if (typeof b.linkId === "string") addToCollection(c.id, b.linkId);
			return json(getCollection(c.id)?.collection, 201);
		}
		if (id && !parts[2]) {
			if (m === "GET") {
				const c = getCollection(id);
				if (c && !bearer(req)) markCollectionOpened(id);
				return c ? json(c) : json({ error: "Not found." }, 404);
			}
			if (m === "PATCH") {
				const b = await body<{ name: string; order: string[] }>(req);
				if (!getCollection(id)) return json({ error: "Not found." }, 404);
				if (b.name !== undefined) renameCollection(id, b.name);
				if (Array.isArray(b.order))
					reorderCollection(
						id,
						b.order.filter((x) => typeof x === "string"),
					);
				return json(getCollection(id)?.collection);
			}
			if (m === "DELETE") {
				deleteCollection(id);
				return json({ ok: true });
			}
		}
		if (id && parts[2] === "items") {
			if (!parts[3] && m === "POST") {
				const b = await body<{ linkId: string }>(req);
				addToCollection(id, String(b.linkId ?? ""));
				return json(getCollection(id)?.collection);
			}
			if (parts[3] && m === "DELETE") {
				removeFromCollection(id, parts[3]);
				return json({ ok: true });
			}
		}
	}

	// ---- memories
	if (parts[0] === "memories") {
		if (!parts[1] && m === "GET") {
			const t = url.searchParams.get("today") ?? "";
			const today = validDay(t) ? t : new Date().toISOString().slice(0, 10);
			return json(listMemories(today));
		}
		if (parts[1] === "seen" && m === "POST") {
			const b = await body<{ id: string }>(req);
			if (typeof b.id !== "string" || !b.id)
				return json({ error: "Which memory?" }, 400);
			markSeen(b.id);
			return json({ ok: true });
		}
		if (parts[1] === "fewer" && m === "POST") {
			const b = await body<{ rule: string }>(req);
			if (!(RULES as readonly string[]).includes(String(b.rule)))
				return json({ error: "Unknown kind of memory." }, 400);
			return json({ level: fewerLikeThis(b.rule as Rule) });
		}
		if (parts[1] === "settings" && m === "GET") {
			const levels = ruleLevels();
			return json({
				rules: RULES.map((r) => ({
					rule: r,
					label: RULE_LABELS[r],
					level: levels[r],
				})),
				nudge: nudgeOn(),
			});
		}
		if (parts[1] === "rules" && m === "DELETE") {
			const r = parts[2];
			if (r && !(RULES as readonly string[]).includes(r))
				return json({ error: "Unknown kind of memory." }, 400);
			resetRules(r as Rule | undefined);
			return json({ ok: true });
		}
	}
	// ---- research
	if (parts[0] === "research") {
		const id = parts[1];
		if (!id && m === "GET") return json(listResearch());
		if (!id && m === "POST") {
			const b = await body<{ name: string; x: number; y: number }>(req);
			return json(createFolder(b), 201);
		}
		if (id && !parts[2]) {
			if (m === "GET") {
				const r = getResearch(id);
				return r ? json(r) : json({ error: "Not found." }, 404);
			}
			if (m === "PATCH") {
				const f = updateFolder(id, await body<FolderBody>(req));
				return f ? json(f) : json({ error: "Not found." }, 404);
			}
			if (m === "DELETE") {
				deleteFolder(id);
				return json({ ok: true });
			}
		}
		if (id && parts[2] === "sources") {
			const linkId = parts[3];
			if (!linkId && m === "POST") {
				const b = await body<
					SourceInput & { url: string; linkId: string; note: string }
				>(req);
				const r = addSource(id, {
					...b,
					addedBy: "you",
					device,
				});
				return json(r, r.existed ? 200 : 201);
			}
			if (linkId && m === "PATCH") {
				const s = updateSource(id, linkId, await body<SourceInput>(req));
				return s ? json(s) : json({ error: "Not found." }, 404);
			}
			if (linkId && m === "DELETE") {
				removeSource(id, linkId);
				return json({ ok: true });
			}
		}
	}

	if (path === "/api/nudge" && m === "PUT") {
		const b = await body<{ on: boolean }>(req);
		setNudge(b.on === true);
		return json({ on: nudgeOn() });
	}

	return json({ error: "Not found." }, 404);
}

interface FolderBody {
	name: unknown;
	x: unknown;
	y: unknown;
	status: unknown;
	boughtLinkId: unknown;
}

interface KeepBody {
	happenedOn?: unknown;
	why?: unknown;
	moment?: unknown;
}

/** Only strings (or null to clear) get through. */
function keepInput(b: KeepBody) {
	const pick = (v: unknown) =>
		v === null ? null : typeof v === "string" ? v : undefined;
	return {
		happenedOn: typeof b.happenedOn === "string" ? b.happenedOn : undefined,
		why: pick(b.why),
		moment: pick(b.moment),
	};
}

export default defineEventHandler(async (event) => {
	const req = event.req as Request;
	try {
		return await route(req);
	} catch (error) {
		if (error instanceof DropError)
			return json({ error: error.message, ...error.extra }, error.status);
		if (error instanceof LinkError)
			return json({ error: error.message }, error.status);
		log.error("API_FAILED", { path: new URL(req.url).pathname }, error);
		return json({ error: "Something went wrong." }, 500);
	}
});
