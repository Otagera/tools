import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Cover } from "../components/Cover.tsx";
import { Icon } from "../components/icons.tsx";
import { useLiveReload } from "../components/KeptSidebar.tsx";
import { api } from "../lib/drop.ts";
import {
	monthLabel,
	noteOpened,
	roughLabel,
	type Link as SavedLink,
	today,
} from "../lib/links.ts";

/**
 * Albums: every album heard, newest listen first, with the thoughts from
 * each listen. And the ones not listened to yet. Kept is still where the
 * ones that stood out go.
 */

const STATUSES = ["all", "later", "listened", "nothoughts", "kept"] as const;
type Status = (typeof STATUSES)[number];
const STATUS_LABEL: Record<Status, string> = {
	all: "All",
	later: "To listen",
	listened: "Listened",
	nothoughts: "No thoughts yet",
	kept: "Kept",
};

interface Search {
	status?: Exclude<Status, "all">;
	artist?: string;
	year?: string;
	/** Released in this decade: "1990". */
	decade?: string;
	q?: string;
}

export const Route = createFileRoute("/albums")({
	validateSearch: (s: Record<string, unknown>): Search => {
		const out: Search = {};
		if (STATUSES.includes(s.status as Status) && s.status !== "all")
			out.status = s.status as Search["status"];
		if (typeof s.artist === "string" && s.artist) out.artist = s.artist;
		const year = String(s.year ?? "");
		if (/^\d{4}$/.test(year)) out.year = year;
		const decade = String(s.decade ?? "");
		if (/^\d{3}0$/.test(decade)) out.decade = decade;
		if (typeof s.q === "string" && s.q) out.q = s.q;
		return out;
	},
	component: AlbumsPage,
});

interface Albums {
	albums: SavedLink[];
	more: boolean;
	counts: Record<Status, number>;
	artists: { name: string; count: number }[];
	years: { year: string; count: number }[];
	decades: { decade: string; count: number }[];
}

function useAlbums(search: Search) {
	const [data, setData] = useState<Albums | null>(null);
	const qs = new URLSearchParams(
		Object.entries(search).filter(([, v]) => v) as [string, string][],
	).toString();
	const load = useCallback(() => {
		api<Albums>(`/api/albums?limit=500${qs ? `&${qs}` : ""}`)
			.then(setData)
			.catch(() => {});
	}, [qs]);
	useEffect(load, [load]);
	useLiveReload(load);
	return { data, reload: load };
}

