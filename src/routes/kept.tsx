import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { Icon, KindIcon } from "../components/icons.tsx";
import {
	useCollections,
	useKeptYears,
	useLiveReload,
} from "../components/KeptSidebar.tsx";
import { api } from "../lib/drop.ts";
import {
	byMonth,
	type Collection,
	KIND_LABELS,
	momentUrl,
	monthLabel,
	noteOpened,
	type Link as SavedLink,
} from "../lib/links.ts";

interface Search {
	view?: "collections";
	year?: number;
	/** One collection. */
	c?: string;
	/** Open the new-collection field. */
	add?: 1;
}

export const Route = createFileRoute("/kept")({
	validateSearch: (s: Record<string, unknown>): Search => {
		const out: Search = {};
		if (s.view === "collections") out.view = "collections";
		const y = Number(s.year);
		if (Number.isInteger(y) && y > 1900 && y < 2200) out.year = y;
		if (typeof s.c === "string" && s.c) out.c = s.c;
		if (Number(s.add) === 1) out.add = 1;
		return out;
	},
	component: KeptPage,
});

function KeptPage() {
	const search = Route.useSearch();
	const navigate = useNavigate({ from: "/kept" });
	const showCollections = search.view === "collections";

	if (search.c) return <CollectionView id={search.c} />;

	return (
		<div className="mx-auto flex max-w-5xl flex-col gap-6 px-4 pt-6 pb-10 min-[60rem]:px-10 min-[60rem]:pt-10">
			<header className="flex flex-wrap items-end gap-x-6 gap-y-3">
				<div>
					<h1 className="page-title">Kept</h1>
					<p className="mt-1 text-[14px] muted">
						Things that stood out, by when they happened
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
							["Months", undefined],
							["Collections", "collections"],
						] as const
					).map(([label, view]) => {
						const on = search.view === view;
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
								onClick={() => navigate({ search: view ? { view } : {} })}
							>
								{label}
							</button>
						);
					})}
				</div>
			</header>

			{showCollections ? (
				<Collections adding={search.add === 1} />
			) : (
				<Months year={search.year} />
			)}
		</div>
	);
}

function Months({ year }: { year?: number }) {
	const years = useKeptYears();
	const [links, setLinks] = useState<SavedLink[] | null>(null);
	const [more, setMore] = useState(false);

	const load = useCallback(() => {
		api<{ links: SavedLink[]; more: boolean }>(
			`/api/kept?limit=200${year ? `&year=${year}` : ""}`,
		)
			.then((r) => {
				setLinks(r.links);
				setMore(r.more);
			})
			.catch(() => setLinks([]));
	}, [year]);
	useEffect(load, [load]);
	useLiveReload(load);

	async function loadMore() {
		const r = await api<{ links: SavedLink[]; more: boolean }>(
			`/api/kept?limit=200&offset=${links?.length ?? 0}${year ? `&year=${year}` : ""}`,
		);
		setLinks((prev) => [...(prev ?? []), ...r.links]);
		setMore(r.more);
	}

	if (!links) return null;
	return (
		<>
			{years.length > 1 && (
				<div className="-mt-2 flex flex-wrap gap-1.5 min-[60rem]:hidden">
					<Link to="/kept" className="chip" aria-pressed={!year}>
						All
					</Link>
					{years.map((y) => (
						<Link
							key={y.year}
							to="/kept"
							search={{ year: y.year }}
							className="chip tnum"
							aria-pressed={year === y.year}
						>
							{y.year}
						</Link>
					))}
				</div>
			)}
			{links.length === 0 && (
				<p className="py-12 text-center text-[14px] leading-relaxed muted">
					Nothing kept {year ? `in ${year}` : "yet"}.
					<br />
					Open a link and press <b>Keep</b>, or choose Keep when you share
					something to Tools from your phone.
				</p>
			)}
			{byMonth(links).map((g) => (
				<section key={g.month} aria-label={monthLabel(g.month)}>
					<h2 className="label mb-3 flex items-center gap-3">
						{monthLabel(g.month)} · {g.links.length} kept
						<span
							className="h-px flex-1"
							style={{ background: "var(--hairline)" }}
						/>
					</h2>
					<KeptGrid links={g.links} />
				</section>
			))}
			{more && (
				<button
					type="button"
					className="btn btn-quiet self-center px-4 py-2 text-[14px]"
					onClick={loadMore}
				>
					Earlier
				</button>
			)}
		</>
	);
}

function KeptGrid({
	links,
	onRemove,
}: {
	links: SavedLink[];
	onRemove?: (id: string) => void;
}) {
	return (
		<div className="grid grid-cols-2 gap-x-4 gap-y-6 sm:grid-cols-[repeat(auto-fill,minmax(168px,1fr))]">
			{links.map((l) => (
				<KeptCard
					key={l.id}
					link={l}
					onRemove={onRemove ? () => onRemove(l.id) : undefined}
				/>
			))}
		</div>
	);
}

