/**
 * OAuth 2.1 for MCP clients: dynamic client registration, authorization
 * codes with PKCE (S256 only), and access/refresh tokens.
 *
 * One user, so there is no user table: a grant is "the signed-in person
 * approved this client". Access tokens (to_...) open /mcp and nothing else;
 * CLI tokens (tl_...) stay the way into /api/.
 *
 * Dependency-free like auth/store.ts: node builtins and the db only.
 */

import { createHash, randomBytes } from "node:crypto";
import { getDb } from "../db/index.ts";

export const ACCESS_SECONDS = 3600;
export const REFRESH_DAYS = 60;
const CODE_SECONDS = 300;
/** A rotated-out refresh token still works this long (racing refreshes). */
const REFRESH_GRACE_MS = 120_000;
/** Registered clients nobody approved are forgotten after this. */
const UNUSED_CLIENT_MS = 86_400_000;
const MAX_REDIRECT_URIS = 10;

export const SCOPE = "mcp";

/** For the gate's 401 on /mcp: where a client finds out how to sign in. */
export function mcpChallenge(origin: string): string {
	return `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource/mcp", scope="${SCOPE}"`;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");
const token = (prefix: string) =>
	`${prefix}${randomBytes(32).toString("base64url")}`;
const iso = (ms: number) => new Date(ms).toISOString();

export class OAuthError extends Error {
	readonly code: string;
	readonly status: number;
	constructor(code: string, description: string, status = 400) {
		super(description);
		this.code = code;
		this.status = status;
	}
}

// ---------------------------------------------------------------- clients

export interface OAuthClient {
	id: string;
	name: string;
	redirectUris: string[];
	createdAt: string;
}

const BLOCKED_SCHEMES = new Set([
	"javascript:",
	"data:",
	"vbscript:",
	"file:",
	"blob:",
]);

export function isLoopback(u: URL): boolean {
	return (
		u.protocol === "http:" &&
		(u.hostname === "localhost" ||
			u.hostname === "127.0.0.1" ||
			u.hostname === "[::1]")
	);
}

/** https anywhere, http only on loopback, or a native app's own scheme. */
export function validRedirectUri(raw: unknown): raw is string {
	if (typeof raw !== "string" || raw.length > 500) return false;
	let u: URL;
	try {
		u = new URL(raw);
	} catch {
		return false;
	}
	if (u.hash || BLOCKED_SCHEMES.has(u.protocol)) return false;
	if (u.protocol === "https:") return true;
	if (u.protocol === "http:") return isLoopback(u);
	// Private-use schemes look like com.example.app: (RFC 8252 7.1).
	return /^[a-z][a-z0-9+.-]*:$/.test(u.protocol);
}

export function registerClient(input: {
	client_name?: unknown;
	redirect_uris?: unknown;
	token_endpoint_auth_method?: unknown;
	grant_types?: unknown;
	response_types?: unknown;
}): OAuthClient {
	const uris = input.redirect_uris;
	if (
		!Array.isArray(uris) ||
		uris.length === 0 ||
		uris.length > MAX_REDIRECT_URIS ||
		!uris.every(validRedirectUri)
	)
		throw new OAuthError(
			"invalid_redirect_uri",
			"redirect_uris must be https URLs, loopback http URLs or an app's own scheme.",
		);
	// Whatever auth method the client asks for, it's registered as public
	// ("none"); RFC 7591 lets the server say what it actually supports, and
	// the reply does. A secret it sends anyway is ignored: PKCE protects the code.
	const name =
		typeof input.client_name === "string" && input.client_name.trim()
			? input.client_name.trim().slice(0, 80)
			: "An app";

	pruneOAuth();
	const client: OAuthClient = {
		id: `tc_${randomBytes(16).toString("base64url")}`,
		name,
		redirectUris: uris as string[],
		createdAt: iso(Date.now()),
	};
	getDb()
		.prepare(
			"INSERT INTO oauth_client (id, name, redirect_uris, created_at) VALUES (?, ?, ?, ?)",
		)
		.run(
			client.id,
			client.name,
			JSON.stringify(client.redirectUris),
			client.createdAt,
		);
	return client;
}

export function getClient(id: unknown): OAuthClient | null {
	if (typeof id !== "string" || !id) return null;
	const r = getDb()
		.prepare(
			"SELECT id, name, redirect_uris, created_at FROM oauth_client WHERE id = ?",
		)
		.get(id) as
		| { id: string; name: string; redirect_uris: string; created_at: string }
		| undefined;
	return r
		? {
				id: r.id,
				name: r.name,
				redirectUris: JSON.parse(r.redirect_uris) as string[],
				createdAt: r.created_at,
			}
		: null;
}

/**
 * Exact match, except a loopback redirect may use any port (RFC 8252 7.3):
 * native apps pick a free one each time.
 */
export function redirectAllowed(client: OAuthClient, raw: unknown): boolean {
	if (typeof raw !== "string") return false;
	if (client.redirectUris.includes(raw)) return true;
	let u: URL;
	try {
		u = new URL(raw);
	} catch {
		return false;
	}
	if (!isLoopback(u)) return false;
	return client.redirectUris.some((r) => {
		const v = new URL(r);
		return (
			isLoopback(v) &&
			v.hostname === u.hostname &&
			v.pathname === u.pathname &&
			v.search === u.search
		);
	});
}

/** What drops from this client say they came from. */
export function deviceFor(client: OAuthClient): string {
	const n = client.name.replace(/[^\p{L}\p{N} ._-]/gu, "").trim();
	return (n || "App").slice(0, 30);
}

// ------------------------------------------------------------------ codes

export function createCode(c: {
	clientId: string;
	redirectUri: string;
	codeChallenge: string;
}): string {
	const code = token("toc_");
	getDb()
		.prepare(
			"INSERT INTO oauth_code (code_hash, client_id, redirect_uri, code_challenge, expires_at) VALUES (?, ?, ?, ?, ?)",
		)
		.run(
			sha256(code),
			c.clientId,
			c.redirectUri,
			c.codeChallenge,
			iso(Date.now() + CODE_SECONDS * 1000),
		);
	return code;
}

export const PKCE_CHALLENGE = /^[A-Za-z0-9_-]{43}$/;
const PKCE_VERIFIER = /^[A-Za-z0-9._~-]{43,128}$/;

export function s256(verifier: string): string {
	return createHash("sha256").update(verifier).digest("base64url");
}

export interface TokenSet {
	access_token: string;
	token_type: "Bearer";
	expires_in: number;
	refresh_token: string;
	scope: string;
}

function newTokens(): { access: string; refresh: string; set: TokenSet } {
	const access = token("to_");
	const refresh = token("tr_");
	return {
		access,
		refresh,
		set: {
			access_token: access,
			token_type: "Bearer",
			expires_in: ACCESS_SECONDS,
			refresh_token: refresh,
			scope: SCOPE,
		},
	};
}

/** Trade a code for tokens. Codes work once; a reused code is refused. */
export function exchangeCode(p: {
	code: unknown;
	clientId: unknown;
	redirectUri: unknown;
	codeVerifier: unknown;
}): TokenSet {
	if (typeof p.code !== "string" || typeof p.codeVerifier !== "string")
		throw new OAuthError(
			"invalid_request",
			"code and code_verifier are required.",
		);
	if (!PKCE_VERIFIER.test(p.codeVerifier))
		throw new OAuthError("invalid_grant", "Bad code_verifier.");
	const db = getDb();
	const hash = sha256(p.code);
	const row = db
		.prepare(
			"SELECT client_id, redirect_uri, code_challenge, expires_at FROM oauth_code WHERE code_hash = ?",
		)
		.get(hash) as
		| {
				client_id: string;
				redirect_uri: string;
				code_challenge: string;
				expires_at: string;
		  }
		| undefined;
	// Single use, whatever happens next.
	db.prepare("DELETE FROM oauth_code WHERE code_hash = ?").run(hash);
	if (!row || Date.parse(row.expires_at) < Date.now())
		throw new OAuthError("invalid_grant", "The code is invalid or expired.");
	if (row.client_id !== p.clientId)
		throw new OAuthError(
			"invalid_grant",
			"The code belongs to another client.",
		);
	if (row.redirect_uri !== p.redirectUri)
		throw new OAuthError("invalid_grant", "redirect_uri doesn't match.");
	if (s256(p.codeVerifier) !== row.code_challenge)
		throw new OAuthError("invalid_grant", "code_verifier doesn't match.");

	const client = getClient(row.client_id);
	if (!client) throw new OAuthError("invalid_grant", "Unknown client.");
	const t = newTokens();
	const now = Date.now();
	db.prepare(
		`INSERT INTO oauth_grant (client_id, device, access_hash, access_expires_at, refresh_hash, refresh_expires_at, created_at)
		 VALUES (?, ?, ?, ?, ?, ?, ?)`,
	).run(
		client.id,
		deviceFor(client),
		sha256(t.access),
		iso(now + ACCESS_SECONDS * 1000),
		sha256(t.refresh),
		iso(now + REFRESH_DAYS * 86_400_000),
		iso(now),
	);
	return t.set;
}

interface GrantRow {
	id: number;
	client_id: string;
	refresh_hash: string;
	prev_refresh_hash: string | null;
	rotated_at: string | null;
	refresh_expires_at: string;
}

/** New tokens for a refresh token; the old pair stops working (after a grace). */
export function refresh(p: {
	refreshToken: unknown;
	clientId: unknown;
}): TokenSet {
	if (typeof p.refreshToken !== "string")
		throw new OAuthError("invalid_request", "refresh_token is required.");
	const db = getDb();
	const hash = sha256(p.refreshToken);
	let row = db
		.prepare("SELECT * FROM oauth_grant WHERE refresh_hash = ?")
		.get(hash) as GrantRow | undefined;
	if (!row) {
		const prev = db
			.prepare("SELECT * FROM oauth_grant WHERE prev_refresh_hash = ?")
			.get(hash) as GrantRow | undefined;
		if (
			prev?.rotated_at &&
			Date.now() - Date.parse(prev.rotated_at) < REFRESH_GRACE_MS
		)
			row = prev;
	}
	if (!row || Date.parse(row.refresh_expires_at) < Date.now())
		throw new OAuthError(
			"invalid_grant",
			"The refresh token is invalid or expired.",
		);
	if (p.clientId !== undefined && p.clientId !== row.client_id)
		throw new OAuthError(
			"invalid_grant",
			"The token belongs to another client.",
		);

	const t = newTokens();
	const now = Date.now();
	db.prepare(
		`UPDATE oauth_grant SET access_hash = ?, access_expires_at = ?, refresh_hash = ?,
		   prev_refresh_hash = ?, rotated_at = ?, refresh_expires_at = ? WHERE id = ?`,
	).run(
		sha256(t.access),
		iso(now + ACCESS_SECONDS * 1000),
		sha256(t.refresh),
		row.refresh_hash,
		iso(now),
		iso(now + REFRESH_DAYS * 86_400_000),
		row.id,
	);
	return t.set;
}

/** RFC 7009: revoking either token ends the whole grant. */
export function revokeToken(t: unknown): void {
	if (typeof t !== "string") return;
	const h = sha256(t);
	getDb()
		.prepare(
			"DELETE FROM oauth_grant WHERE access_hash = ? OR refresh_hash = ? OR prev_refresh_hash = ?",
		)
		.run(h, h, h);
}

/** The grant's device name when the access token is valid, else null. */
export function oauthTokenDevice(t: string | undefined): string | null {
	if (!t?.startsWith("to_")) return null;
	const db = getDb();
	const hash = sha256(t);
	const row = db
		.prepare(
			"SELECT id, device, access_expires_at, last_used_at FROM oauth_grant WHERE access_hash = ?",
		)
		.get(hash) as
		| {
				id: number;
				device: string;
				access_expires_at: string;
				last_used_at: string | null;
		  }
		| undefined;
	if (!row || Date.parse(row.access_expires_at) < Date.now()) return null;
	if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 600_000)
		db.prepare("UPDATE oauth_grant SET last_used_at = ? WHERE id = ?").run(
			iso(Date.now()),
			row.id,
		);
	return row.device;
}

