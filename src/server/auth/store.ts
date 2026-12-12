/**
 * Passkeys, sessions and one-time codes. Dependency-free on purpose: the
 * maintenance CLI imports this (`passkeys list|reset`) and runs with no
 * node_modules. The WebAuthn ceremony itself lives in handlers.ts.
 *
 * Auth is on when TOOLS_SETUP_CODE is set (TOOLS_AUTH_PASSWORD is accepted
 * for older configs). That code is only ever used to register the first
 * passkey, or after a reset; once a passkey exists, sign-in is passkey-only.
 */

import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { deleteSetting, getDb, getSetting, setSetting } from "../db/index.ts";
import { oauthTokenDevice } from "../oauth/store.ts";

export const SESSION_COOKIE = "tools_session";
export const SESSION_DAYS = 30;
const LINK_CODE_MINUTES = 10;

export function setupCode(): string | undefined {
	return (
		(process.env.TOOLS_SETUP_CODE ?? process.env.TOOLS_AUTH_PASSWORD)?.trim() ||
		undefined
	);
}

/** This app's origin: TOOLS_ORIGIN when set (production), else the request's own. */
export function publicOrigin(req: Request): string {
	const configured = process.env.TOOLS_ORIGIN?.trim().replace(/\/$/, "");
	if (configured) return new URL(configured).origin;
	const url = new URL(req.url);
	const proto =
		req.headers.get("x-forwarded-proto") ?? url.protocol.replace(":", "");
	const host =
		req.headers.get("x-forwarded-host") ?? req.headers.get("host") ?? url.host;
	return `${proto}://${host}`;
}

