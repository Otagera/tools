import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { Icon, KindIcon } from "../components/icons.tsx";
import { CollectionsField, KeepPanel } from "../components/KeepPanel.tsx";
import { useFacets } from "../components/LinksFilters.tsx";
import { ListensPanel } from "../components/Listens.tsx";
import { TagInput } from "../components/TagInput.tsx";
import { api } from "../lib/drop.ts";
import {
	KIND_LABELS,
	KINDS,
	type Kind,
	type Link,
	noteOpened,
	shortDate,
	snippetParts,
	tagColor,
} from "../lib/links.ts";

interface Search {
	q?: string;
	tag?: string;
	site?: string;
	kind?: Kind;
	/** The link shown in the details pane (full screen on the phone). */
	id?: string;
	saved?: string;
	existed?: number;
}

const str = (v: unknown) => (typeof v === "string" && v ? v : undefined);

export const Route = createFileRoute("/links/")({
	validateSearch: (s: Record<string, unknown>): Search => {
		const out: Search = {};
		for (const k of ["q", "tag", "site", "id", "saved"] as const) {
			const v = str(s[k]);
			if (v) out[k] = v;
		}
		if ((KINDS as readonly string[]).includes(String(s.kind)))
			out.kind = s.kind as Kind;
		if (Number(s.existed) === 1) out.existed = 1;
		return out;
	},
	component: LinksPage,
});

const PAGE = 50;

/** True on a screen wide enough for the list and details side by side. */
function useWide(): boolean {
	const [wide, setWide] = useState(false);
	useEffect(() => {
		const mq = window.matchMedia("(min-width: 60rem)");
		setWide(mq.matches);
		const on = () => setWide(mq.matches);
		mq.addEventListener("change", on);
		return () => mq.removeEventListener("change", on);
	}, []);
	return wide;
}

