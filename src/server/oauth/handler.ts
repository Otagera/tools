/**
 * OAuth endpoints for MCP clients (the Claude apps), per the MCP
 * authorization spec:
 *
 *   GET  /.well-known/oauth-protected-resource[/mcp]   RFC 9728
 *   GET  /.well-known/oauth-authorization-server       RFC 8414
 *   POST /oauth/register                               RFC 7591, public clients
 *   GET  /oauth/authorize    consent page (signed in; the gate sends others to /login)
 *   POST /oauth/authorize    Allow / Deny from that page
 *   POST /oauth/token        authorization_code (PKCE S256) | refresh_token
 *   POST /oauth/revoke       RFC 7009
 *
 * Everything but /oauth/authorize is reachable signed out (the gate lets it
 * through); those endpoints only ever hand out tokens for a code that a
 * signed-in person approved.
 */

import { defineEventHandler } from "h3";
import { publicOrigin } from "../auth/store.ts";
import { createLogger } from "../log.ts";
import {
	createCode,
	exchangeCode,
	getClient,
	type OAuthClient,
	OAuthError,
	PKCE_CHALLENGE,
	redirectAllowed,
	refresh,
	registerClient,
	revokeToken,
	SCOPE,
} from "./store.ts";

const log = createLogger("oauth");

const CORS = {
	"Access-Control-Allow-Origin": "*",
	"Access-Control-Allow-Methods": "GET, POST, OPTIONS",
	"Access-Control-Allow-Headers":
		"Content-Type, Authorization, MCP-Protocol-Version",
};

function json(body: unknown, status = 200): Response {
	return new Response(JSON.stringify(body), {
		status,
		headers: {
			"Content-Type": "application/json",
			"Cache-Control": "no-store",
			...CORS,
		},
	});
}

const oauthError = (e: OAuthError) =>
	json({ error: e.code, error_description: e.message }, e.status);

/** Form-encoded per the spec; JSON accepted too. */
async function params(req: Request): Promise<Record<string, unknown>> {
	const type = req.headers.get("content-type") ?? "";
	try {
		if (type.includes("application/json"))
			return (await req.json()) as Record<string, unknown>;
		return Object.fromEntries(new URLSearchParams(await req.text()));
	} catch {
		return {};
	}
}

export function resourceMetadata(origin: string) {
	return {
		resource: `${origin}/mcp`,
		authorization_servers: [origin],
		scopes_supported: [SCOPE],
		bearer_methods_supported: ["header"],
		resource_name: "Tools",
	};
}

export function serverMetadata(origin: string) {
	return {
		issuer: origin,
		authorization_endpoint: `${origin}/oauth/authorize`,
		token_endpoint: `${origin}/oauth/token`,
		registration_endpoint: `${origin}/oauth/register`,
		revocation_endpoint: `${origin}/oauth/revoke`,
		scopes_supported: [SCOPE],
		response_types_supported: ["code"],
		grant_types_supported: ["authorization_code", "refresh_token"],
		code_challenge_methods_supported: ["S256"],
		token_endpoint_auth_methods_supported: ["none"],
		revocation_endpoint_auth_methods_supported: ["none"],
		authorization_response_iss_parameter_supported: true,
	};
}

// ------------------------------------------------------------ authorize

interface AuthRequest {
	client: OAuthClient;
	redirectUri: string;
	state: string | null;
	codeChallenge: string;
}

/**
 * Checks an authorize request. Problems with the client or redirect_uri are
 * shown on the page (never redirected to an unchecked URI); anything else
 * goes back to the client as an OAuth error.
 */
function checkAuthRequest(
	p: Record<string, unknown>,
	origin: string,
): { ok: AuthRequest } | { page: string } | { redirect: string } {
	const client = getClient(p.client_id);
	if (!client)
		return {
			page: "This app isn't registered with Tools. Try connecting it again.",
		};
	if (!redirectAllowed(client, p.redirect_uri))
		return {
			page: "This app asked to return to an address it didn't register.",
		};
	const redirectUri = p.redirect_uri as string;
	const state = typeof p.state === "string" ? p.state : null;
	const back = (error: string, description: string) => ({
		redirect: withParams(redirectUri, {
			error,
			error_description: description,
			state,
			iss: origin,
		}),
	});
	if (p.response_type !== "code")
		return back(
			"unsupported_response_type",
			"Only response_type=code is supported.",
		);
	if (
		p.code_challenge_method !== "S256" ||
		typeof p.code_challenge !== "string" ||
		!PKCE_CHALLENGE.test(p.code_challenge)
	)
		return back("invalid_request", "PKCE with S256 is required.");
	if (
		typeof p.resource === "string" &&
		p.resource.replace(/\/$/, "") !== `${origin}/mcp` &&
		p.resource.replace(/\/$/, "") !== origin
	)
		return back("invalid_target", "Unknown resource.");
	return {
		ok: { client, redirectUri, state, codeChallenge: p.code_challenge },
	};
}

