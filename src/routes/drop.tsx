import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import {
	api,
	type DropItem,
	expiresIn,
	formatSize,
	isImage,
	linkParts,
	soleUrl,
	timeAgo,
	uploadFile,
} from "../lib/drop.ts";
import { firstUrl, type Link } from "../lib/links.ts";

export const Route = createFileRoute("/drop")({
	validateSearch: (
		s: Record<string, unknown>,
	): { shared?: number; error?: string } => ({
		// The router parses ?shared=2 as a number; keep it one so the URL stays clean.
		...(Number(s.shared) > 0 ? { shared: Number(s.shared) } : {}),
		...(typeof s.error === "string" ? { error: s.error } : {}),
	}),
	component: DropPage,
});

interface Status {
	device: string;
	localBytes: number;
	quotaBytes: number;
	maxFileBytes: number;
	fileDays: number;
}

interface Upload {
	key: string;
	name: string;
	progress: number;
	error?: string;
	abort: AbortController;
}

/** Where the service worker parks shared files for this page to upload (see sw.js). */
const SHARED_CACHE = "tools-shared";

function DropPage() {
	const search = Route.useSearch();
	const [items, setItems] = useState<DropItem[]>([]);
	const [more, setMore] = useState(false);
	const [loaded, setLoaded] = useState(false);
	const [text, setText] = useState("");
	const [sending, setSending] = useState(false);
	const [error, setError] = useState<string | null>(search.error ?? null);
	const [uploads, setUploads] = useState<Upload[]>([]);
	const [status, setStatus] = useState<Status | null>(null);
	const [dragging, setDragging] = useState(false);
	const fileInput = useRef<HTMLInputElement>(null);

	const refreshStatus = useCallback(() => {
		api<Status>("/api/status")
			.then(setStatus)
			.catch(() => {});
	}, []);

	// Initial page, then live updates.
	useEffect(() => {
		api<{ items: DropItem[]; more: boolean }>("/api/items?limit=50")
			.then((r) => {
				setItems(r.items);
				setMore(r.more);
			})
			.catch((e) => setError(e.message))
			.finally(() => setLoaded(true));
		refreshStatus();

		const es = new EventSource("/api/events");
		es.onmessage = (m) => {
			const e = JSON.parse(m.data) as
				| { type: "added" | "updated"; item: DropItem }
				| { type: "removed"; id: string }
				| { type: "link" | "collection" | "research"; id: string };
			// Links and Kept share the stream; those events are their business.
			if (e.type !== "added" && e.type !== "updated" && e.type !== "removed")
				return;
			setItems((prev) => {
				if (e.type === "removed") return prev.filter((i) => i.id !== e.id);
				const rest = prev.filter((i) => i.id !== e.item.id);
				if (e.type === "updated" && rest.length === prev.length) return prev;
				return [...rest, e.item].sort((a, b) => b.id.localeCompare(a.id));
			});
			if (e.type !== "updated") refreshStatus();
		};
		return () => es.close();
	}, [refreshStatus]);

	// Scroll to an item named in the hash (a tapped notification).
	useEffect(() => {
		if (!loaded || !location.hash) return;
		document
			.getElementById(location.hash.slice(1))
			?.scrollIntoView({ block: "center" });
	}, [loaded]);

	const send = useCallback(async (files: File[], caption?: string) => {
		setError(null);
		await Promise.all(
			files.map(async (file) => {
				const key = `${file.name}-${Math.random()}`;
				const abort = new AbortController();
				setUploads((u) => [
					...u,
					{ key, name: file.name || "file", progress: 0, abort },
				]);
				const update = (patch: Partial<Upload>) =>
					setUploads((u) =>
						u.map((x) => (x.key === key ? { ...x, ...patch } : x)),
					);
				try {
					await uploadFile(file, {
						text: caption,
						signal: abort.signal,
						onProgress: (p) => update({ progress: p }),
					});
					setUploads((u) => u.filter((x) => x.key !== key));
				} catch (e) {
					if ((e as Error).name === "AbortError")
						setUploads((u) => u.filter((x) => x.key !== key));
					else update({ error: (e as Error).message });
				}
			}),
		);
	}, []);

	// Files shared from Android's share sheet, parked by the service worker.
	useEffect(() => {
		if (!search.shared || !("caches" in window)) return;
		(async () => {
			const cache = await caches.open(SHARED_CACHE);
			const keys = await cache.keys();
			const files: File[] = [];
			let caption: string | undefined;
			for (const req of keys) {
				const res = await cache.match(req);
				if (!res) continue;
				const blob = await res.blob();
				const name = decodeURIComponent(res.headers.get("X-Name") ?? "file");
				caption ||=
					decodeURIComponent(res.headers.get("X-Text") ?? "") || undefined;
				files.push(new File([blob], name, { type: blob.type }));
				await cache.delete(req);
			}
			history.replaceState(null, "", "/drop");
			if (files.length)
				await send(files, files.length === 1 ? caption : undefined);
		})().catch((e) => setError(String(e)));
	}, [search.shared, send]);

	// Paste files or images anywhere on the page (Cmd+V on the Mac).
	useEffect(() => {
		const onPaste = (e: ClipboardEvent) => {
			const files = Array.from(e.clipboardData?.files ?? []);
			if (!files.length) return;
			e.preventDefault();
			send(files);
		};
		window.addEventListener("paste", onPaste);
		return () => window.removeEventListener("paste", onPaste);
	}, [send]);

	async function sendText(value = text) {
		if (!value.trim()) return;
		setSending(true);
		setError(null);
		try {
			await api("/api/items", { method: "POST", json: { text: value } });
			setText("");
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setSending(false);
		}
	}

	async function pasteAndSend() {
		try {
			const value = await navigator.clipboard.readText();
			if (value.trim()) await sendText(value);
			else setError("The clipboard is empty.");
		} catch {
			setError("Couldn't read the clipboard. Paste into the box instead.");
		}
	}

	async function loadMore() {
		const last = items.at(-1);
		if (!last) return;
		const r = await api<{ items: DropItem[]; more: boolean }>(
			`/api/items?limit=50&before=${last.id}`,
		);
		setItems((prev) => [...prev, ...r.items]);
		setMore(r.more);
	}

	return (
		// biome-ignore lint/a11y/noStaticElementInteractions: the whole page is a file drop zone; the Files button is the accessible path
		<div
			className="mx-auto flex max-w-3xl flex-col gap-5 px-4 pt-6 pb-10 min-[60rem]:px-10 min-[60rem]:pt-10"
			onDragOver={(e) => {
				e.preventDefault();
				setDragging(true);
			}}
			onDragLeave={(e) => {
				if (e.currentTarget === e.target) setDragging(false);
			}}
			onDrop={(e) => {
				e.preventDefault();
				setDragging(false);
				const files = Array.from(e.dataTransfer.files);
				if (files.length) send(files);
			}}
		>
			<header className="flex items-baseline justify-between px-1">
				<h1 className="page-title">Drop</h1>
				<span className="label">Phone ⇄ Mac</span>
			</header>
			<section
				className="panel p-3"
				style={
					dragging
						? {
								boxShadow: "0 0 0 2px var(--ring)",
								borderColor: "transparent",
							}
						: undefined
				}
			>
				<textarea
					className="field block min-h-[76px] w-full resize-y px-3 py-2 text-[15px]"
					placeholder={
						dragging ? "Drop files to send" : "Type or paste text, a link…"
					}
					value={text}
					onChange={(e) => setText(e.target.value)}
					onKeyDown={(e) => {
						if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) {
							e.preventDefault();
							sendText();
						}
					}}
				/>
				<div className="mt-3 flex flex-wrap items-center gap-2">
					<button
						type="button"
						className="btn btn-accent px-4 py-2 text-[14px]"
						disabled={!text.trim() || sending}
						onClick={() => sendText()}
					>
						Send
					</button>
					<button
						type="button"
						className="btn px-4 py-2 text-[14px]"
						onClick={() => fileInput.current?.click()}
					>
						Files…
					</button>
					<button
						type="button"
						className="btn px-4 py-2 text-[14px]"
						onClick={pasteAndSend}
						title="Send whatever is on the clipboard"
					>
						Send clipboard
					</button>
					<input
						ref={fileInput}
						type="file"
						multiple
						hidden
						onChange={(e) => {
							const files = Array.from(e.target.files ?? []);
							e.target.value = "";
							if (files.length) send(files, text.trim() || undefined);
							if (files.length === 1) setText("");
						}}
					/>
					<span className="ml-auto hidden text-[12px] faint sm:inline">
						⌘↵ to send · drop or paste files anywhere
					</span>
				</div>
				{error && (
					<p
						className="mt-3 text-[13px]"
						style={{ color: "var(--drawably-error)" }}
					>
						{error}
					</p>
				)}
				{uploads.length > 0 && (
					<ul className="mt-3 space-y-2">
						{uploads.map((u) => (
							<li key={u.key} className="text-[13px]">
								<div className="flex items-center gap-2">
									<span className="min-w-0 flex-1 truncate">{u.name}</span>
									{u.error ? (
										<span style={{ color: "var(--drawably-error)" }}>
											{u.error}
										</span>
									) : (
										<span className="tnum muted">
											{Math.round(u.progress * 100)}%
										</span>
									)}
									<button
										type="button"
										className="underline faint"
										onClick={() =>
											u.error
												? setUploads((x) => x.filter((y) => y.key !== u.key))
												: u.abort.abort()
										}
									>
										{u.error ? "Dismiss" : "Cancel"}
									</button>
								</div>
								{!u.error && (
									<div className="meter-track mt-1" style={{ height: 6 }}>
										<div
											className="meter-fill"
											style={{ width: `${u.progress * 100}%` }}
										/>
									</div>
								)}
							</li>
						))}
					</ul>
				)}
			</section>

			<section className="flex flex-col gap-3">
				{loaded && items.length === 0 && (
					<p className="py-8 text-center text-[14px] muted">
						Nothing here yet. On Android, share anything to Tools; on the Mac,
						type above or run <code className="tnum">tools push</code>.
					</p>
				)}
				{items.map((item) => (
					<ItemCard key={item.id} item={item} me={status?.device} />
				))}
				{more && (
					<button
						type="button"
						className="btn w-full py-2 text-[14px]"
						onClick={loadMore}
					>
						Older
					</button>
				)}
			</section>

			{status && (
				<p className="text-center text-[12px] faint tnum">
					On the server {formatSize(status.localBytes)} of{" "}
					{formatSize(status.quotaBytes)} · files kept {status.fileDays} days
					unless pinned
				</p>
			)}
		</div>
	);
}