function Cover({ link }: { link: SavedLink }) {
	const [ok, setOk] = useState(true);
	const kind = link.kind ?? "site";
	if (link.image && ok)
		return (
			<img
				src={link.image}
				alt=""
				loading="lazy"
				onError={() => setOk(false)}
				className="aspect-square w-full rounded-xl object-cover"
				style={{
					boxShadow: "0 0 0 .5px rgba(0,0,0,.12), var(--shadow)",
					background: "var(--field)",
				}}
			/>
		);
	return (
		<span
			aria-hidden="true"
			className="grid aspect-square w-full place-items-center rounded-xl"
			style={{
				background: `color-mix(in srgb, var(--k-${kind}) 14%, var(--card))`,
				boxShadow: "0 0 0 1px var(--hairline)",
			}}
		>
			<KindIcon kind={kind} size={40} />
		</span>
	);
}

function KeptCard({
	link,
	onRemove,
}: {
	link: SavedLink;
	onRemove?: () => void;
}) {
	const kind = link.kind ?? "site";
	const moment = link.kept?.moment;
	const jump = moment ? momentUrl(link.url, moment) : null;
	return (
		<article className="min-w-0">
			<Link
				to="/links"
				search={{ id: link.id }}
				className="block no-underline"
				style={{ color: "var(--text)" }}
			>
				<Cover link={link} />
				<div className="mt-2.5 line-clamp-2 text-[14px] leading-snug font-semibold">
					{link.title ?? link.url}
				</div>
				<div className="one-line mt-0.5 text-[12px] faint">
					{KIND_LABELS[kind].one} · {link.site}
				</div>
			</Link>
			{moment &&
				(jump ? (
					<a
						href={jump}
						target="_blank"
						rel="noreferrer"
						onClick={() => noteOpened(link.id)}
						className="mt-1.5 inline-flex items-center gap-1 rounded-md px-1.5 py-0.5 text-[12px] font-semibold no-underline tnum"
						style={{
							background: "var(--accent-soft)",
							color: "var(--accent-text)",
						}}
						title="Play from here"
					>
						▶ {moment}
					</a>
				) : (
					<div className="serif mt-1.5 line-clamp-2 text-[13px] muted">
						“{moment}”
					</div>
				))}
			{link.kept?.why && (
				<p className="mt-1.5 text-[13px] leading-snug muted">{link.kept.why}</p>
			)}
			{onRemove && (
				<button
					type="button"
					className="mt-1 text-[12px] faint hover:underline"
					onClick={onRemove}
				>
					Remove
				</button>
			)}
		</article>
	);
}

/** A 2×2 of the first pictures, topped up with kind tints. */
function Mosaic({ c, size = 76 }: { c: Collection; size?: number }) {
	const cells = [...c.covers];
	return (
		<span
			aria-hidden="true"
			className="grid shrink-0 grid-cols-2 gap-[2px] overflow-hidden"
			style={{ width: size, height: size, borderRadius: 12 }}
		>
			{[0, 1, 2, 3].map((i) =>
				cells[i] ? (
					<img
						key={cells[i]}
						src={cells[i]}
						alt=""
						className="h-full w-full object-cover"
					/>
				) : (
					<span
						key={`blank-${i}`}
						style={{
							background: `color-mix(in srgb, var(--k-${c.kinds[i % Math.max(c.kinds.length, 1)] ?? "site"}) 16%, var(--field))`,
						}}
					/>
				),
			)}
		</span>
	);
}

function describe(c: Collection): string {
	const n = `${c.count} ${c.count === 1 ? "thing" : "things"}`;
	if (!c.kinds.length) return n;
	const kinds = c.kinds
		.slice(0, 3)
		.map((k) => KIND_LABELS[k].many.toLowerCase());
	return `${n} · ${kinds.join(", ")}`;
}