function LinksPage() {
	const search = Route.useSearch();
	const navigate = useNavigate({ from: "/links/" });
	const wide = useWide();
	const [query, setQuery] = useState(search.q ?? "");
	const [links, setLinks] = useState<Link[]>([]);
	const [more, setMore] = useState(false);
	const [total, setTotal] = useState<number | null>(null);
	const [adding, setAdding] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [notice, setNotice] = useState<string | null>(
		search.saved
			? search.existed
				? "Already saved: added your note."
				: "Saved."
			: null,
	);
	const input = useRef<HTMLInputElement>(null);
	const filtered = Boolean(
		search.q || search.tag || search.site || search.kind,
	);

	const params = useCallback(
		(offset = 0) => {
			const p = new URLSearchParams({
				limit: String(PAGE),
				offset: String(offset),
			});
			if (search.q) p.set("q", search.q);
			if (search.tag) p.set("tag", search.tag);
			if (search.site) p.set("site", search.site);
			if (search.kind) p.set("kind", search.kind);
			return p.toString();
		},
		[search.q, search.tag, search.site, search.kind],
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

	useEffect(load, [load]);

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

	// The link in the details pane: the chosen one, or on a wide screen the
	// first, so the pane is never empty.
	const selectedId =
		search.id ?? search.saved ?? (wide ? links[0]?.id : undefined);
	const [extra, setExtra] = useState<Link | null>(null);
	const selected =
		links.find((l) => l.id === selectedId) ??
		(extra?.id === selectedId ? extra : null);

	// A chosen link that isn't in the list (a filter hides it, or it's further down).
	useEffect(() => {
		if (!selectedId || links.some((l) => l.id === selectedId)) return;
		api<Link>(`/api/links/${selectedId}`)
			.then(setExtra)
			.catch(() => setExtra(null));
	}, [selectedId, links]);

	const select = useCallback(
		(id: string | undefined, replace = false) =>
			navigate({
				search: (s: Search) => ({
					...s,
					id,
					saved: undefined,
					existed: undefined,
				}),
				replace,
			}),
		[navigate],
	);

	// "/" focuses search; arrows move through the list on the Mac.
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			const tag = document.activeElement?.tagName;
			if (tag === "INPUT" || tag === "TEXTAREA") return;
			if (e.key === "/") {
				e.preventDefault();
				input.current?.focus();
			} else if (
				(e.key === "ArrowDown" || e.key === "ArrowUp") &&
				links.length
			) {
				e.preventDefault();
				const i = links.findIndex((l) => l.id === selectedId);
				const next =
					e.key === "ArrowDown"
						? Math.min(i + 1, links.length - 1)
						: Math.max(i - 1, 0);
				select(links[next].id, true);
				document
					.getElementById(`link-${links[next].id}`)
					?.scrollIntoView({ block: "nearest" });
			}
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [links, selectedId, select]);

	// Live: a page fetch finishing, or a save from another device.
	useEffect(() => {
		const es = new EventSource("/api/events");
		es.onmessage = (m) => {
			const e = JSON.parse(m.data) as { type: string; id?: string };
			if (e.type !== "link" || !e.id) return;
			api<Link>(`/api/links/${e.id}`)
				.then((link) => {
					setExtra((x) => (x?.id === link.id ? link : x));
					setLinks((prev) => {
						const i = prev.findIndex((l) => l.id === link.id);
						if (i >= 0) {
							const next = [...prev];
							next[i] = { ...link, snippet: prev[i].snippet };
							return next;
						}
						// New and no filter active: show it on top.
						return filtered ? prev : [link, ...prev];
					});
				})
				.catch(() => setLinks((prev) => prev.filter((l) => l.id !== e.id)));
		};
		return () => es.close();
	}, [filtered]);

	async function loadMore() {
		const r = await api<{ links: Link[]; more: boolean }>(
			`/api/links?${params(links.length)}`,
		);
		setLinks((prev) => [...prev, ...r.links]);
		setMore(r.more);
	}

	const onChanged = (next: Link | null, id: string) => {
		setLinks((prev) =>
			next
				? prev.map((x) => (x.id === id ? { ...next, snippet: x.snippet } : x))
				: prev.filter((x) => x.id !== id),
		);
		if (!next) select(undefined, true);
	};

	const clear = (key: "kind" | "tag" | "site") =>
		navigate({ search: (s: Search) => ({ ...s, [key]: undefined }) });

	return (
		<div className="min-h-screen min-[60rem]:grid min-[60rem]:grid-cols-[minmax(320px,380px)_minmax(0,1fr)]">
			<section
				aria-label="Links"
				className={`${search.id ? "hidden" : "flex"} flex-col gap-1 px-3 pt-5 min-[60rem]:sticky min-[60rem]:top-0 min-[60rem]:flex min-[60rem]:h-screen min-[60rem]:overflow-y-auto`}
				style={{
					background: "var(--surface)",
					borderRight: "1px solid var(--hairline)",
				}}
			>
				<div className="flex items-center gap-2 px-1.5 pb-2">
					<h1 className="page-title">Links</h1>
					{total !== null && total > 0 && (
						<span className="tnum mt-2 text-[12px] faint">{total}</span>
					)}
					<button
						type="button"
						className="btn ml-auto grid h-10 w-10 place-items-center"
						aria-label="Save a link"
						aria-expanded={adding}
						onClick={() => setAdding((a) => !a)}
					>
						<Icon name="plus" size={18} strokeWidth={2.4} />
					</button>
				</div>

				{adding && (
					<AddLink
						onDone={(msg, id) => {
							setAdding(false);
							setNotice(msg);
							if (id) select(id);
							load();
						}}
						onError={setError}
					/>
				)}

				<label className="field mx-1 flex h-10 shrink-0 items-center gap-2 px-3">
					<span className="faint">
						<Icon name="search" size={16} strokeWidth={2.2} />
					</span>
					<input
						ref={input}
						type="search"
						aria-label="Search links"
						placeholder="Search what pages said"
						className="min-w-0 flex-1 bg-transparent text-[15px] outline-none"
						value={query}
						onChange={(e) => setQuery(e.target.value)}
						autoComplete="off"
					/>
				</label>

				<PhoneFilters search={search} />

				{(search.site || search.kind || search.tag) && (
					<div className="flex flex-wrap gap-1.5 px-1.5 pt-1">
						{search.kind && (
							<button
								type="button"
								className="chip chip-accent"
								onClick={() => clear("kind")}
							>
								{KIND_LABELS[search.kind].many} ✕
							</button>
						)}
						{search.tag && (
							<button
								type="button"
								className="chip chip-accent"
								onClick={() => clear("tag")}
							>
								#{search.tag} ✕
							</button>
						)}
						{search.site && (
							<button
								type="button"
								className="chip chip-accent"
								onClick={() => clear("site")}
							>
								{search.site} ✕
							</button>
						)}
					</div>
				)}

				{notice && <p className="px-2 pt-1 text-[13px] muted">{notice}</p>}
				{error && (
					<p
						className="px-2 pt-1 text-[13px]"
						style={{ color: "var(--error)" }}
					>
						{error}
					</p>
				)}

				<div className="flex flex-col gap-0.5 pt-2 pb-6">
					{total === 0 && !filtered && (
						<p className="px-4 py-10 text-center text-[14px] muted">
							No links yet. Share one to Tools from your phone, press + to paste
							one, or use the Save button from Settings on the Mac.
						</p>
					)}
					{total !== null && total > 0 && links.length === 0 && (
						<p className="px-4 py-10 text-center text-[14px] muted">
							Nothing matches.
						</p>
					)}
					{links.map((l) => (
						<LinkRow
							key={l.id}
							link={l}
							current={l.id === selectedId}
							onPick={() => select(l.id)}
						/>
					))}
					{more && (
						<button
							type="button"
							className="btn btn-quiet mt-1 py-2 text-[14px]"
							onClick={loadMore}
						>
							More
						</button>
					)}
				</div>
			</section>

			<div className={search.id ? "block" : "hidden min-[60rem]:block"}>
				{selected ? (
					<LinkDetail
						key={selected.id}
						link={selected}
						onBack={() => select(undefined)}
						onTag={(tag) =>
							navigate({
								search: (s: Search) => ({ ...s, tag, id: undefined }),
							})
						}
						onSite={(site) =>
							navigate({
								search: (s: Search) => ({ ...s, site, id: undefined }),
							})
						}
						onChanged={(next) => onChanged(next, selected.id)}
					/>
				) : (
					<p className="px-8 py-16 text-center text-[14px] muted">
						{search.id ? "Loading…" : "Pick a link to see it here."}
					</p>
				)}
			</div>
		</div>
	);
}

