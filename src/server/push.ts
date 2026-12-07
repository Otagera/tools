/**
 * Web Push with nothing but node:crypto (copied from Kudi): VAPID (RFC 8292) to identify Tools
 * to the push service, and aes128gcm (RFC 8291) so the push service only
 * ever carries ciphertext. The VAPID key pair is made on first use and kept
 * in the settings table, so there is nothing to configure.
 */

import {
	createCipheriv,
	createECDH,
	createHmac,
	createPrivateKey,
	generateKeyPairSync,
	randomBytes,
	sign,
} from "node:crypto";
import { getDb, getSetting, setSetting } from "./db/index.ts";

const b64u = (b: Buffer) => b.toString("base64url");
const unb64u = (s: string) => Buffer.from(s, "base64url");

interface VapidKeys {
	/** Private key as a JWK (P-256). */
	jwk: { kty: string; crv: string; d: string; x: string; y: string };
	/** Uncompressed public point, base64url: the browser's applicationServerKey. */
	publicKey: string;
}

export function vapidKeys(): VapidKeys {
	const saved = getSetting<VapidKeys>("vapid_keys");
	if (saved) return saved;
	const { privateKey } = generateKeyPairSync("ec", {
		namedCurve: "prime256v1",
	});
	const jwk = privateKey.export({ format: "jwk" }) as VapidKeys["jwk"];
	const publicKey = b64u(
		Buffer.concat([Buffer.from([4]), unb64u(jwk.x), unb64u(jwk.y)]),
	);
	const keys = { jwk, publicKey };
	setSetting("vapid_keys", keys);
	return keys;
}

/** The VAPID Authorization header for one push service origin. */
export function vapidAuth(
	endpoint: string,
	subject: string,
	now = new Date(),
): string {
	const keys = vapidKeys();
	const header = b64u(
		Buffer.from(JSON.stringify({ typ: "JWT", alg: "ES256" })),
	);
	const claims = b64u(
		Buffer.from(
			JSON.stringify({
				aud: new URL(endpoint).origin,
				exp: Math.floor(now.getTime() / 1000) + 12 * 3600,
				sub: subject,
			}),
		),
	);
	const unsigned = `${header}.${claims}`;
	const sig = sign("sha256", Buffer.from(unsigned), {
		key: createPrivateKey({ key: keys.jwk, format: "jwk" }),
		dsaEncoding: "ieee-p1363",
	});
	return `vapid t=${unsigned}.${b64u(sig)}, k=${keys.publicKey}`;
}

const hmac = (key: Buffer, data: Buffer) =>
	createHmac("sha256", key).update(data).digest();

/**
 * Encrypt `payload` for one subscription (RFC 8291, a single record).
 * `salt` and `serverKeys` are only passed by tests.
 */
export function encrypt(
	payload: Buffer,
	p256dh: string,
	auth: string,
	opts: { salt?: Buffer; serverPrivate?: Buffer } = {},
): Buffer {
	const uaPublic = unb64u(p256dh);
	const ecdh = createECDH("prime256v1");
	if (opts.serverPrivate) ecdh.setPrivateKey(opts.serverPrivate);
	else ecdh.generateKeys();
	const asPublic = ecdh.getPublicKey();
	const shared = ecdh.computeSecret(uaPublic);

	const prkKey = hmac(unb64u(auth), shared);
	const keyInfo = Buffer.concat([
		Buffer.from("WebPush: info\0"),
		uaPublic,
		asPublic,
		Buffer.from([1]),
	]);
	const ikm = hmac(prkKey, keyInfo);
	const salt = opts.salt ?? randomBytes(16);
	const prk = hmac(salt, ikm);
	const cek = hmac(
		prk,
		Buffer.from("Content-Encoding: aes128gcm\0\x01"),
	).subarray(0, 16);
	const nonce = hmac(
		prk,
		Buffer.from("Content-Encoding: nonce\0\x01"),
	).subarray(0, 12);

	const cipher = createCipheriv("aes-128-gcm", cek, nonce);
	// 0x02: this is the last (only) record.
	const body = Buffer.concat([
		cipher.update(Buffer.concat([payload, Buffer.from([2])])),
		cipher.final(),
		cipher.getAuthTag(),
	]);
	const rs = Buffer.alloc(4);
	rs.writeUInt32BE(4096);
	return Buffer.concat([
		salt,
		rs,
		Buffer.from([asPublic.length]),
		asPublic,
		body,
	]);
}

export interface Subscription {
	id: number;
	endpoint: string;
	device: string;
	p256dh: string;
	auth: string;
}

export function listSubscriptions(): Subscription[] {
	return getDb()
		.prepare(
			"SELECT id, endpoint, device, p256dh, auth FROM push_subscription ORDER BY id",
		)
		.all() as unknown as Subscription[];
}

export function saveSubscription(
	s: { endpoint: string; p256dh: string; auth: string },
	device: string,
): void {
	const url = new URL(s.endpoint);
	if (url.protocol !== "https:") throw new Error("Push endpoint must be https");
	getDb()
		.prepare(
			`INSERT INTO push_subscription (endpoint, p256dh, auth, device, created_at)
			 VALUES (?, ?, ?, ?, ?)
			 ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth`,
		)
		.run(
			s.endpoint,
			s.p256dh,
			s.auth,
			device.slice(0, 120),
			new Date().toISOString(),
		);
}

export function removeSubscription(endpoint: string): void {
	getDb()
		.prepare("DELETE FROM push_subscription WHERE endpoint = ?")
		.run(endpoint);
}

export interface Notice {
	title: string;
	body: string;
	/** Where tapping it opens. */
	url: string;
	/** A later notice with the same tag replaces this one on the phone. */
	tag: string;
}

const subject = () =>
	process.env.TOOLS_ORIGIN?.trim().replace(/\/$/, "") ||
	"mailto:tools@localhost";

/**
 * Send to every subscribed device except those named `except` (the
 * sender: no point buzzing the phone that just shared). A subscription the push service says is
 * gone (404/410) is dropped; other failures are counted, not thrown, so one
 * bad device doesn't stop the rest.
 */
export async function sendToAll(
	notice: Notice,
	except?: string,
): Promise<{ sent: number; failed: number }> {
	const payload = Buffer.from(JSON.stringify(notice));
	let sent = 0;
	let failed = 0;
	for (const s of listSubscriptions()) {
		if (except && s.device === except) continue;
		const res = await fetch(s.endpoint, {
			method: "POST",
			headers: {
				Authorization: vapidAuth(s.endpoint, subject()),
				"Content-Encoding": "aes128gcm",
				"Content-Type": "application/octet-stream",
				TTL: String(6 * 3600),
				Urgency: "normal",
				Topic: notice.tag.replace(/[^A-Za-z0-9_-]/g, "").slice(0, 32),
			},
			body: new Uint8Array(encrypt(payload, s.p256dh, s.auth)),
		}).catch(() => null);
		if (res?.status === 404 || res?.status === 410)
			removeSubscription(s.endpoint);
		else if (res?.ok) sent++;
		else failed++;
	}
	return { sent, failed };
}
