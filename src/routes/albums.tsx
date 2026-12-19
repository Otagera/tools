import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Cover } from "../components/Cover.tsx";
import { Icon } from "../components/icons.tsx";
import { useLiveReload } from "../components/KeptSidebar.tsx";
import { api } from "../lib/drop.ts";
import {
	byDayMonth,
	dayLabel,
	monthLabel,
	noteOpened,
	type Link as SavedLink,
	today,
} from "../lib/links.ts";

/**
 * Albums: the music links, as a list to get to and a record of what was
 * heard and when. Kept is still where the ones that stood out go.
 */

interface Search {
	tab?: "listened";
}

export const Route = createFileRoute("/albums")({
	validateSearch: (s: Record<string, unknown>): Search =>
		s.tab === "listened" ? { tab: "listened" } : {},
	component: AlbumsPage,
});

type List = { links: SavedLink[]; more: boolean };

function useAlbums() {
	const [later, setLater] = useState<List | null>(null);
	const [done, setDone] = useState<List | null>(null);
	const load = useCallback(() => {
		api<List>("/api/links?kind=music&done=0&limit=200")
			.then(setLater)
			.catch(() => setLater({ links: [], more: false }));
		api<List>("/api/links?kind=music&done=1&limit=200")
			.then(setDone)
			.catch(() => setDone({ links: [], more: false }));
	}, []);
	useEffect(load, [load]);
	useLiveReload(load);
	return { later, done, reload: load };
}

function AlbumsPage() {
	const { tab } = Route.useSearch();
	const navigate = useNavigate({ from: "/albums" });
	const { later, done, reload } = useAlbums();
	const listened = tab === "listened";

	async function mark(id: string, on: boolean) {
		await api(`/api/links/${id}/done`, {
			method: on ? "PUT" : "DELETE",
			json: on ? { day: today() } : undefined,
		});
		reload();
	}

	return (
		<div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 pt-6 pb-10 min-[60rem]:px-10 min-[60rem]:pt-10">
			<header className="flex flex-wrap items-end gap-x-6 gap-y-3">
				<div>
					<h1 className="page-title">Albums</h1>
					<p className="mt-1 text-[14px] muted">
						What to listen to, and everything you've heard
					</p>
				</div>
				<div
					role="tablist"
					aria-label="Show"
					className="ml-auto flex rounded-[10px] p-0.5"
					style={{ background: "var(--field)" }}
				>
					{(
						[
							["To listen", undefined, later],
							["Listened", "listened", done],
						] as const
					).map(([label, t, list]) => {
						const on = tab === t;
						return (
							<button
								key={label}
								type="button"
								role="tab"
								aria-selected={on}
								className="rounded-[8px] px-4 py-1.5 text-[13.5px] font-semibold"
								style={
									on
										? { background: "var(--card)", boxShadow: "var(--shadow)" }
										: { color: "var(--text-2)" }
								}
								onClick={() => navigate({ search: t ? { tab: t } : {} })}
							>
								{label}
								{list && (
									<span className="tnum ml-1.5 font-normal faint">
										{list.links.length}
										{list.more ? "+" : ""}
									</span>
								)}
							</button>
						);
					})}
				</div>
			</header>

			{listened ? (
				done && <Listened links={done.links} onUndo={(id) => mark(id, false)} />
			) : (
				<>
					<AddAlbum onAdded={reload} />
					{later && (
						<ToListen links={later.links} onDone={(id) => mark(id, true)} />
					)}
				</>
			)}
		</div>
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
		<form className="-mt-1 flex flex-col gap-1.5" onSubmit={add}>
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

function ToListen({
	links,
	onDone,
}: {
	links: SavedLink[];
	onDone: (id: string) => void;
}) {
	if (!links.length)
		return (
			<p className="py-12 text-center text-[14px] leading-relaxed muted">
				Nothing waiting.
				<br />
				Paste an album link above, or share one to Tools from your phone.
			</p>
		);
	return (
		<Grid>
			{links.map((l) => (
				<AlbumCard key={l.id} link={l}>
					<button
						type="button"
						className="btn mt-2 flex w-full items-center justify-center gap-1.5 py-2 text-[13px]"
						style={{ background: "var(--field)", color: "var(--text)" }}
						onClick={() => onDone(l.id)}
					>
						<Icon name="check" size={15} strokeWidth={2.4} />
						Listened
					</button>
				</AlbumCard>
			))}
		</Grid>
	);
}

function Listened({
	links,
	onUndo,
}: {
	links: SavedLink[];
	onUndo: (id: string) => void;
}) {
	if (!links.length)
		return (
			<p className="py-12 text-center text-[14px] leading-relaxed muted">
				Nothing listened to yet.
				<br />
				Press <b>Listened</b> on an album when you've played it.
			</p>
		);
	return (
		<>
			{byDayMonth(links, (l) => l.doneOn ?? "").map((g) => (
				<section key={g.month} aria-label={monthLabel(g.month)}>
					<h2 className="label mb-3 flex items-center gap-3">
						{monthLabel(g.month)} · {g.items.length}{" "}
						{g.items.length === 1 ? "album" : "albums"}
						<span
							className="h-px flex-1"
							style={{ background: "var(--hairline)" }}
						/>
					</h2>
					<Grid>
						{g.items.map((l) => (
							<AlbumCard key={l.id} link={l}>
								<div className="mt-1 flex items-center gap-1.5 text-[12px] faint">
									{l.kept && (
										<span title="Kept" style={{ color: "var(--t-kept)" }}>
											<Icon name="kept" size={12} strokeWidth={2.4} />
										</span>
									)}
									<span className="tnum">
										{dayLabel(l.doneOn ?? "").replace(/ \d{4}$/, "")}
									</span>
									<button
										type="button"
										className="ml-auto hover:underline"
										onClick={() => onUndo(l.id)}
									>
										Not yet
									</button>
								</div>
							</AlbumCard>
						))}
					</Grid>
				</section>
			))}
		</>
	);
}

function Grid({ children }: { children: React.ReactNode }) {
	return (
		<div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))]">
			{children}
		</div>
	);
}

/** The cover plays it; the title opens its details (keep, note, tags). */
function AlbumCard({
	link,
	children,
}: {
	link: SavedLink;
	children?: React.ReactNode;
}) {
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
				className="mt-2.5 block no-underline"
				style={{ color: "var(--text)" }}
			>
				<span className="line-clamp-2 text-[14px] leading-snug font-semibold">
					{link.title ?? link.url}
				</span>
				<span className="one-line mt-0.5 block text-[12.5px] muted">
					{link.artist ?? link.site}
				</span>
			</Link>
			{children}
		</article>
	);
}