// -------------------------------------------------------------- settings

export interface OAuthGrant {
	id: number;
	name: string;
	device: string;
	createdAt: string;
	lastUsedAt: string | null;
}

export function listGrants(): OAuthGrant[] {
	return (
		getDb()
			.prepare(
				`SELECT g.id, c.name, g.device, g.created_at, g.last_used_at
				 FROM oauth_grant g JOIN oauth_client c ON c.id = g.client_id
				 WHERE g.refresh_expires_at > ? ORDER BY g.id`,
			)
			.all(iso(Date.now())) as {
			id: number;
			name: string;
			device: string;
			created_at: string;
			last_used_at: string | null;
		}[]
	).map((r) => ({
		id: r.id,
		name: r.name,
		device: r.device,
		createdAt: r.created_at,
		lastUsedAt: r.last_used_at,
	}));
}

export function revokeGrant(id: number): void {
	getDb().prepare("DELETE FROM oauth_grant WHERE id = ?").run(id);
}

/** Expired codes and grants, and clients registered but never approved. */
export function pruneOAuth(now = Date.now()): void {
	const db = getDb();
	db.prepare("DELETE FROM oauth_code WHERE expires_at < ?").run(iso(now));
	db.prepare("DELETE FROM oauth_grant WHERE refresh_expires_at < ?").run(
		iso(now),
	);
	db.prepare(
		`DELETE FROM oauth_client WHERE created_at < ?
		   AND id NOT IN (SELECT client_id FROM oauth_grant)
		   AND id NOT IN (SELECT client_id FROM oauth_code)`,
	).run(iso(now - UNUSED_CLIENT_MS));
}