/** Kinds and tags as chips, for the phone (the Mac has them in the sidebar). */
function PhoneFilters({ search }: { search: Search }) {
	const { kinds, tags } = useFacets();
	const navigate = useNavigate({ from: "/links/" });
	if (!kinds.length && !tags.length) return null;
	return (
		<div className="-mx-3 flex gap-1.5 overflow-x-auto px-4 pt-2 pb-1 min-[60rem]:hidden">
			{kinds.map((k) => (
				<button
					key={k.kind}
					type="button"
					className="chip"
					aria-pressed={search.kind === k.kind}
					onClick={() =>
						navigate({
							search: (s: Search) => ({
								...s,
								kind: s.kind === k.kind ? undefined : k.kind,
							}),
						})
					}
				>
					<KindIcon kind={k.kind} size={14} />
					{KIND_LABELS[k.kind].many}
				</button>
			))}
			{tags.slice(0, 20).map((t) => (
				<button
					key={t.tag}
					type="button"
					className="chip"
					aria-pressed={search.tag === t.tag}
					onClick={() =>
						navigate({
							search: (s: Search) => ({
								...s,
								tag: s.tag === t.tag ? undefined : t.tag,
							}),
						})
					}
				>
					<span className="dot" style={{ background: tagColor(t.tag) }} />
					{t.tag}
				</button>
			))}
		</div>
	);
}

