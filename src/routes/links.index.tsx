import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, timeAgo } from "../lib/drop.ts";
import { type Link, snippetParts } from "../lib/links.ts";

interface Search {
	q?: string;
	tag?: string;
	site?: string;
	saved?: string;
	existed?: number;
}

export const Route = createFileRoute("/links/")({
	validateSearch: (s: Record<string, unknown>): Search => ({
		...(typeof s.q === "string" && s.q ? { q: s.q } : {}),
		...(typeof s.tag === "string" && s.tag ? { tag: s.tag } : {}),
		...(typeof s.site === "string" && s.site ? { site: s.site } : {}),
		...(typeof s.saved === "string" ? { saved: s.saved } : {}),
		...(Number(s.existed) === 1 ? { existed: 1 } : {}),
	}),
	component: LinksPage,
});

const PAGE = 50;

function LinksPage() {
	const search = Route.useSearch();
	const navigate = useNavigate({ from: "/links/" });
	const [query, setQuery] = useState(search.q ?? "");
	const [links, setLinks] = useState<Link[]>([]);
	const [more, setMore] = useState(false);
	const [total, setTotal] = useState<number | null>(null);
	const [tags, setTags] = useState<{ tag: string; count: number }[]>([]);
	const [newUrl, setNewUrl] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(
		search.saved
			? search.existed
				? "Already saved: added your note."
				: "Saved."
			: null,
	);
	const input = useRef<HTMLInputElement>(null);

	const params = useCallback(
		(offset = 0) => {
			const p = new URLSearchParams({
				limit: String(PAGE),
				offset: String(offset),
			});
			if (search.q) p.set("q", search.q);
			if (search.tag) p.set("tag", search.tag);
			if (search.site) p.set("site", search.site);
			return p.toString();
		},
		[search.q, search.tag, search.site],
	);

	const load = useCallback(() => {
		api<{ links: Link[]; more: boolean; total: number }>(
			`/api/links?${params()}`,
		)
			.then((r) => {
				setLinks(r.links);
				setMore(r.more);
				setTotal(r.total);
			})
			.catch((e) => setError(e.message));
	}, [params]);

	const loadTags = useCallback(() => {
		api<{ tag: string; count: number }[]>("/api/links/tags")
			.then(setTags)
			.catch(() => {});
	}, []);

	useEffect(load, [load]);
	useEffect(loadTags, [loadTags]);

	// Typing searches as you go (debounced), and the URL keeps the query so
	// the Chrome address-bar shortcut (/links?q=%s) and Back both work.
	useEffect(() => {
		const t = setTimeout(() => {
			if ((search.q ?? "") !== query.trim())
				navigate({
					search: (s: Search) => ({
						...s,
						q: query.trim() || undefined,
						saved: undefined,
						existed: undefined,
					}),
					replace: true,
				});
		}, 220);
		return () => clearTimeout(t);
	}, [query, search.q, navigate]);

	// "/" focuses search on the Mac, like most sites.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (
				e.key === "/" &&
				document.activeElement?.tagName !== "INPUT" &&
				document.activeElement?.tagName !== "TEXTAREA"
			) {
				e.preventDefault();
				input.current?.focus();
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, []);

	// Live: a page fetch finishing, or a save from another device.
	useEffect(() => {
		const es = new EventSource("/api/events");
		es.onmessage = (m) => {
			const e = JSON.parse(m.data) as { type: string; id?: string };
			if (e.type !== "link" || !e.id) return;
			api<Link>(`/api/links/${e.id}`)
				.then((link) =>
					setLinks((prev) => {
						const i = prev.findIndex((l) => l.id === link.id);
						if (i >= 0) {
							const next = [...prev];
							next[i] = { ...link, snippet: prev[i].snippet };
							return next;
						}
						// New and no filter active: show it on top.
						return search.q || search.tag || search.site
							? prev
							: [link, ...prev];
					}),
				)
				.catch(() => setLinks((prev) => prev.filter((l) => l.id !== e.id)));
		};
		return () => es.close();
	}, [search.q, search.tag, search.site]);

	async function add() {
		if (!newUrl.trim()) return;
		setError(null);
		try {
			const r = await api<{ link: Link; existed: boolean }>("/api/links", {
				method: "POST",
				json: { url: newUrl.trim() },
			});
			setNewUrl("");
			setNotice(r.existed ? "Already saved." : "Saved. Fetching the page…");
			if (r.existed) load();
		} catch (e) {
			setError((e as Error).message);
		}
	}

	async function loadMore() {
		const r = await api<{ links: Link[]; more: boolean }>(
			`/api/links?${params(links.length)}`,
		);
		setLinks((prev) => [...prev, ...r.links]);
		setMore(r.more);
	}

	const filtered = Boolean(search.q || search.tag || search.site);

	return (
		<div className="space-y-4">
			<input
				ref={input}
				className="field h-12 w-full px-4 text-[16px]"
				type="search"
				placeholder="Search your links: words from the page, title, note, tag…"
				value={query}
				onChange={(e) => setQuery(e.target.value)}
				autoComplete="off"
			/>

			{(search.tag || search.site || tags.length > 0) && (
				<div className="flex flex-wrap items-center gap-2">
					{search.site && (
						<button
							type="button"
							className="chip chip-accent"
							onClick={() =>
								navigate({ search: (s: Search) => ({ ...s, site: undefined }) })
							}
						>
							{search.site} ✕
						</button>
					)}
					{tags.slice(0, 24).map((t) => (
						<button
							key={t.tag}
							type="button"
							className={search.tag === t.tag ? "chip chip-accent" : "chip"}
							onClick={() =>
								navigate({
									search: (s: Search) => ({
										...s,
										tag: s.tag === t.tag ? undefined : t.tag,
									}),
								})
							}
						>
							#{t.tag} <span className="faint">{t.count}</span>
						</button>
					))}
				</div>
			)}

			{!filtered && (
				<form
					className="flex gap-2"
					onSubmit={(e) => {
						e.preventDefault();
						add();
					}}
				>
					<input
						className="field h-10 min-w-0 flex-1 px-3 text-[14px]"
						type="url"
						placeholder="Paste a link to save"
						value={newUrl}
						onChange={(e) => setNewUrl(e.target.value)}
					/>
					<button
						type="submit"
						className="btn btn-accent px-4 text-[14px]"
						disabled={!newUrl.trim()}
					>
						Save
					</button>
				</form>
			)}

			{notice && <p className="text-[13px] muted">{notice}</p>}
			{error && (
				<p className="text-[13px]" style={{ color: "var(--drawably-error)" }}>
					{error}
				</p>
			)}

			<section className="space-y-3">
				{total === 0 && !filtered && (
					<p className="py-8 text-center text-[14px] muted">
						No links yet. Share one to Tools from your phone, paste one above,
						or use the Save button from Settings on the Mac.
					</p>
				)}
				{total !== null && total > 0 && links.length === 0 && (
					<p className="py-8 text-center text-[14px] muted">Nothing matches.</p>
				)}
				{links.map((l) => (
					<LinkCard
						key={l.id}
						link={l}
						highlight={l.id === search.saved}
						onSite={(site) =>
							navigate({ search: (s: Search) => ({ ...s, site }) })
						}
						onTag={(tag) =>
							navigate({ search: (s: Search) => ({ ...s, tag }) })
						}
						onChanged={(next) => {
							setLinks((prev) =>
								next
									? prev.map((x) =>
											x.id === next.id ? { ...next, snippet: x.snippet } : x,
										)
									: prev.filter((x) => x.id !== l.id),
							);
							loadTags();
						}}
					/>
				))}
				{more && (
					<button
						type="button"
						className="btn w-full py-2 text-[14px]"
						onClick={loadMore}
					>
						More
					</button>
				)}
			</section>
			{total !== null && total > 0 && (
				<p className="text-center text-[12px] faint">
					{total} saved · press / to search
				</p>
			)}
		</div>
	);
}

