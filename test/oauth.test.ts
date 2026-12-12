import assert from "node:assert/strict";
import { createHash, randomBytes } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, test } from "node:test";
import type { TokenSet } from "../src/server/oauth/store.ts";

const work = mkdtempSync(join(tmpdir(), "tools-oauth-"));
process.env.TOOLS_DATA_DIR = join(work, "data");
process.env.TOOLS_SETUP_CODE = "correct horse battery staple";
process.env.TOOLS_ORIGIN = "https://tools.test";

const { closeDb } = await import("../src/server/db/index.ts");
const auth = await import("../src/server/auth/store.ts");
const oauth = await import("../src/server/oauth/store.ts");
const drop = await import("../src/server/drop/store.ts");
const { handleMcp } = await import("../src/server/mcp/handler.ts");
type Handler = (e: { req: Request }) => unknown;
const gate = (await import("../src/server/authHandler.ts"))
	.default as unknown as Handler;
const oauthHandler = (await import("../src/server/oauth/handler.ts"))
	.default as unknown as Handler;

after(() => {
	closeDb();
	rmSync(work, { recursive: true, force: true });
});

const O = "https://tools.test";
const REDIRECT = "https://claude.ai/api/mcp/auth_callback";
const { token: session } = auth.createSession("test");
const cookie = `${auth.SESSION_COOKIE}=${session}`;

/** The gate, then the handler, like Nitro runs them. */
async function hit(
	path: string,
	init: RequestInit & { signedIn?: boolean } = {},
): Promise<Response> {
	const headers = new Headers(init.headers);
	if (init.signedIn) headers.set("cookie", cookie);
	const req = new Request(O + path, { ...init, headers });
	const blocked = (await gate({ req })) as Response | undefined;
	if (blocked) return blocked;
	return (await oauthHandler({ req })) as Response;
}

const form = (o: Record<string, string>) => ({
	method: "POST",
	headers: { "Content-Type": "application/x-www-form-urlencoded" },
	body: new URLSearchParams(o).toString(),
});

function pkce() {
	const verifier = randomBytes(32).toString("base64url");
	const challenge = createHash("sha256").update(verifier).digest("base64url");
	return { verifier, challenge };
}

async function register(name = "Claude", redirect_uris = [REDIRECT]) {
	const res = await hit("/oauth/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({ client_name: name, redirect_uris }),
	});
	return { res, body: (await res.json()) as Record<string, string> };
}

function authorizeQuery(clientId: string, challenge: string, extra = {}) {
	return new URLSearchParams({
		response_type: "code",
		client_id: clientId,
		redirect_uri: REDIRECT,
		code_challenge: challenge,
		code_challenge_method: "S256",
		state: "xyz",
		resource: `${O}/mcp`,
		...extra,
	});
}

/** Register, approve, exchange: a working token set. */
async function connect(name = "Claude") {
	const { body: client } = await register(name);
	const { verifier, challenge } = pkce();
	const q = authorizeQuery(client.client_id, challenge);
	const res = await hit("/oauth/authorize", {
		...form({ ...Object.fromEntries(q), decision: "allow" }),
		signedIn: true,
	});
	assert.equal(res.status, 302);
	const code =
		new URL(res.headers.get("location") ?? "").searchParams.get("code") ?? "";
	const tok = await hit(
		"/oauth/token",
		form({
			grant_type: "authorization_code",
			code,
			client_id: client.client_id,
			redirect_uri: REDIRECT,
			code_verifier: verifier,
		}),
	);
	assert.equal(tok.status, 200);
	return { client, tokens: (await tok.json()) as TokenSet };
}

const mcpAs = (token: string) =>
	new Request(`${O}/mcp`, {
		method: "POST",
		headers: {
			"Content-Type": "application/json",
			Accept: "application/json, text/event-stream",
			Authorization: `Bearer ${token}`,
		},
		body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "ping" }),
	});

test("discovery: /mcp 401 points at metadata that points at the endpoints", async () => {
	const res = (await gate({ req: mcpAs("nope") })) as Response;
	assert.equal(res.status, 401);
	const challenge = res.headers.get("www-authenticate") ?? "";
	assert.match(
		challenge,
		/resource_metadata="https:\/\/tools\.test\/\.well-known\/oauth-protected-resource\/mcp"/,
	);

	const prm = await (
		await hit("/.well-known/oauth-protected-resource/mcp")
	).json();
	assert.equal(prm.resource, `${O}/mcp`);
	assert.deepEqual(prm.authorization_servers, [O]);

	const as = await (
		await hit("/.well-known/oauth-authorization-server")
	).json();
	assert.equal(as.issuer, O);
	assert.equal(as.registration_endpoint, `${O}/oauth/register`);
	assert.deepEqual(as.code_challenge_methods_supported, ["S256"]);
});