function AddLink({
	onDone,
	onError,
}: {
	onDone: (msg: string, id?: string) => void;
	onError: (msg: string) => void;
}) {
	const [url, setUrl] = useState("");
	const [busy, setBusy] = useState(false);
	return (
		<form
			className="mx-1 mb-2 flex gap-2"
			onSubmit={async (e) => {
				e.preventDefault();
				if (!url.trim()) return;
				setBusy(true);
				try {
					const r = await api<{ link: Link; existed: boolean }>("/api/links", {
						method: "POST",
						json: { url: url.trim() },
					});
					onDone(
						r.existed ? "Already saved." : "Saved. Fetching the page…",
						r.link.id,
					);
				} catch (err) {
					onError((err as Error).message);
				} finally {
					setBusy(false);
				}
			}}
		>
			<input
				className="field h-10 min-w-0 flex-1 px-3 text-[14px]"
				type="url"
				placeholder="Paste a link to save"
				aria-label="Link to save"
				value={url}
				onChange={(e) => setUrl(e.target.value)}
				// biome-ignore lint/a11y/noAutofocus: opened on purpose to type into
				autoFocus
			/>
			<button
				type="submit"
				className="btn btn-accent px-4 text-[14px]"
				disabled={!url.trim() || busy}
			>
				Save
			</button>
		</form>
	);
}

/** The picture for a link: its saved preview, else its kind on a tint. */
function Thumb({ link, size = 56 }: { link: Link; size?: number }) {
	const [ok, setOk] = useState(true);
	if (link.image && ok)
		return (
			<img
				src={link.image}
				alt=""
				className="thumb"
				style={{ width: size, height: size }}
				loading="lazy"
				onError={() => setOk(false)}
			/>
		);
	const kind = link.kind ?? "site";
	return (
		<span
			aria-hidden="true"
			className="thumb grid place-items-center"
			style={{
				width: size,
				height: size,
				background: `color-mix(in srgb, var(--k-${kind}) 14%, var(--card))`,
			}}
		>
			<KindIcon kind={kind} size={Math.round(size * 0.42)} />
		</span>
	);
}

/** Under the title: search hits, else tags, else the note or description. */
function ThirdLine({ link }: { link: Link }) {
	if (link.snippet)
		return (
			<div className="one-line text-[12.5px] muted">
				{snippetParts(link.snippet).map((p) =>
					p.hit ? (
						<mark key={p.key}>{p.text}</mark>
					) : (
						<span key={p.key}>{p.text}</span>
					),
				)}
			</div>
		);
	if (link.tags.length)
		return (
			<div className="one-line flex items-center gap-2 text-[12.5px] muted">
				{link.tags.slice(0, 2).map((t) => (
					<span key={t} className="inline-flex items-center gap-1">
						<span className="dot" style={{ background: tagColor(t) }} />
						{t}
					</span>
				))}
				{link.tags.length > 2 && (
					<span className="faint">+{link.tags.length - 2}</span>
				)}
			</div>
		);
	const text = link.note ?? link.description;
	return text ? (
		<div className="one-line text-[12.5px] faint">{text}</div>
	) : null;
}

function LinkRow({
	link,
	current,
	onPick,
}: {
	link: Link;
	current: boolean;
	onPick: () => void;
}) {
	return (
		<button
			id={`link-${link.id}`}
			type="button"
			className="link-row"
			aria-current={current}
			onClick={onPick}
		>
			<Thumb link={link} />
			<div className="min-w-0">
				<div className="flex gap-2 text-[12px] faint">
					<span className="one-line">{link.site}</span>
					{link.kept && (
						<span
							className="ml-auto shrink-0"
							style={{ color: "var(--t-kept)" }}
							title="Kept"
						>
							★
						</span>
					)}
					<span className={`tnum shrink-0 ${link.kept ? "" : "ml-auto"}`}>
						{shortDate(link.createdAt)}
					</span>
				</div>
				<div className="one-line text-[14.5px] font-semibold">
					{link.title ?? link.url}
				</div>
				{link.fetchStatus === "pending" ? (
					<div className="text-[12.5px] faint">Fetching the page…</div>
				) : (
					<ThirdLine link={link} />
				)}
			</div>
		</button>
	);
}