function ItemCard({ item, me }: { item: DropItem; me?: string }) {
	const [copied, setCopied] = useState(false);
	const [busy, setBusy] = useState(false);
	const highlighted =
		typeof location !== "undefined" && location.hash === `#${item.id}`;
	const available = item.local;
	const url = soleUrl(item.text);
	const link = item.kind === "text" ? firstUrl(item.text) : null;
	const fileUrl = `/api/items/${item.id}/file`;
	const mine = Boolean(me) && item.device === me;

	async function copy() {
		await navigator.clipboard.writeText(item.text ?? "");
		setCopied(true);
		setTimeout(() => setCopied(false), 1500);
	}

	async function pin() {
		setBusy(true);
		await api(`/api/items/${item.id}/pin`, {
			method: "POST",
			json: { pinned: !item.pinned },
		}).finally(() => setBusy(false));
	}

	async function remove() {
		if (
			!confirm(item.kind === "file" ? `Delete ${item.name}?` : "Delete this?")
		)
			return;
		setBusy(true);
		await api(`/api/items/${item.id}`, { method: "DELETE" }).finally(() =>
			setBusy(false),
		);
	}

	return (
		<article
			id={item.id}
			className="max-w-[min(88%,560px)] p-3.5"
			style={{
				alignSelf: mine ? "flex-end" : "flex-start",
				background: mine
					? "color-mix(in srgb, var(--t-drop) 13%, var(--card))"
					: "var(--card)",
				borderRadius: 18,
				[mine ? "borderBottomRightRadius" : "borderBottomLeftRadius"]: 6,
				boxShadow: highlighted
					? "0 0 0 2px var(--ring)"
					: "0 0 0 1px var(--hairline)",
			}}
		>
			<div className="mb-1.5 flex flex-wrap items-center gap-2 text-[12px] faint">
				<span className="font-semibold" style={{ color: "var(--text-2)" }}>
					{mine ? "You" : item.device}
				</span>
				<span>{timeAgo(item.createdAt)}</span>
				{item.pinned && <span className="label">Pinned</span>}
				{item.kind === "file" && (
					<span className="faint">
						{item.expiredAt
							? "expired"
							: item.expiresAt
								? expiresIn(item.expiresAt)
								: "kept"}
					</span>
				)}
			</div>

			{item.kind === "file" && (
				<div className={available ? "" : "opacity-50"}>
					{available &&
						isImage(item.mime) &&
						(item.size ?? 0) < 20 * 1048576 && (
							<a href={`${fileUrl}?inline=1`} target="_blank" rel="noreferrer">
								<img
									src={`${fileUrl}?inline=1`}
									alt={item.name ?? ""}
									loading="lazy"
									className="mb-2 max-h-72 rounded-lg object-contain"
								/>
							</a>
						)}
					<div className="flex items-center gap-2">
						<span className="min-w-0 flex-1 truncate text-[15px] font-medium">
							{item.name}
						</span>
						<span className="tnum text-[12px] muted">
							{formatSize(item.size ?? 0)}
						</span>
					</div>
				</div>
			)}

			{item.text && (
				<p
					className={`whitespace-pre-wrap break-words ${item.kind === "file" ? "mt-1 text-[13px] muted" : "text-[15px]"}`}
				>
					{linkParts(item.text).map((p, i) =>
						p.href ? (
							<a
								// biome-ignore lint/suspicious/noArrayIndexKey: static split
								key={i}
								href={p.href}
								target="_blank"
								rel="noreferrer"
								className="underline"
								style={{ color: "var(--accent-text)" }}
							>
								{p.text}
							</a>
						) : (
							// biome-ignore lint/suspicious/noArrayIndexKey: static split
							<span key={i}>{p.text}</span>
						),
					)}
				</p>
			)}

			<div className="-mb-1 mt-2 -ml-2 flex flex-wrap gap-1">
				{item.kind === "text" && (
					<button
						type="button"
						className="btn btn-quiet px-2.5 py-1.5 text-[13px]"
						onClick={copy}
					>
						{copied ? "Copied" : "Copy"}
					</button>
				)}
				{url && (
					<a
						href={url}
						target="_blank"
						rel="noreferrer"
						className="btn btn-quiet px-2.5 py-1.5 text-[13px]"
					>
						Open
					</a>
				)}
				{link && <SaveLinkButton url={link} />}
				{item.kind === "file" && available && (
					<a
						href={fileUrl}
						download={item.name ?? true}
						className="btn btn-quiet px-2.5 py-1.5 text-[13px]"
					>
						Download
					</a>
				)}
				{available && (
					<button
						type="button"
						className="btn btn-quiet px-2.5 py-1.5 text-[13px]"
						disabled={busy}
						onClick={pin}
						title={
							item.kind === "file"
								? "Pinned files never expire"
								: "Keep at the top of mind"
						}
					>
						{item.pinned ? "Unpin" : "Pin"}
					</button>
				)}
				<button
					type="button"
					className="btn btn-quiet btn-danger ml-auto px-2.5 py-1.5 text-[13px]"
					disabled={busy}
					onClick={remove}
				>
					Delete
				</button>
			</div>
		</article>
	);
}

/** Keep a link from Drop in Links (it stays in Drop too). */
function SaveLinkButton({ url }: { url: string }) {
	const [state, setState] = useState<"idle" | "saving" | "saved" | "error">(
		"idle",
	);
	return (
		<button
			type="button"
			className="btn btn-quiet px-2.5 py-1.5 text-[13px]"
			disabled={state === "saving" || state === "saved"}
			onClick={async () => {
				setState("saving");
				try {
					await api<{ link: Link }>("/api/links", {
						method: "POST",
						json: { url },
					});
					setState("saved");
				} catch {
					setState("error");
				}
			}}
		>
			{state === "saved"
				? "Saved to Links"
				: state === "error"
					? "Couldn't save"
					: "Save link"}
		</button>
	);
}