function AlbumsPage() {
	const search = Route.useSearch();
	const navigate = useNavigate({ from: "/albums" });
	const { data, reload } = useAlbums(search);
	const set = useCallback(
		(patch: Partial<Search>) =>
			navigate({ search: (s) => ({ ...s, ...patch }), replace: true }),
		[navigate],
	);
	const setQ = useCallback((q: string) => set({ q: q || undefined }), [set]);

	async function listened(id: string) {
		await api(`/api/links/${id}/listens`, {
			method: "POST",
			json: { on: today() },
		});
		reload();
	}

	const filtered = !!(
		search.status ||
		search.artist ||
		search.year ||
		search.decade ||
		search.q
	);

	return (
		<div className="mx-auto flex max-w-5xl flex-col gap-5 px-4 pt-6 pb-10 min-[60rem]:px-10 min-[60rem]:pt-10">
			<header>
				<h1 className="page-title">Albums</h1>
				<p className="mt-1 text-[14px] muted">
					Everything you've heard, and what you thought each time
				</p>
			</header>

			<AddAlbum onAdded={reload} />

			<div className="flex flex-col gap-2.5">
				<SearchBox value={search.q ?? ""} onChange={setQ} />
				<ChipRow label="Status">
					{STATUSES.map((s) => (
						<button
							key={s}
							type="button"
							className="chip shrink-0"
							aria-pressed={(search.status ?? "all") === s}
							onClick={() => set({ status: s === "all" ? undefined : s })}
						>
							{STATUS_LABEL[s]}
							{data && (
								<span className="tnum ml-1 font-normal opacity-60">
									{data.counts[s]}
								</span>
							)}
						</button>
					))}
				</ChipRow>
				{!!data?.artists.length && (
					<ChipRow label="Artist">
						<button
							type="button"
							className="chip shrink-0"
							aria-pressed={!search.artist}
							onClick={() => set({ artist: undefined })}
						>
							All artists
						</button>
						{data.artists.map((a) => (
							<button
								key={a.name}
								type="button"
								className="chip shrink-0"
								aria-pressed={
									search.artist?.toLowerCase() === a.name.toLowerCase()
								}
								onClick={() => set({ artist: a.name })}
							>
								{a.name}
								{a.count > 1 && (
									<span className="tnum ml-1 font-normal opacity-60">
										{a.count}
									</span>
								)}
							</button>
						))}
					</ChipRow>
				)}
				{!!data && data.years.length > 1 && (
					<ChipRow label="Year listened">
						<button
							type="button"
							className="chip shrink-0"
							aria-pressed={!search.year}
							onClick={() => set({ year: undefined })}
						>
							Any year
						</button>
						{data.years.map((y) => (
							<button
								key={y.year}
								type="button"
								className="chip tnum shrink-0"
								aria-pressed={search.year === y.year}
								onClick={() => set({ year: y.year })}
							>
								{y.year}
							</button>
						))}
					</ChipRow>
				)}
				{!!data && data.decades.length > 1 && (
					<ChipRow label="Released">
						<button
							type="button"
							className="chip shrink-0"
							aria-pressed={!search.decade}
							onClick={() => set({ decade: undefined })}
						>
							Released any time
						</button>
						{data.decades.map((d) => (
							<button
								key={d.decade}
								type="button"
								className="chip tnum shrink-0"
								aria-pressed={search.decade === d.decade}
								onClick={() => set({ decade: d.decade })}
							>
								{d.decade}s
								<span className="tnum ml-1 font-normal opacity-60">
									{d.count}
								</span>
							</button>
						))}
					</ChipRow>
				)}
			</div>

			{data && data.albums.length === 0 && (
				<p className="py-12 text-center text-[14px] leading-relaxed muted">
					{filtered ? (
						<>
							Nothing matches.{" "}
							<button
								type="button"
								className="underline"
								onClick={() => navigate({ search: {}, replace: true })}
							>
								Show all albums
							</button>
						</>
					) : (
						<>
							No albums yet.
							<br />
							Paste an album link above, or share one to Tools from your phone.
						</>
					)}
				</p>
			)}

			{data &&
				groups(data.albums).map((g) => (
					<section key={g.key} aria-label={g.label}>
						<h2 className="label mb-3 flex items-center gap-3">
							{g.label} · {g.items.length}
							<span
								className="h-px flex-1"
								style={{ background: "var(--hairline)" }}
							/>
						</h2>
						<div className="grid grid-cols-2 gap-x-4 gap-y-7 sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))]">
							{g.items.map((l) => (
								<AlbumCard
									key={l.id}
									link={l}
									onArtist={(artist) => set({ artist })}
									onListened={() => listened(l.id)}
								/>
							))}
						</div>
					</section>
				))}
		</div>
	);
}

/** By the newest listen's month; a year-only one by its year; then the rest. */
function groups(albums: SavedLink[]) {
	const out: { key: string; label: string; items: SavedLink[] }[] = [];
	for (const l of albums) {
		const last = l.listens.last;
		const key = !l.listens.count
			? "later"
			: !last
				? "undated"
				: last.length === 4
					? last
					: last.slice(0, 7);
		const label =
			key === "later"
				? "To listen"
				: key === "undated"
					? "A while back"
					: key.length === 4
						? `${key}, sometime`
						: monthLabel(key);
		const g = out[out.length - 1];
		if (g?.key === key) g.items.push(l);
		else out.push({ key, label, items: [l] });
	}
	return out;
}

function ChipRow({
	label,
	children,
}: {
	label: string;
	children: React.ReactNode;
}) {
	return (
		<div
			data-label={label}
			className="-mx-4 flex gap-1.5 overflow-x-auto px-4 pb-0.5 [scrollbar-width:none] min-[60rem]:mx-0 min-[60rem]:flex-wrap min-[60rem]:px-0"
		>
			{children}
		</div>
	);
}

function SearchBox({
	value,
	onChange,
}: {
	value: string;
	onChange: (q: string) => void;
}) {
	const [text, setText] = useState(value);
	useEffect(() => setText(value), [value]);
	useEffect(() => {
		if (text.trim() === value) return;
		const t = setTimeout(() => onChange(text.trim()), 250);
		return () => clearTimeout(t);
	}, [text, value, onChange]);
	return (
		<label className="field flex h-11 items-center gap-2 px-3">
			<span className="faint">
				<Icon name="search" size={17} />
			</span>
			<input
				type="search"
				className="min-w-0 flex-1 bg-transparent text-[15px] outline-none"
				placeholder="Search albums, artists and your thoughts"
				aria-label="Search albums"
				value={text}
				onChange={(e) => setText(e.target.value)}
			/>
		</label>
	);
}