function LinkDetail({
	link,
	onBack,
	onTag,
	onSite,
	onChanged,
}: {
	link: Link;
	onBack: () => void;
	onTag: (tag: string) => void;
	onSite: (site: string) => void;
	onChanged: (next: Link | null) => void;
}) {
	const [editing, setEditing] = useState(false);
	const [title, setTitle] = useState(link.title ?? "");
	const [artist, setArtist] = useState(link.artist ?? "");
	const [allTheirs, setAllTheirs] = useState(true);
	const renaming =
		link.kind === "music" &&
		!!link.artist &&
		!!artist.trim() &&
		artist.trim() !== link.artist;
	const [note, setNote] = useState(link.note ?? "");
	const [tags, setTags] = useState(link.tags.join(", "));
	const [flash, setFlash] = useState<string | null>(null);
	const [imgOk, setImgOk] = useState(true);
	const kind = link.kind ?? "site";

	const say = (msg: string) => {
		setFlash(msg);
		setTimeout(() => setFlash(null), 1800);
	};

	async function save() {
		// One name for every album of theirs ("Dave" into "Santan Dave").
		if (renaming && allTheirs)
			await api("/api/artists/rename", {
				method: "POST",
				json: { from: link.artist, to: artist },
			});
		const next = await api<Link>(`/api/links/${link.id}`, {
			method: "PATCH",
			json: { title, note, tags, ...(kind === "music" ? { artist } : {}) },
		});
		onChanged(next);
		setEditing(false);
	}

	async function remove() {
		if (!confirm(`Delete “${link.title ?? link.url}”?`)) return;
		await api(`/api/links/${link.id}`, { method: "DELETE" });
		onChanged(null);
	}

	const quiet = "btn btn-quiet flex items-center gap-1.5 px-3 py-2 text-[14px]";

	return (
		<article className="mx-auto flex max-w-[760px] flex-col gap-4 px-4 pt-4 pb-10 min-[60rem]:px-8 min-[60rem]:pt-6">
			<button
				type="button"
				className="btn btn-quiet -ml-2 flex items-center gap-1 self-start px-2 py-1.5 text-[15px] min-[60rem]:hidden"
				onClick={onBack}
			>
				<Icon name="back" size={18} strokeWidth={2.4} />
				Links
			</button>

			{link.image && imgOk ? (
				<img
					src={link.image}
					alt=""
					onError={() => setImgOk(false)}
					className="w-full rounded-2xl object-cover"
					style={{
						aspectRatio: "1.9",
						boxShadow: "0 0 0 .5px rgba(0,0,0,.12), var(--shadow)",
						background: "var(--field)",
					}}
				/>
			) : (
				<div
					aria-hidden="true"
					className="grid w-full place-items-center rounded-2xl"
					style={{
						aspectRatio: "2.6",
						background: `color-mix(in srgb, var(--k-${kind}) 12%, var(--card))`,
						boxShadow: "0 0 0 1px var(--hairline)",
					}}
				>
					<KindIcon kind={kind} size={56} />
				</div>
			)}

			<div className="flex flex-wrap items-center gap-2 text-[13px] faint">
				<span
					className="label inline-flex items-center gap-1.5 rounded-md px-2 py-1"
					style={{
						background: "var(--accent-soft)",
						color: "var(--accent-text)",
					}}
				>
					<KindIcon kind={kind} size={12} />
					{KIND_LABELS[kind].one}
				</span>
				<button
					type="button"
					className="hover:underline"
					onClick={() => onSite(link.site)}
				>
					{link.site}
				</button>
			</div>

			{editing ? (
				<div className="flex flex-col gap-2">
					<input
						className="field h-11 px-3 text-[16px]"
						aria-label="Title"
						placeholder="Title"
						value={title}
						onChange={(e) => setTitle(e.target.value)}
					/>
					{kind === "music" && (
						<input
							className="field h-11 px-3 text-[15px]"
							aria-label="Artist"
							placeholder="Artist"
							value={artist}
							onChange={(e) => setArtist(e.target.value)}
						/>
					)}
					{renaming && (
						<label className="flex items-center gap-2 px-1 text-[13.5px] muted">
							<input
								type="checkbox"
								checked={allTheirs}
								onChange={(e) => setAllTheirs(e.target.checked)}
							/>
							Use “{artist.trim()}” for all of {link.artist}’s albums
						</label>
					)}
					<textarea
						className="field min-h-[80px] px-3 py-2 text-[15px]"
						aria-label="Note"
						placeholder="Why you saved it"
						value={note}
						onChange={(e) => setNote(e.target.value)}
					/>
					<TagInput
						className="field h-11 px-3 text-[15px]"
						value={tags}
						onChange={setTags}
					/>
					<div className="flex gap-2">
						<button
							type="button"
							className="btn btn-accent px-4 py-2"
							onClick={save}
						>
							Save
						</button>
						<button
							type="button"
							className="btn btn-quiet px-4 py-2"
							onClick={() => setEditing(false)}
						>
							Cancel
						</button>
					</div>
				</div>
			) : (
				<div>
					<h1 className="serif m-0 text-[30px] leading-[1.12] font-bold min-[60rem]:text-[34px]">
						{link.title ?? link.url}
					</h1>
					{link.artist && (
						<p className="mt-1 mb-0 text-[16px] muted">{link.artist}</p>
					)}
				</div>
			)}

			<div className="grid grid-cols-3 gap-2.5">
				<a
					href={link.url}
					target="_blank"
					rel="noreferrer"
					className="action btn btn-accent"
					onClick={() => noteOpened(link.id)}
				>
					<Icon name="open" size={18} />
					Open page
				</a>
				<button
					type="button"
					className="action btn"
					onClick={async () => {
						await navigator.clipboard.writeText(link.url);
						say("Link copied");
					}}
				>
					<Icon name="copy" size={18} />
					Copy link
				</button>
				<button
					type="button"
					className="action btn"
					onClick={async () => {
						await api("/api/items", {
							method: "POST",
							json: { text: link.url },
						});
						say("Sent to Drop");
					}}
				>
					<Icon name="phone" size={18} />
					Send to Drop
				</button>
			</div>
			<p
				aria-live="polite"
				className="-mt-2 h-4 text-center text-[13px]"
				style={{ color: "var(--accent-text)" }}
			>
				{flash}
			</p>

			{!editing && <ListensPanel link={link} onChanged={onChanged} />}
			{!editing && <KeepPanel link={link} onChanged={onChanged} />}

			{link.note && !editing && (
				<div>
					<div className="label mb-1.5">Your note</div>
					<p className="serif m-0 text-[17px] leading-[1.45] whitespace-pre-wrap italic muted">
						“{link.note}”
					</p>
				</div>
			)}

			<div className="index-card">
				<dl>
					<dt>URL</dt>
					<dd>
						<a
							href={link.url}
							target="_blank"
							rel="noreferrer"
							style={{ color: "inherit" }}
						>
							{link.url}
						</a>
					</dd>
					{link.description && (
						<>
							<dt>About</dt>
							<dd title={link.description}>{link.description}</dd>
						</>
					)}
					{kind === "music" && <AlbumRows link={link} onChanged={onChanged} />}
					<dt>Saved</dt>
					<dd>
						{new Date(link.createdAt).toLocaleString(undefined, {
							day: "numeric",
							month: "short",
							year: "numeric",
							hour: "2-digit",
							minute: "2-digit",
						})}
					</dd>
					<dt>From</dt>
					<dd>{link.device}</dd>
					<dt>Tags</dt>
					<dd className="flex items-center gap-1.5">
						{link.tags.length ? (
							link.tags.map((t) => (
								<button
									key={t}
									type="button"
									className="chip"
									style={{ lineHeight: 1.4 }}
									onClick={() => onTag(t)}
								>
									<span className="dot" style={{ background: tagColor(t) }} />
									{t}
								</button>
							))
						) : (
							<button
								type="button"
								className="faint underline"
								onClick={() => setEditing(true)}
							>
								None yet · add
							</button>
						)}
					</dd>
					<dt>In</dt>
					<dd>
						<CollectionsField link={link} />
					</dd>
					{link.fetchStatus !== "ok" && (
						<>
							<dt>Page</dt>
							<dd title={link.fetchError ?? ""}>
								{link.fetchStatus === "pending"
									? "Fetching…"
									: `Couldn't read it: ${link.fetchError ?? "unknown"}`}
							</dd>
						</>
					)}
				</dl>
			</div>

			<div className="flex flex-wrap gap-2 pt-1">
				<button
					type="button"
					className={quiet}
					onClick={() => setEditing(true)}
				>
					<Icon name="edit" size={16} />
					Edit
				</button>
				<button
					type="button"
					className={quiet}
					onClick={async () => {
						await api(`/api/links/${link.id}/refetch`, { method: "POST" });
						say("Fetching the page again…");
					}}
				>
					<Icon name="retry" size={16} />
					Fetch again
				</button>
				<button
					type="button"
					className={`${quiet} btn-danger ml-auto`}
					onClick={remove}
				>
					<Icon name="trash" size={16} />
					Delete
				</button>
			</div>
		</article>
	);
}