function withParams(uri: string, add: Record<string, string | null>): string {
	const u = new URL(uri);
	for (const [k, v] of Object.entries(add))
		if (v !== null) u.searchParams.set(k, v);
	return u.toString();
}

const esc = (s: string) =>
	s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

function page(body: string, status = 200): Response {
	return new Response(
		`<!doctype html><html lang="en"><head><meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Connect to Tools</title>
<style>
:root{color-scheme:light dark;--bg:#f6f5f2;--panel:#fff;--ink:#1d1c1a;--muted:#6b6862;--line:#e4e1da;--accent:#1d1c1a;--on-accent:#fff}
@media (prefers-color-scheme:dark){:root{--bg:#161615;--panel:#1f1f1d;--ink:#eeece7;--muted:#a19d95;--line:#33322f;--accent:#eeece7;--on-accent:#161615}}
body{margin:0;min-height:100vh;display:grid;place-items:center;background:var(--bg);color:var(--ink);font:15px/1.5 system-ui,-apple-system,sans-serif}
main{width:min(420px,calc(100vw - 32px));background:var(--panel);border:1px solid var(--line);border-radius:14px;padding:24px}
h1{font-size:19px;margin:0 0 8px}p{margin:0 0 12px}.muted{color:var(--muted);font-size:13px}
ul{margin:0 0 16px;padding-left:20px}code{font-size:13px;word-break:break-all}
.row{display:flex;gap:8px;justify-content:flex-end;margin-top:20px}
button{font:inherit;padding:8px 16px;border-radius:9px;border:1px solid var(--line);background:transparent;color:var(--ink);cursor:pointer}
button.primary{background:var(--accent);color:var(--on-accent);border-color:var(--accent)}
</style></head><body><main>${body}</main></body></html>`,
		{
			status,
			headers: {
				"Content-Type": "text/html; charset=utf-8",
				"Cache-Control": "no-store",
				"X-Frame-Options": "DENY",
				// No form-action: Chrome applies it to the redirect after Allow,
				// which goes to the app (its redirect_uri, already checked).
				"Content-Security-Policy":
					"default-src 'none'; style-src 'unsafe-inline'; frame-ancestors 'none'",
				// Not no-referrer: under that, browsers send `Origin: null` on
				// the Allow post, and the check below can't tell it's ours.
				"Referrer-Policy": "same-origin",
			},
		},
	);
}

function consentPage(r: AuthRequest, query: URLSearchParams): Response {
	let returnTo: string;
	try {
		const u = new URL(r.redirectUri);
		returnTo = u.host || u.protocol;
	} catch {
		returnTo = r.redirectUri;
	}
	const hidden = [...query.entries()]
		.map(([k, v]) => `<input type="hidden" name="${esc(k)}" value="${esc(v)}">`)
		.join("");
	return page(`
<h1>Connect “${esc(r.client.name)}” to Tools?</h1>
<p>It will be able to:</p>
<ul>
<li>search and read your saved links, and save new ones</li>
<li>see your drops, and send text to Drop (your phone gets a notification)</li>
</ul>
<p class="muted">It can't delete or pin anything, or change settings. You'll go back to <code>${esc(returnTo)}</code>. You can disconnect it any time in Settings.</p>
<form method="post" action="/oauth/authorize">${hidden}
<div class="row">
<button type="submit" name="decision" value="deny">Cancel</button>
<button type="submit" name="decision" value="allow" class="primary">Allow</button>
</div></form>`);
}

/**
 * Whether the Allow post came from another site. Origin when the browser
 * gives a real one; when it says "null" (privacy settings), Sec-Fetch-Site.
 */
export function crossSite(req: Request, origin: string): boolean {
	const from = req.headers.get("origin");
	if (from && from !== "null") return from !== origin;
	const site = req.headers.get("sec-fetch-site");
	return site !== null && site !== "same-origin" && site !== "none";
}

