/**
 * Browser-side helpers for Drop: the API, chunked uploads with progress,
 * and formatting. Upload logic is shared by the page and (in spirit) the
 * service worker and the Mac CLI: start, PUT chunks at offsets, finish.
 */

export interface DropItem {
	id: string;
	kind: "text" | "file";
	text: string | null;
	name: string | null;
	mime: string | null;
	size: number | null;
	device: string;
	pinned: boolean;
	createdAt: string;
	expiresAt: string | null;
	expiredAt: string | null;
	/** The bytes are still there (always true for text). */
	local: boolean;
}

/**
 * Statuses the proxy answers with while the app is down or restarting: a
 * deploy swaps the container, and for a few seconds Traefik has nothing
 * behind it. Worth retrying, briefly.
 */
const UNAVAILABLE = new Set([502, 503, 504]);
/** Waits between attempts: about 11.5 s in all, enough to cover a deploy. */
export const RETRY_DELAYS_MS = [500, 1000, 2000, 4000, 4000];
const IDEMPOTENT = new Set(["GET", "HEAD", "OPTIONS", "PUT", "DELETE"]);

/** A request that failed: `status` is the HTTP status. */
export class ApiError extends Error {
	readonly status: number;
	constructor(message: string, status: number) {
		super(message);
		this.name = "ApiError";
		this.status = status;
	}
}

export async function api<T>(
	path: string,
	init: RequestInit & {
		json?: unknown;
		/**
		 * Retry 502/503/504. On by default for idempotent methods only: a POST
		 * that got a 502 may still have been carried out, so sending it again
		 * could do it twice. Pass true for a POST or PATCH that is safe to repeat.
		 */
		retry?: boolean;
		/** For tests. */
		retryDelays?: number[];
	} = {},
): Promise<T> {
	const { json, retry, retryDelays = RETRY_DELAYS_MS, ...rest } = init;
	const method = (rest.method ?? "GET").toUpperCase();
	const delays = (retry ?? IDEMPOTENT.has(method)) ? retryDelays : [];
	let res: Response;
	for (let attempt = 0; ; attempt++) {
		res = await fetch(path, {
			...rest,
			headers: json
				? { "Content-Type": "application/json", ...rest.headers }
				: rest.headers,
			body: json !== undefined ? JSON.stringify(json) : rest.body,
		});
		if (!UNAVAILABLE.has(res.status) || attempt >= delays.length) break;
		if (rest.signal?.aborted) break;
		// Jitter, so a page's parallel requests don't retry in lockstep.
		const wait = delays[attempt] * (0.8 + Math.random() * 0.4);
		await new Promise((r) => setTimeout(r, wait));
	}
	if (UNAVAILABLE.has(res.status)) {
		throw new ApiError(
			`Tools isn't responding right now (${res.status}); it may be restarting. Try again in a moment.`,
			res.status,
		);
	}
	if (res.status === 401) {
		window.location.href = `/login?next=${encodeURIComponent(location.pathname)}`;
		throw new Error("Sign in required");
	}
	const data = (await res.json().catch(() => ({}))) as T & { error?: string };
	if (!res.ok)
		throw new ApiError(
			data.error ?? `Request failed (${res.status})`,
			res.status,
		);
	return data;
}

function putChunk(
	url: string,
	blob: Blob,
	onProgress: (sent: number) => void,
	signal?: AbortSignal,
): Promise<{ received: number }> {
	// XHR rather than fetch: only XHR reports upload progress.
	return new Promise((resolve, reject) => {
		const xhr = new XMLHttpRequest();
		xhr.open("PUT", url);
		xhr.responseType = "json";
		xhr.upload.onprogress = (e) => onProgress(e.loaded);
		xhr.onload = () => {
			const body = xhr.response ?? {};
			if (xhr.status >= 200 && xhr.status < 300) resolve(body);
			else if (xhr.status === 409 && typeof body.received === "number")
				resolve({ received: body.received });
			else reject(new Error(body.error ?? `Upload failed (${xhr.status})`));
		};
		xhr.onerror = () => reject(new Error("Network error"));
		xhr.onabort = () => reject(new DOMException("Aborted", "AbortError"));
		signal?.addEventListener("abort", () => xhr.abort());
		xhr.send(blob);
	});
}

/** Upload one file in chunks; retries each chunk a few times, resuming from what the server has. */
export async function uploadFile(
	file: Blob & { name?: string },
	opts: {
		text?: string;
		onProgress?: (fraction: number) => void;
		signal?: AbortSignal;
	} = {},
): Promise<DropItem> {
	const { id, chunkBytes } = await api<{ id: string; chunkBytes: number }>(
		"/api/uploads",
		{
			method: "POST",
			json: {
				name: file.name ?? "file",
				mime: file.type,
				size: file.size,
				text: opts.text,
			},
		},
	);
	let offset = 0;
	let failures = 0;
	while (offset < file.size) {
		const chunk = file.slice(offset, offset + chunkBytes);
		const start = offset;
		try {
			const r = await putChunk(
				`/api/uploads/${id}?offset=${offset}`,
				chunk,
				(sent) => opts.onProgress?.((start + sent) / file.size),
				opts.signal,
			);
			offset = r.received;
			failures = 0;
		} catch (e) {
			if ((e as Error).name === "AbortError" || ++failures > 4) {
				fetch(`/api/uploads/${id}`, { method: "DELETE" }).catch(() => {});
				throw e;
			}
			await new Promise((r) => setTimeout(r, 1000 * failures));
		}
	}
	opts.onProgress?.(1);
	return api<DropItem>(`/api/uploads/${id}/finish`, { method: "POST" });
}

export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`;
	if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
	return `${(bytes / 1073741824).toFixed(2)} GB`;
}

export function timeAgo(iso: string, now = Date.now()): string {
	const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
	if (s < 45) return "just now";
	const m = Math.round(s / 60);
	if (m < 60) return `${m}m ago`;
	const h = Math.round(m / 60);
	if (h < 24) return `${h}h ago`;
	const d = Math.round(h / 24);
	if (d < 7) return `${d}d ago`;
	return new Date(iso).toLocaleDateString(undefined, {
		day: "numeric",
		month: "short",
	});
}

export function expiresIn(iso: string, now = Date.now()): string {
	const h = (Date.parse(iso) - now) / 3600_000;
	if (h <= 1) return "expires soon";
	if (h < 24) return `expires in ${Math.round(h)}h`;
	return `expires in ${Math.round(h / 24)}d`;
}

/** A text that is just one URL. */
export function soleUrl(text: string | null): string | null {
	const t = text?.trim() ?? "";
	return /^https?:\/\/\S+$/.test(t) ? t : null;
}

/** Split text into plain and link parts for rendering. */
export function linkParts(text: string): { text: string; href?: string }[] {
	const out: { text: string; href?: string }[] = [];
	const re = /https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/g;
	let last = 0;
	for (const m of text.matchAll(re)) {
		if (m.index > last) out.push({ text: text.slice(last, m.index) });
		out.push({ text: m[0], href: m[0] });
		last = m.index + m[0].length;
	}
	if (last < text.length) out.push({ text: text.slice(last) });
	return out;
}

export const isImage = (mime: string | null) =>
	/^image\/(png|jpe?g|gif|webp|avif|bmp)$/.test(mime ?? "");