/** In an album's index card: what MusicBrainz or Deezer knows about it. */
function AlbumRows({
	link,
	onChanged,
}: {
	link: Link;
	onChanged: (next: Link) => void;
}) {
	const a = link.album;
	const act = async (action: "clear" | "retry") =>
		onChanged(
			await api<Link>(`/api/links/${link.id}/album`, {
				method: "POST",
				json: { action },
			}),
		);
	const quiet = "underline faint hover:no-underline";
	const source = a?.source === "deezer" ? "Deezer" : "MusicBrainz";

	if (!a || a.status === "pending")
		return (
			<>
				<dt>Album</dt>
				<dd className="faint">Looking it up…</dd>
			</>
		);
	if (a.status !== "found")
		return (
			<>
				<dt>Album</dt>
				<dd>
					<span className="faint">
						{a.status === "cleared"
							? "Not matched, as you asked"
							: a.status === "failed"
								? "Couldn't reach MusicBrainz or Deezer"
								: "Not found on MusicBrainz or Deezer"}
					</span>{" "}
					·{" "}
					<button type="button" className={quiet} onClick={() => act("retry")}>
						Look again
					</button>
				</dd>
			</>
		);
	const parts = [a.year, a.tracks ? `${a.tracks} tracks` : null].filter(
		Boolean,
	);
	return (
		<>
			{parts.length > 0 && (
				<>
					<dt>Released</dt>
					<dd className="tnum">{parts.join(" · ")}</dd>
				</>
			)}
			{a.label && (
				<>
					<dt>Label</dt>
					<dd>{a.label}</dd>
				</>
			)}
			<dt>Found on</dt>
			<dd>
				{a.url ? (
					<a
						href={a.url}
						target="_blank"
						rel="noreferrer"
						style={{ color: "inherit" }}
					>
						{source}
					</a>
				) : (
					source
				)}{" "}
				·{" "}
				<button type="button" className={quiet} onClick={() => act("clear")}>
					Not this album?
				</button>
			</dd>
		</>
	);
}