function AddAlbum({ onAdded }: { onAdded: () => void }) {
	const [url, setUrl] = useState("");
	const [msg, setMsg] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	async function add(e: React.FormEvent) {
		e.preventDefault();
		if (!url.trim()) return;
		setBusy(true);
		setMsg(null);
		try {
			const r = await api<{ link: SavedLink; existed: boolean }>("/api/links", {
				method: "POST",
				json: { url },
			});
			setUrl("");
			setMsg(
				r.link.kind && r.link.kind !== "music"
					? "Saved to Links, but it doesn't look like music."
					: r.existed
						? "You'd already saved that one."
						: null,
			);
			onAdded();
		} catch (error) {
			setMsg(error instanceof Error ? error.message : "Couldn't save that.");
		} finally {
			setBusy(false);
		}
	}

	return (
		<form className="flex flex-col gap-1.5" onSubmit={add}>
			<div className="flex gap-2">
				<input
					className="field h-11 min-w-0 flex-1 px-3 text-[15px]"
					placeholder="Paste an album link from YT Music, Spotify…"
					aria-label="Album link"
					inputMode="url"
					value={url}
					onChange={(e) => setUrl(e.target.value)}
				/>
				<button
					type="submit"
					className="btn btn-accent h-11 px-4 text-[14px]"
					disabled={!url.trim() || busy}
				>
					Add
				</button>
			</div>
			{msg && (
				<p aria-live="polite" className="m-0 text-[13px] muted">
					{msg}
				</p>
			)}
		</form>
	);
}

/** The cover plays it; the title opens its details (listens, thoughts, keep). */
function AlbumCard({
	link,
	onArtist,
	onListened,
}: {
	link: SavedLink;
	onArtist: (artist: string) => void;
	onListened: () => void;
}) {
	const { count, last, thoughts } = link.listens;
	return (
		<article className="min-w-0">
			<a
				href={link.url}
				target="_blank"
				rel="noreferrer"
				onClick={() => noteOpened(link.id)}
				className="block"
				title={`Play on ${link.site}`}
			>
				<Cover link={link} />
			</a>
			<Link
				to="/links"
				search={{ id: link.id }}
				className="mt-2.5 line-clamp-2 block text-[14px] leading-snug font-semibold no-underline"
				style={{ color: "var(--text)" }}
			>
				{link.title ?? link.url}
			</Link>
			{link.artist ? (
				<button
					type="button"
					className="one-line mt-0.5 block max-w-full text-left text-[12.5px] muted hover:underline"
					onClick={() => onArtist(link.artist as string)}
				>
					{link.artist}
					{link.album?.year && (
						<span className="tnum faint"> · {link.album.year}</span>
					)}
				</button>
			) : (
				<span className="one-line mt-0.5 block text-[12.5px] muted">
					{link.site}
				</span>
			)}
			{count > 0 ? (
				<>
					<div className="mt-1 flex items-center gap-1.5 text-[12px] faint">
						{link.kept && (
							<span title="Kept" style={{ color: "var(--t-kept)" }}>
								<Icon name="kept" size={12} strokeWidth={2.4} />
							</span>
						)}
						<span className="tnum">{roughLabel(last, true)}</span>
						{count > 1 && <span className="tnum">· ×{count}</span>}
					</div>
					{thoughts ? (
						<Link
							to="/links"
							search={{ id: link.id }}
							className="serif mt-1.5 line-clamp-3 block text-[13.5px] leading-snug no-underline muted"
						>
							“{thoughts}”
						</Link>
					) : (
						<Link
							to="/links"
							search={{ id: link.id }}
							className="mt-1.5 inline-block text-[12.5px] no-underline"
							style={{ color: "var(--accent-text)" }}
						>
							+ Your thoughts
						</Link>
					)}
				</>
			) : (
				<button
					type="button"
					className="btn mt-2 flex w-full items-center justify-center gap-1.5 py-2 text-[13px]"
					style={{ background: "var(--field)", color: "var(--text)" }}
					onClick={onListened}
				>
					<Icon name="check" size={15} strokeWidth={2.4} />
					Listened today
				</button>
			)}
		</article>
	);
}