export function authEnabled(): boolean {
	return Boolean(setupCode());
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

/** Constant-time compare via fixed-length digests, so length leaks nothing. */
export function safeEqual(a: string, b: string): boolean {
	return timingSafeEqual(
		Buffer.from(sha256(a), "hex"),
		Buffer.from(sha256(b), "hex"),
	);
}

// ---------------------------------------------------------------- passkeys

export interface StoredPasskey {
	id: string;
	publicKey: Uint8Array;
	counter: number;
	transports: string[];
	name: string;
	backedUp: boolean;
	createdAt: string;
	lastUsedAt: string | null;
}

interface PasskeyRow {
	id: string;
	public_key: Uint8Array;
	counter: number;
	transports: string | null;
	name: string;
	backed_up: number;
	created_at: string;
	last_used_at: string | null;
}

const toPasskey = (r: PasskeyRow): StoredPasskey => ({
	id: r.id,
	publicKey: new Uint8Array(r.public_key),
	counter: r.counter,
	transports: r.transports ? (JSON.parse(r.transports) as string[]) : [],
	name: r.name,
	backedUp: Boolean(r.backed_up),
	createdAt: r.created_at,
	lastUsedAt: r.last_used_at,
});

export function listPasskeys(): StoredPasskey[] {
	return (
		getDb()
			.prepare("SELECT * FROM passkey ORDER BY created_at")
			.all() as unknown as PasskeyRow[]
	).map(toPasskey);
}

export function hasPasskeys(): boolean {
	return (
		(
			getDb().prepare("SELECT COUNT(*) AS n FROM passkey").get() as {
				n: number;
			}
		).n > 0
	);
}

export function getPasskey(id: string): StoredPasskey | null {
	const row = getDb().prepare("SELECT * FROM passkey WHERE id = ?").get(id) as
		| PasskeyRow
		| undefined;
	return row ? toPasskey(row) : null;
}

export function savePasskey(
	p: Omit<StoredPasskey, "createdAt" | "lastUsedAt">,
): void {
	getDb()
		.prepare(
			`INSERT INTO passkey (id, public_key, counter, transports, name, backed_up, created_at)
			 VALUES (?, ?, ?, ?, ?, ?, ?)`,
		)
		.run(
			p.id,
			p.publicKey,
			p.counter,
			JSON.stringify(p.transports),
			p.name,
			p.backedUp ? 1 : 0,
			new Date().toISOString(),
		);
}

export function markPasskeyUsed(id: string, counter: number): void {
	getDb()
		.prepare("UPDATE passkey SET counter = ?, last_used_at = ? WHERE id = ?")
		.run(counter, new Date().toISOString(), id);
}

export function removePasskey(id: string): void {
	getDb().prepare("DELETE FROM passkey WHERE id = ?").run(id);
}

/** Recovery: forget every passkey and session; the setup code works again. */
export function resetAuth(): { passkeys: number; sessions: number } {
	const db = getDb();
	const passkeys = Number(db.prepare("DELETE FROM passkey").run().changes);
	const sessions = Number(db.prepare("DELETE FROM session").run().changes);
	deleteSetting("auth.link_code");
	return { passkeys, sessions };
}

// ---------------------------------------------------------------- sessions

export function createSession(userAgent: string | null): {
	token: string;
	maxAge: number;
} {
	const token = randomBytes(32).toString("base64url");
	const now = new Date();
	const expires = new Date(now.getTime() + SESSION_DAYS * 86_400_000);
	getDb()
		.prepare(
			"INSERT INTO session (token_hash, created_at, expires_at, last_seen_at, user_agent) VALUES (?, ?, ?, ?, ?)",
		)
		.run(
			sha256(token),
			now.toISOString(),
			expires.toISOString(),
			now.toISOString(),
			userAgent?.slice(0, 200) ?? null,
		);
	return { token, maxAge: SESSION_DAYS * 86_400 };
}

export function validSession(token: string | undefined): boolean {
	if (!token) return false;
	const db = getDb();
	const hash = sha256(token);
	const row = db
		.prepare(
			"SELECT expires_at, last_seen_at FROM session WHERE token_hash = ?",
		)
		.get(hash) as { expires_at: string; last_seen_at: string } | undefined;
	if (!row) return false;
	if (Date.parse(row.expires_at) < Date.now()) {
		db.prepare("DELETE FROM session WHERE token_hash = ?").run(hash);
		return false;
	}
	// Touch at most hourly; this runs on every request.
	if (Date.now() - Date.parse(row.last_seen_at) > 3_600_000) {
		db.prepare("UPDATE session SET last_seen_at = ? WHERE token_hash = ?").run(
			new Date().toISOString(),
			hash,
		);
	}
	return true;
}

export function endSession(token: string | undefined): void {
	if (token)
		getDb()
			.prepare("DELETE FROM session WHERE token_hash = ?")
			.run(sha256(token));
}

export function readCookie(
	header: string | null,
	name: string,
): string | undefined {
	for (const part of (header ?? "").split(";")) {
		const [k, ...v] = part.trim().split("=");
		if (k === name) return decodeURIComponent(v.join("="));
	}
	return undefined;
}

export function sessionCookie(
	token: string,
	maxAge: number,
	secure: boolean,
): string {
	return `${SESSION_COOKIE}=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;
}

export function clearedCookie(secure: boolean): string {
	return `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`;
}

// ------------------------------------------------- one-time device link code

/** A short code, made on a signed-in device, that lets another device add a passkey. */
export function createLinkCode(): { code: string; expiresAt: string } {
	// 8 chars from an unambiguous alphabet, shown as XXXX-XXXX.
	const alphabet = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
	const bytes = randomBytes(8);
	const raw = Array.from(bytes, (b) => alphabet[b % alphabet.length]).join("");
	const expiresAt = new Date(
		Date.now() + LINK_CODE_MINUTES * 60_000,
	).toISOString();
	setSetting("auth.link_code", { hash: sha256(raw), expiresAt });
	return { code: `${raw.slice(0, 4)}-${raw.slice(4)}`, expiresAt };
}

/** Checks (without consuming) a link code. */
export function linkCodeValid(code: string): boolean {
	const stored = getSetting<{ hash: string; expiresAt: string }>(
		"auth.link_code",
	);
	if (!stored || Date.parse(stored.expiresAt) < Date.now()) return false;
	const normalized = code.toUpperCase().replace(/[^A-Z0-9]/g, "");
	return timingSafeEqual(
		Buffer.from(sha256(normalized), "hex"),
		Buffer.from(stored.hash, "hex"),
	);
}

export function consumeLinkCode(): void {
	deleteSetting("auth.link_code");
}

// ------------------------------------------------------- CLI bearer tokens

export interface ApiToken {
	id: number;
	name: string;
	device: string;
	createdAt: string;
	lastUsedAt: string | null;
}

/** Make a token for the CLI. The plain token is returned once and never stored. */
export function createApiToken(
	name: string,
	device: string,
): { token: string; id: number } {
	const token = `tl_${randomBytes(24).toString("base64url")}`;
	const r = getDb()
		.prepare(
			"INSERT INTO api_token (token_hash, name, device, created_at) VALUES (?, ?, ?, ?)",
		)
		.run(
			sha256(token),
			name.slice(0, 60),
			device.slice(0, 30),
			new Date().toISOString(),
		);
	return { token, id: Number(r.lastInsertRowid) };
}

export function listApiTokens(): ApiToken[] {
	return (
		getDb()
			.prepare(
				"SELECT id, name, device, created_at, last_used_at FROM api_token ORDER BY id",
			)
			.all() as {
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

export function revokeApiToken(id: number): void {
	getDb().prepare("DELETE FROM api_token WHERE id = ?").run(id);
}

/** The token's device name when the token is valid, else null. */
export function apiTokenDevice(token: string | undefined): string | null {
	if (!token?.startsWith("tl_")) return null;
	const db = getDb();
	const hash = sha256(token);
	const row = db
		.prepare("SELECT device, last_used_at FROM api_token WHERE token_hash = ?")
		.get(hash) as { device: string; last_used_at: string | null } | undefined;
	if (!row) return null;
	if (!row.last_used_at || Date.now() - Date.parse(row.last_used_at) > 600_000)
		db.prepare(
			"UPDATE api_token SET last_used_at = ? WHERE token_hash = ?",
		).run(new Date().toISOString(), hash);
	return row.device;
}

export function bearer(req: Request): string | undefined {
	const h = req.headers.get("authorization") ?? "";
	return h.startsWith("Bearer ") ? h.slice(7).trim() : undefined;
}

/** A coarse device name from a user agent: what a drop says it came from. */
export function deviceFromUA(ua: string | null): string {
	if (!ua) return "Unknown";
	if (/iPhone/.test(ua)) return "iPhone";
	if (/iPad/.test(ua)) return "iPad";
	if (/Android/.test(ua)) return "Android";
	if (/Macintosh/.test(ua)) return "Mac";
	if (/Windows/.test(ua)) return "Windows";
	if (/Linux/.test(ua)) return "Linux";
	return "Unknown";
}

/**
 * Who is calling: the CLI token's or OAuth app's device, or the browser's
 * from its user agent. Callers have already passed the sign-in gate.
 */
export function callerDevice(req: Request): string {
	const token = bearer(req);
	return (
		apiTokenDevice(token) ??
		oauthTokenDevice(token) ??
		deviceFromUA(req.headers.get("user-agent"))
	);
}