function redirect(to: string): Response {
	return new Response(null, {
		status: 302,
		headers: { Location: to, "Cache-Control": "no-store" },
	});
}

async function authorize(req: Request, origin: string): Promise<Response> {
	if (req.method === "GET") {
		const query = new URL(req.url).searchParams;
		const r = checkAuthRequest(Object.fromEntries(query), origin);
		if ("page" in r)
			return page(`<h1>Can't connect</h1><p>${esc(r.page)}</p>`, 400);
		if ("redirect" in r) return redirect(r.redirect);
		return consentPage(r.ok, query);
	}
	if (req.method !== "POST") return json({ error: "Method not allowed." }, 405);

	// The session cookie is SameSite=Lax, so a cross-site form can't carry
	// it here anyway; this makes it explicit.
	if (crossSite(req, origin))
		return page(
			"<h1>Can't connect</h1><p>That request came from another site.</p>",
			403,
		);

	const p = await params(req);
	const r = checkAuthRequest(p, origin);
	if ("page" in r)
		return page(`<h1>Can't connect</h1><p>${esc(r.page)}</p>`, 400);
	if ("redirect" in r) return redirect(r.redirect);
	const { client, redirectUri, state, codeChallenge } = r.ok;
	if (p.decision !== "allow") {
		log.info("OAUTH_DENIED", { client: client.name });
		return redirect(
			withParams(redirectUri, {
				error: "access_denied",
				error_description: "The request was declined.",
				state,
				iss: origin,
			}),
		);
	}
	const code = createCode({
		clientId: client.id,
		redirectUri,
		codeChallenge,
	});
	log.info("OAUTH_APPROVED", { client: client.name });
	return redirect(withParams(redirectUri, { code, state, iss: origin }));
}

/** client_id from `Authorization: Basic`, for clients that send it there. */
function basicClientId(req: Request): string | undefined {
	const h = req.headers.get("authorization") ?? "";
	if (!h.startsWith("Basic ")) return undefined;
	try {
		const id = Buffer.from(h.slice(6), "base64").toString("utf8").split(":")[0];
		return id ? decodeURIComponent(id) : undefined;
	} catch {
		return undefined;
	}
}

// ---------------------------------------------------------------- route

async function route(req: Request): Promise<Response> {
	const path = new URL(req.url).pathname.replace(/\/$/, "");
	const origin = publicOrigin(req);
	if (req.method === "OPTIONS")
		return new Response(null, { status: 204, headers: CORS });

	if (
		path === "/.well-known/oauth-protected-resource" ||
		path === "/.well-known/oauth-protected-resource/mcp"
	)
		return json(resourceMetadata(origin));
	if (path === "/.well-known/oauth-authorization-server")
		return json(serverMetadata(origin));

	if (path === "/oauth/authorize") return authorize(req, origin);

	if (req.method !== "POST") return json({ error: "Not found." }, 404);

	if (path === "/oauth/register") {
		const c = registerClient(await params(req));
		log.info("OAUTH_CLIENT_REGISTERED", { client: c.name });
		return json(
			{
				client_id: c.id,
				client_id_issued_at: Math.floor(Date.parse(c.createdAt) / 1000),
				client_name: c.name,
				redirect_uris: c.redirectUris,
				token_endpoint_auth_method: "none",
				grant_types: ["authorization_code", "refresh_token"],
				response_types: ["code"],
				scope: SCOPE,
			},
			201,
		);
	}

	if (path === "/oauth/token") {
		const p = await params(req);
		p.client_id ??= basicClientId(req);
		if (p.grant_type === "authorization_code")
			return json(
				exchangeCode({
					code: p.code,
					clientId: p.client_id,
					redirectUri: p.redirect_uri,
					codeVerifier: p.code_verifier,
				}),
			);
		if (p.grant_type === "refresh_token")
			return json(
				refresh({ refreshToken: p.refresh_token, clientId: p.client_id }),
			);
		throw new OAuthError(
			"unsupported_grant_type",
			"Use authorization_code or refresh_token.",
		);
	}

	if (path === "/oauth/revoke") {
		revokeToken((await params(req)).token);
		return json({});
	}

	return json({ error: "Not found." }, 404);
}

export default defineEventHandler(async (event) => {
	const req = event.req as Request;
	try {
		return await route(req);
	} catch (error) {
		if (error instanceof OAuthError) return oauthError(error);
		log.error("OAUTH_FAILED", { path: new URL(req.url).pathname }, error);
		return json({ error: "server_error" }, 500);
	}
});