function Collections({ adding }: { adding: boolean }) {
	const { collections, reload } = useCollections();
	const navigate = useNavigate({ from: "/kept" });
	const [open, setOpen] = useState(adding);
	const [name, setName] = useState("");
	useEffect(() => setOpen(adding), [adding]);

	async function create(e: React.FormEvent) {
		e.preventDefault();
		if (!name.trim()) return;
		const c = await api<Collection>("/api/collections", {
			method: "POST",
			json: { name },
		});
		setName("");
		setOpen(false);
		reload();
		navigate({ search: { c: c.id } });
	}

	return (
		<div className="grid gap-3 sm:grid-cols-2">
			{collections.map((c) => (
				<Link
					key={c.id}
					to="/kept"
					search={{ c: c.id }}
					className="tile flex-row items-center gap-3.5 p-3"
					style={{ flexDirection: "row", minHeight: 0, gap: 14 }}
				>
					<Mosaic c={c} />
					<span className="min-w-0">
						<span className="serif one-line block text-[18px] font-bold">
							{c.name}
						</span>
						<span className="one-line block text-[12.5px] faint">
							{describe(c)}
						</span>
					</span>
				</Link>
			))}
			{open ? (
				<form
					className="tile flex-row items-center gap-2 p-3"
					style={{ flexDirection: "row", minHeight: 0, gap: 14 }}
					onSubmit={create}
				>
					<input
						className="field h-11 min-w-0 flex-1 px-3 text-[15px]"
						placeholder="Name, like “Things to rewatch”"
						aria-label="Collection name"
						value={name}
						onChange={(e) => setName(e.target.value)}
						// biome-ignore lint/a11y/noAutofocus: opened on purpose to type into
						autoFocus
					/>
					<button
						type="submit"
						className="btn btn-accent h-11 px-4 text-[14px]"
						disabled={!name.trim()}
					>
						Make
					</button>
				</form>
			) : (
				<button
					type="button"
					className="flex min-h-[76px] items-center justify-center gap-2 rounded-2xl text-[14px] font-semibold"
					style={{
						border: "1.5px dashed var(--hairline)",
						color: "var(--text-2)",
					}}
					onClick={() => setOpen(true)}
				>
					<Icon name="plus" size={16} />
					New collection
				</button>
			)}
			{collections.length === 0 && !open && (
				<p className="text-[13.5px] muted sm:col-span-2">
					Group things across kinds: a playlist of talks, books for a trip,
					things to rewatch. Add to one from any link's details.
				</p>
			)}
		</div>
	);
}

function CollectionView({ id }: { id: string }) {
	const navigate = useNavigate({ from: "/kept" });
	const [data, setData] = useState<{
		collection: Collection;
		links: SavedLink[];
	} | null>(null);
	const [missing, setMissing] = useState(false);
	const [renaming, setRenaming] = useState(false);
	const [ordering, setOrdering] = useState(false);
	const [name, setName] = useState("");

	const load = useCallback(() => {
		api<{ collection: Collection; links: SavedLink[] }>(
			`/api/collections/${id}`,
		)
			.then((r) => {
				setData(r);
				setMissing(false);
			})
			.catch(() => setMissing(true));
	}, [id]);
	useEffect(load, [load]);
	useLiveReload(load);

	const back = () => navigate({ search: { view: "collections" } });

	if (missing)
		return (
			<div className="mx-auto max-w-5xl px-4 pt-10 min-[60rem]:px-10">
				<p className="muted">That collection is gone.</p>
				<button type="button" className="btn mt-3 px-4 py-2" onClick={back}>
					Collections
				</button>
			</div>
		);
	if (!data) return null;
	const c = data.collection;

	return (
		<div className="mx-auto flex max-w-5xl flex-col gap-5 px-4 pt-4 pb-10 min-[60rem]:px-10 min-[60rem]:pt-8">
			<button
				type="button"
				className="btn btn-quiet -ml-2 flex items-center gap-1 self-start px-2 py-1.5 text-[15px]"
				onClick={back}
			>
				<Icon name="back" size={18} strokeWidth={2.4} />
				Collections
			</button>
			<header className="flex flex-wrap items-center gap-4">
				<Mosaic c={c} size={88} />
				{renaming ? (
					<form
						className="flex min-w-0 flex-1 gap-2"
						onSubmit={async (e) => {
							e.preventDefault();
							await api(`/api/collections/${id}`, {
								method: "PATCH",
								json: { name },
							});
							setRenaming(false);
							load();
						}}
					>
						<input
							className="field h-11 min-w-0 flex-1 px-3 text-[17px]"
							aria-label="Collection name"
							value={name}
							onChange={(e) => setName(e.target.value)}
							// biome-ignore lint/a11y/noAutofocus: opened on purpose to type into
							autoFocus
						/>
						<button
							type="submit"
							className="btn btn-accent px-4"
							disabled={!name.trim()}
						>
							Save
						</button>
					</form>
				) : (
					<div className="min-w-0 flex-1">
						<h1 className="page-title">{c.name}</h1>
						<p className="mt-1 text-[13.5px] muted">{describe(c)}</p>
					</div>
				)}
				{!renaming && ordering && (
					<button
						type="button"
						className="btn btn-accent px-4 py-2 text-[14px]"
						onClick={() => setOrdering(false)}
					>
						Done
					</button>
				)}
				{!renaming && !ordering && (
					<div className="flex flex-wrap gap-1">
						{data.links.length > 1 && (
							<button
								type="button"
								className="btn btn-quiet flex items-center gap-1.5 px-3 py-2 text-[14px]"
								onClick={() => setOrdering(true)}
							>
								<Icon name="grip" size={16} strokeWidth={2.8} />
								Reorder
							</button>
						)}
						<button
							type="button"
							className="btn btn-quiet flex items-center gap-1.5 px-3 py-2 text-[14px]"
							onClick={() => {
								setName(c.name);
								setRenaming(true);
							}}
						>
							<Icon name="edit" size={16} />
							Rename
						</button>
						<button
							type="button"
							className="btn btn-quiet btn-danger flex items-center gap-1.5 px-3 py-2 text-[14px]"
							onClick={async () => {
								if (
									!confirm(
										`Delete the collection “${c.name}”? The links in it stay.`,
									)
								)
									return;
								await api(`/api/collections/${id}`, { method: "DELETE" });
								back();
							}}
						>
							<Icon name="trash" size={16} />
							Delete
						</button>
					</div>
				)}
			</header>
			{data.links.length === 0 ? (
				<p className="py-10 text-center text-[14px] muted">
					Empty for now. Open any link and choose “Add to collection”.
				</p>
			) : ordering ? (
				<Reorder
					links={data.links}
					onOrder={async (order) => {
						setData({
							...data,
							links: order.map(
								(lid) => data.links.find((l) => l.id === lid) as SavedLink,
							),
						});
						await api(`/api/collections/${id}`, {
							method: "PATCH",
							json: { order },
						});
					}}
				/>
			) : (
				<KeptGrid
					links={data.links}
					onRemove={async (linkId) => {
						await api(`/api/collections/${id}/items/${linkId}`, {
							method: "DELETE",
						});
						load();
					}}
				/>
			)}
		</div>
	);
}

