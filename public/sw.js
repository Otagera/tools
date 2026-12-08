/*
 * Tools service worker (shape borrowed from Kudi's).
 *
 * 1. Android's share sheet POSTs to /share. A link (no files) opens /shared
 *    to choose Send to Mac or Save link; other text is sent straight to the
 *    API; files are parked in a cache and /drop uploads them in chunks with
 *    a progress bar (a big video can't be pushed in one request: Traefik
 *    cuts requests off after 60s).
 * 2. Web Push: show the notification; tapping opens the drop.
 * 3. Hashed build assets are cache-first; pages are network-first.
 *    The API and /auth are never cached.
 */

const CACHE = "tools-v2";
const SHARED = "tools-shared";

self.addEventListener("install", () => self.skipWaiting());

self.addEventListener("activate", (event) => {
	event.waitUntil(
		caches
			.keys()
			.then((keys) =>
				Promise.all(
					keys
						.filter((k) => k !== CACHE && k !== SHARED)
						.map((k) => caches.delete(k)),
				),
			)
			.then(() => self.clients.claim()),
	);
});

self.addEventListener("message", (event) => {
	// Sent on sign-out: nothing personal should outlive the session.
	if (event.data === "clear")
		event.waitUntil(
			Promise.all([caches.delete(CACHE), caches.delete(SHARED)]),
		);
});

async function receiveShare(req) {
	const form = await req.formData();
	const parts = [];
	for (const k of ["title", "text", "url"]) {
		const v = form.get(k);
		// Apps often repeat the url inside the text.
		if (typeof v === "string" && v.trim() && !parts.some((p) => p.includes(v)))
			parts.push(v.trim());
	}
	const text = parts.join("\n");
	const files = form
		.getAll("files")
		.filter((f) => typeof f !== "string" && f.size > 0);

	if (files.length) {
		const c = await caches.open(SHARED);
		let i = 0;
		for (const f of files) {
			const headers = {
				"Content-Type": f.type || "application/octet-stream",
				"X-Name": encodeURIComponent(f.name || "file"),
			};
			// A caption only makes sense on a single file.
			if (text && files.length === 1) headers["X-Text"] = encodeURIComponent(text);
			await c.put(
				`/shared/${Date.now()}-${i++}`,
				new Response(f, { headers }),
			);
		}
		if (text && files.length > 1) await postText(text);
		return Response.redirect(`/drop?shared=${files.length}`, 303);
	}
	// A link: let the person choose between Drop and Links.
	if (/https?:\/\//.test(text)) {
		const q = new URLSearchParams();
		for (const k of ["title", "text", "url"]) {
			const v = form.get(k);
			if (typeof v === "string" && v.trim()) q.set(k, v.trim());
		}
		return Response.redirect(`/shared?${q}`, 303);
	}
	if (text) {
		const ok = await postText(text);
		return Response.redirect(
			ok ? "/drop" : `/drop?error=${encodeURIComponent("Couldn't send that. Are you signed in?")}`,
			303,
		);
	}
	return Response.redirect("/drop", 303);
}

async function postText(text) {
	try {
		const res = await fetch("/api/items", {
			method: "POST",
			headers: { "Content-Type": "application/json" },
			body: JSON.stringify({ text }),
			credentials: "same-origin",
		});
		return res.ok;
	} catch {
		return false;
	}
}

self.addEventListener("fetch", (event) => {
	const req = event.request;
	const url = new URL(req.url);
	if (req.method === "POST" && url.pathname === "/share") {
		event.respondWith(receiveShare(req));
		return;
	}
	if (req.method !== "GET") return;
	const sameOrigin = url.origin === self.location.origin;
	if (
		sameOrigin &&
		(url.pathname.startsWith("/api/") ||
			url.pathname.startsWith("/auth/") ||
			url.pathname.startsWith("/_serverFn"))
	)
		return;

	if (req.mode === "navigate") {
		event.respondWith(
			fetch(req)
				.then((res) => {
					if (res.ok && !res.redirected) {
						const copy = res.clone();
						caches.open(CACHE).then((c) => c.put(url.pathname, copy));
					}
					return res;
				})
				.catch(async () => {
					const c = await caches.open(CACHE);
					return (
						(await c.match(url.pathname)) ??
						new Response("Offline.", {
							status: 503,
							headers: { "Content-Type": "text/plain" },
						})
					);
				}),
		);
		return;
	}

	const cacheFirst =
		(sameOrigin &&
			(url.pathname.startsWith("/assets/") ||
				/\.(png|svg|webmanifest)$/.test(url.pathname))) ||
		url.hostname === "fonts.gstatic.com" ||
		url.hostname === "fonts.googleapis.com";
	if (cacheFirst) {
		event.respondWith(
			caches.open(CACHE).then(async (c) => {
				const hit = await c.match(req);
				if (hit) return hit;
				const res = await fetch(req);
				if (res.ok) c.put(req, res.clone());
				return res;
			}),
		);
	}
});

self.addEventListener("push", (event) => {
	let n = { title: "Tools", body: "", url: "/drop", tag: "tools" };
	try {
		n = { ...n, ...event.data.json() };
	} catch {}
	event.waitUntil(
		self.registration.showNotification(n.title, {
			body: n.body,
			tag: n.tag,
			icon: "/icon-192.png",
			badge: "/icon-192.png",
			data: { url: n.url },
		}),
	);
});

self.addEventListener("notificationclick", (event) => {
	event.notification.close();
	const target = new URL(
		event.notification.data?.url || "/drop",
		self.location.origin,
	).href;
	event.waitUntil(
		self.clients
			.matchAll({ type: "window", includeUncontrolled: true })
			.then((list) => {
				const open = list.find(
					(c) => new URL(c.url).origin === self.location.origin,
				);
				if (open) return open.navigate(target).then((c) => (c ?? open).focus());
				return self.clients.openWindow(target);
			}),
	);
});
