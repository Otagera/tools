/**
 * Sign-in gate, run ahead of every route (pages, server functions, assets).
 *
 * Passkey sessions replace the comics-style basic auth: a valid session
 * cookie passes; otherwise pages redirect to /login and everything else gets
 * a 401. /login, /auth/* (the passkey ceremony) and static build assets are
 * always reachable.
 *
 * The CLI sends `Authorization: Bearer tl_...` instead, accepted on /api/
 * and /mcp only (never for pages or the passkey endpoints). MCP clients
 * signed in through OAuth send `Bearer to_...`, accepted on /mcp only; a
 * 401 there points them at the OAuth metadata. The OAuth endpoints other
 * than the consent page are open (see oauth/handler.ts).
 *
 * Env-gated like comics: with no TOOLS_SETUP_CODE the app is open, which is
 * what a local `npm run dev` wants. Anything reachable from the internet
 * must set it.
 */

import { defineEventHandler } from "h3";
import {
	apiTokenDevice,
	authEnabled,
	bearer,
	publicOrigin,
	readCookie,
	SESSION_COOKIE,
	validSession,
} from "./auth/store.ts";
import { mcpChallenge, oauthTokenDevice } from "./oauth/store.ts";

const OPEN_PREFIXES = ["/auth/", "/assets/", "/.well-known/"];
const OPEN_PATHS = new Set([
	"/login",
	"/chatterbox.js",
	"/favicon.ico",
	"/favicon.svg",
	"/robots.txt",
	"/manifest.webmanifest",
	"/sw.js",
	"/badge-96.png",
	"/icon-192.png",
	"/icon-512.png",
	"/oauth/register",
	"/oauth/token",
	"/oauth/revoke",
]);
// Vite's dev server serves modules from these; they never exist in production.
const DEV_PREFIXES = ["/@", "/src/", "/node_modules/", "/__"];

export default defineEventHandler((event) => {
	if (!authEnabled()) return;
	const req = event.req as Request;
	const url = new URL(req.url);
	const path = url.pathname;

	if (OPEN_PATHS.has(path) || OPEN_PREFIXES.some((p) => path.startsWith(p)))
		return;
	if (
		process.env.NODE_ENV !== "production" &&
		DEV_PREFIXES.some((p) => path.startsWith(p))
	)
		return;
	if (validSession(readCookie(req.headers.get("cookie"), SESSION_COOKIE)))
		return;
	if (path.startsWith("/api/") && apiTokenDevice(bearer(req))) return;
	if (path === "/mcp") {
		const token = bearer(req);
		if (apiTokenDevice(token) || oauthTokenDevice(token)) return;
		return new Response(JSON.stringify({ error: "Sign in required" }), {
			status: 401,
			headers: {
				"Content-Type": "application/json",
				"Cache-Control": "no-store",
				"WWW-Authenticate": mcpChallenge(publicOrigin(req)),
			},
		});
	}

	const wantsPage =
		req.method === "GET" &&
		(req.headers.get("accept") ?? "").includes("text/html");
	if (wantsPage) {
		const next =
			path === "/" ? "" : `?next=${encodeURIComponent(path + url.search)}`;
		return new Response(null, {
			status: 302,
			headers: { Location: `/login${next}`, "Cache-Control": "no-store" },
		});
	}
	return new Response(JSON.stringify({ error: "Sign in required" }), {
		status: 401,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
		},
	});
});