/** Reorder a collection: drag rows on the Mac, or the arrows anywhere. */
function Reorder({
	links,
	onOrder,
}: {
	links: SavedLink[];
	onOrder: (ids: string[]) => void;
}) {
	const [dragging, setDragging] = useState<string | null>(null);
	// What's shown: follows the saved order, except mid-drag.
	const [ids, setIds] = useState(() => links.map((l) => l.id));
	const saved = links.map((l) => l.id).join();
	useEffect(() => {
		if (!dragging) setIds(saved.split(","));
	}, [saved, dragging]);
	const byId = new Map(links.map((l) => [l.id, l]));
	const shown = ids.flatMap((x) => byId.get(x) ?? []);

	function move(from: number, to: number, save = true) {
		if (to < 0 || to >= ids.length || from === to) return;
		const next = [...ids];
		const [x] = next.splice(from, 1);
		next.splice(to, 0, x);
		setIds(next);
		if (save) onOrder(next);
	}

	return (
		<ol className="flex max-w-xl flex-col gap-1.5" aria-label="Order">
			{shown.map((l, i) => (
				<li
					key={l.id}
					draggable
					onDragStart={(e) => {
						setDragging(l.id);
						e.dataTransfer.effectAllowed = "move";
					}}
					onDragEnd={() => {
						setDragging(null);
						if (ids.join() !== saved) onOrder(ids);
					}}
					onDragOver={(e) => {
						e.preventDefault();
						if (!dragging || dragging === l.id) return;
						move(ids.indexOf(dragging), i, false);
					}}
					className="flex items-center gap-3 rounded-xl p-2 pr-1.5"
					style={{
						background: "var(--card)",
						boxShadow:
							dragging === l.id
								? "0 0 0 2px var(--ring), var(--shadow)"
								: "0 0 0 1px var(--hairline)",
						opacity: dragging === l.id ? 0.7 : 1,
						cursor: "grab",
					}}
				>
					<span className="faint hidden min-[60rem]:inline">
						<Icon name="grip" size={18} strokeWidth={2.8} />
					</span>
					<span className="tnum w-5 text-right text-[12px] faint">{i + 1}</span>
					<span className="h-11 w-11 shrink-0 overflow-hidden rounded-lg">
						<Cover link={l} />
					</span>
					<span className="one-line min-w-0 flex-1 text-[14.5px] font-semibold">
						{l.title ?? l.url}
					</span>
					<button
						type="button"
						aria-label={`Move “${l.title ?? l.site}” up`}
						className="btn btn-quiet grid h-10 w-10 place-items-center"
						disabled={i === 0}
						onClick={() => move(i, i - 1)}
					>
						<Icon name="up" size={18} strokeWidth={2.4} />
					</button>
					<button
						type="button"
						aria-label={`Move “${l.title ?? l.site}” down`}
						className="btn btn-quiet grid h-10 w-10 place-items-center"
						disabled={i === shown.length - 1}
						onClick={() => move(i, i + 1)}
					>
						<Icon name="down" size={18} strokeWidth={2.4} />
					</button>
				</li>
			))}
		</ol>
	);
}