function LinkCard({
	link,
	highlight,
	onSite,
	onTag,
	onChanged,
}: {
	link: Link;
	highlight: boolean;
	onSite: (site: string) => void;
	onTag: (tag: string) => void;
	onChanged: (next: Link | null) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [title, setTitle] = useState(link.title ?? "");
	const [note, setNote] = useState(link.note ?? "");
	const [tags, setTags] = useState(link.tags.join(", "));
	const [iconOk, setIconOk] = useState(true);
	const [copied, setCopied] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function save() {
		setError(null);
		try {
			const next = await api<Link>(`/api/links/${link.id}`, {
				method: "PATCH",
				json: { title, note, tags },
				// Sets every field, so sending it twice does no harm.
				retry: true,
			});
			onChanged(next);
			setEditing(false);
		} catch (e) {
			setError((e as Error).message);
		}
	}

	async function remove() {
		if (!confirm(`Delete “${link.title ?? link.url}”?`)) return;
		setError(null);
		try {
			await api(`/api/links/${link.id}`, { method: "DELETE" });
			onChanged(null);
		} catch (e) {
			setError((e as Error).message);
		}
	}

	return (
		<article
			className="panel p-4"
			style={highlight ? { boxShadow: "0 0 0 2px var(--accent)" } : undefined}
		>
			<div className="flex items-start gap-3">
				{link.icon && iconOk ? (
					<img
						src={link.icon}
						alt=""
						width={20}
						height={20}
						className="mt-0.5 shrink-0 rounded"
						onError={() => setIconOk(false)}
						referrerPolicy="no-referrer"
					/>
				) : (
					<div
						className="mt-0.5 h-5 w-5 shrink-0 rounded"
						style={{ background: "var(--track)" }}
					/>
				)}
				<div className="min-w-0 flex-1">
					<a
						href={link.url}
						target="_blank"
						rel="noreferrer"
						className="block break-words text-[15px] font-semibold hover:underline"
					>
						{link.title ?? link.url}
					</a>
					<div className="mt-0.5 flex flex-wrap items-center gap-x-2 text-[12px] faint">
						<button
							type="button"
							className="hover:underline"
							onClick={() => onSite(link.site)}
						>
							{link.site}
						</button>
						<span>· {timeAgo(link.createdAt)}</span>
						{link.fetchStatus === "pending" && <span>· fetching page…</span>}
						{link.fetchStatus === "failed" && (
							<span title={link.fetchError ?? ""}>· page not readable</span>
						)}
					</div>
					{link.snippet ? (
						<p className="mt-1.5 text-[13px] muted">
							{snippetParts(link.snippet).map((p) =>
								p.hit ? (
									<mark
										key={p.key}
										style={{
											background:
												"color-mix(in srgb, var(--accent) 22%, transparent)",
											color: "inherit",
											borderRadius: 3,
										}}
									>
										{p.text}
									</mark>
								) : (
									<span key={p.key}>{p.text}</span>
								),
							)}
						</p>
					) : (
						link.description && (
							<p className="mt-1.5 line-clamp-2 text-[13px] muted">
								{link.description}
							</p>
						)
					)}
					{link.note && !editing && (
						<p className="mt-1.5 whitespace-pre-wrap text-[13px]">
							📝 {link.note}
						</p>
					)}
					{link.tags.length > 0 && !editing && (
						<div className="mt-2 flex flex-wrap gap-1.5">
							{link.tags.map((t) => (
								<button
									key={t}
									type="button"
									className="chip"
									onClick={() => onTag(t)}
								>
									#{t}
								</button>
							))}
						</div>
					)}
				</div>
			</div>

			{editing ? (
				<div className="mt-3 space-y-2">
					<input
						className="field h-10 w-full px-3 text-[14px]"
						placeholder="Title"
						value={title}
						onChange={(e) => setTitle(e.target.value)}
					/>
					<textarea
						className="field block min-h-[60px] w-full px-3 py-2 text-[14px]"
						placeholder="Note"
						value={note}
						onChange={(e) => setNote(e.target.value)}
					/>
					<input
						className="field h-10 w-full px-3 text-[14px]"
						placeholder="Tags, comma separated"
						value={tags}
						onChange={(e) => setTags(e.target.value)}
					/>
					<div className="flex gap-2">
						<button
							type="button"
							className="btn btn-accent px-3 py-1.5 text-[13px]"
							onClick={save}
						>
							Save
						</button>
						<button
							type="button"
							className="btn px-3 py-1.5 text-[13px]"
							onClick={() => setEditing(false)}
						>
							Cancel
						</button>
					</div>
				</div>
			) : (
				<div className="mt-3 flex flex-wrap gap-2">
					<button
						type="button"
						className="btn px-3 py-1.5 text-[13px]"
						onClick={() => setEditing(true)}
					>
						Edit
					</button>
					<button
						type="button"
						className="btn px-3 py-1.5 text-[13px]"
						onClick={async () => {
							await navigator.clipboard.writeText(link.url);
							setCopied(true);
							setTimeout(() => setCopied(false), 1500);
						}}
					>
						{copied ? "Copied" : "Copy"}
					</button>
					{link.fetchStatus === "failed" && (
						<button
							type="button"
							className="btn px-3 py-1.5 text-[13px]"
							onClick={() =>
								api(`/api/links/${link.id}/refetch`, { method: "POST" })
							}
						>
							Retry page
						</button>
					)}
					<button
						type="button"
						className="btn ml-auto px-3 py-1.5 text-[13px]"
						onClick={remove}
					>
						Delete
					</button>
				</div>
			)}
			{error && (
				<p
					className="mt-2 text-[13px]"
					style={{ color: "var(--drawably-error)" }}
				>
					{error}
				</p>
			)}
		</article>
	);
}