test("registration takes https, loopback and app schemes only", async () => {
	const ok = await register("Claude", [
		REDIRECT,
		"http://127.0.0.1:33418/cb",
		"com.example.app:/cb",
	]);
	assert.equal(ok.res.status, 201);
	assert.match(ok.body.client_id, /^tc_/);
	for (const bad of [
		"http://evil.example/cb",
		"javascript:alert(1)",
		"https://a.example/cb#frag",
	]) {
		const r = await register("x", [bad]);
		assert.equal(r.res.status, 400, bad);
		assert.equal(r.body.error, "invalid_redirect_uri");
	}
});

test("a client asking for a secret is registered as public", async () => {
	const res = await hit("/oauth/register", {
		method: "POST",
		headers: { "Content-Type": "application/json" },
		body: JSON.stringify({
			redirect_uris: [REDIRECT],
			token_endpoint_auth_method: "client_secret_post",
		}),
	});
	assert.equal(res.status, 201);
	const body = await res.json();
	assert.equal(body.token_endpoint_auth_method, "none");
	assert.equal(body.client_secret, undefined);
});

test("consent needs a signed-in browser and shows the app safely", async () => {
	const { body: client } = await register("<img src=x onerror=alert(1)>");
	const q = authorizeQuery(client.client_id, pkce().challenge);

	const out = await hit(`/oauth/authorize?${q}`, {
		headers: { Accept: "text/html" },
	});
	assert.equal(out.status, 302);
	assert.match(
		out.headers.get("location") ?? "",
		/^\/login\?next=%2Foauth%2Fauthorize/,
	);

	const page = await hit(`/oauth/authorize?${q}`, {
		headers: { Accept: "text/html" },
		signedIn: true,
	});
	assert.equal(page.status, 200);
	const html = await page.text();
	assert.ok(!html.includes("<img"), "the name is escaped");
	assert.match(html, /&#60;img/);
	assert.equal(page.headers.get("x-frame-options"), "DENY");
});

test("a bad client or redirect_uri is shown, never redirected to", async () => {
	const { body: client } = await register();
	const { challenge } = pkce();
	const unknown = await hit(
		`/oauth/authorize?${authorizeQuery("tc_nope", challenge)}`,
		{ signedIn: true },
	);
	assert.equal(unknown.status, 400);
	const elsewhere = await hit(
		`/oauth/authorize?${authorizeQuery(client.client_id, challenge, { redirect_uri: "https://evil.example/cb" })}`,
		{ signedIn: true },
	);
	assert.equal(elsewhere.status, 400);
	assert.equal(elsewhere.headers.get("location"), null);

	const noPkce = await hit(
		`/oauth/authorize?${authorizeQuery(client.client_id, challenge, { code_challenge_method: "plain" })}`,
		{ signedIn: true },
	);
	assert.equal(noPkce.status, 302);
	assert.match(noPkce.headers.get("location") ?? "", /error=invalid_request/);
});

test("deny, and cross-site posts, don't produce a code", async () => {
	const { body: client } = await register();
	const q = Object.fromEntries(
		authorizeQuery(client.client_id, pkce().challenge),
	);
	const denied = await hit("/oauth/authorize", {
		...form({ ...q, decision: "deny" }),
		signedIn: true,
	});
	const loc = new URL(denied.headers.get("location") ?? "");
	assert.equal(loc.searchParams.get("error"), "access_denied");
	assert.equal(loc.searchParams.get("state"), "xyz");

	const f = form({ ...q, decision: "allow" });
	const cross = await hit("/oauth/authorize", {
		...f,
		headers: { ...f.headers, Origin: "https://evil.example" },
		signedIn: true,
	});
	assert.equal(cross.status, 403);

	// Browsers may say Origin: null for our own form; Sec-Fetch-Site decides.
	const nullSame = await hit("/oauth/authorize", {
		...f,
		headers: { ...f.headers, Origin: "null", "Sec-Fetch-Site": "same-origin" },
		signedIn: true,
	});
	assert.equal(nullSame.status, 302);
	assert.match(nullSame.headers.get("location") ?? "", /code=/);
	const nullCross = await hit("/oauth/authorize", {
		...f,
		headers: { ...f.headers, Origin: "null", "Sec-Fetch-Site": "cross-site" },
		signedIn: true,
	});
	assert.equal(nullCross.status, 403);
	const sameOrigin = await hit("/oauth/authorize", {
		...f,
		headers: { ...f.headers, Origin: O },
		signedIn: true,
	});
	assert.equal(sameOrigin.status, 302);

	const signedOut = await hit(
		"/oauth/authorize",
		form({ ...q, decision: "allow" }),
	);
	assert.equal(signedOut.status, 401);
});

test("code exchange: PKCE checked, single use", async () => {
	const { body: client } = await register();
	const { verifier, challenge } = pkce();
	const q = authorizeQuery(client.client_id, challenge);
	const res = await hit("/oauth/authorize", {
		...form({ ...Object.fromEntries(q), decision: "allow" }),
		signedIn: true,
	});
	const loc = new URL(res.headers.get("location") ?? "");
	assert.equal(loc.origin + loc.pathname, REDIRECT);
	assert.equal(loc.searchParams.get("state"), "xyz");
	assert.equal(loc.searchParams.get("iss"), O);
	const code = loc.searchParams.get("code") ?? "";
	const exchange = (v: string) =>
		hit(
			"/oauth/token",
			form({
				grant_type: "authorization_code",
				code,
				client_id: client.client_id,
				redirect_uri: REDIRECT,
				code_verifier: v,
			}),
		);
	const wrong = await exchange(pkce().verifier);
	assert.equal(wrong.status, 400);
	assert.equal((await wrong.json()).error, "invalid_grant");
	// The failed attempt used the code up.
	assert.equal((await exchange(verifier)).status, 400);
});

test("access tokens open /mcp only, as the app's device", async () => {
	const { tokens } = await connect("Claude");
	assert.match(tokens.access_token, /^to_/);
	assert.equal(tokens.token_type, "Bearer");

	assert.equal(await gate({ req: mcpAs(tokens.access_token) }), undefined);
	const api = (await gate({
		req: new Request(`${O}/api/items`, {
			headers: { Authorization: `Bearer ${tokens.access_token}` },
		}),
	})) as Response;
	assert.equal(api.status, 401, "not a way into /api/");

	const res = await handleMcp(
		new Request(`${O}/mcp`, {
			method: "POST",
			headers: {
				"Content-Type": "application/json",
				Accept: "application/json, text/event-stream",
				Authorization: `Bearer ${tokens.access_token}`,
			},
			body: JSON.stringify({
				jsonrpc: "2.0",
				id: 1,
				method: "tools/call",
				params: { name: "drop_send_text", arguments: { text: "via oauth" } },
			}),
		}),
	);
	const body = await res.json();
	const id = JSON.parse(body.result.content[0].text).id;
	assert.equal(drop.getItem(id)?.device, "Claude");
});

test("refresh rotates tokens; revoking disconnects", async () => {
	const { client, tokens } = await connect("Claude Desktop");
	const r1 = await hit(
		"/oauth/token",
		form({
			grant_type: "refresh_token",
			refresh_token: tokens.refresh_token,
			client_id: client.client_id,
		}),
	);
	assert.equal(r1.status, 200);
	const fresh = (await r1.json()) as TokenSet;
	assert.notEqual(fresh.access_token, tokens.access_token);
	assert.equal(
		oauth.oauthTokenDevice(tokens.access_token),
		null,
		"old access token is dead",
	);
	assert.equal(oauth.oauthTokenDevice(fresh.access_token), "Claude Desktop");

	// A racing refresh with the old token still works, briefly.
	const race = await hit(
		"/oauth/token",
		form({ grant_type: "refresh_token", refresh_token: tokens.refresh_token }),
	);
	assert.equal(race.status, 200);
	const latest = (await race.json()) as TokenSet;

	const grant = oauth.listGrants().find((g) => g.name === "Claude Desktop");
	assert.ok(grant);
	oauth.revokeGrant(grant.id);
	assert.equal(oauth.oauthTokenDevice(latest.access_token), null);
	const after = await hit(
		"/oauth/token",
		form({ grant_type: "refresh_token", refresh_token: latest.refresh_token }),
	);
	assert.equal(after.status, 400);
});

test("RFC 7009 revoke ends the grant", async () => {
	const { tokens } = await connect("Revoke me");
	const res = await hit("/oauth/revoke", form({ token: tokens.refresh_token }));
	assert.equal(res.status, 200);
	assert.equal(oauth.oauthTokenDevice(tokens.access_token), null);
});

test("pruning forgets unapproved clients after a day", async () => {
	const { body: client } = await register("Never approved");
	oauth.pruneOAuth(Date.now() + 2 * 86_400_000);
	assert.equal(oauth.getClient(client.client_id), null);
});
