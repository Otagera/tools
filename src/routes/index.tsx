import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { AppGlyphIcon, ToolIcon } from "../components/icons.tsx";
import { MemoryRow, Story, useMemories } from "../components/Memories.tsx";
import { APPS } from "../lib/apps.ts";
import { api, type DropItem, timeAgo } from "../lib/drop.ts";
import type { Link as SavedLink } from "../lib/links.ts";
import type { Folder } from "../lib/research.ts";

export const Route = createFileRoute("/")({
	validateSearch: (s: Record<string, unknown>): { m?: string } =>
		typeof s.m === "string" && s.m ? { m: s.m } : {},
	component: Home,
});

const DAYS = "Sun Mon Tue Wed Thu Fri Sat".split(" ");
const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** What each tool's tile says: one current line, so the tile is worth a look. */
function useTileLines() {
	const [drop, setDrop] = useState<string | null>(null);
	const [links, setLinks] = useState<string | null>(null);
	const [kept, setKept] = useState<string | null>(null);
	const [albums, setAlbums] = useState<string | null>(null);
	const [research, setResearch] = useState<string | null>(null);

	useEffect(() => {
		api<{ items: DropItem[] }>("/api/items?limit=1")
			.then((r) => {
				const it = r.items[0];
				if (!it) return setDrop("Nothing yet");
				const what =
					it.kind === "file"
						? "A file"
						: /^https?:\/\/\S+$/.test((it.text ?? "").trim())
							? "A link"
							: "Text";
				setDrop(`${what} from ${it.device} · ${timeAgo(it.createdAt)}`);
			})
			.catch(() => {});
		api<{ links: SavedLink[]; total: number }>("/api/links?limit=50")
			.then((r) => {
				const today = new Date().toDateString();
				const n = r.links.filter(
					(l) => new Date(l.createdAt).toDateString() === today,
				).length;
				setLinks(
					n
						? `${n} saved today`
						: r.total
							? `${r.total} saved`
							: "Save your first",
				);
			})
			.catch(() => {});
		api<{ links: SavedLink[]; total: number }>("/api/kept?limit=60")
			.then((r) => {
				const month = new Date().toISOString().slice(0, 7);
				const n = r.links.filter((l) =>
					l.kept?.happenedOn.startsWith(month),
				).length;
				setKept(
					n
						? `${n} this month`
						: r.total
							? `${r.total} kept`
							: "What stood out",
				);
			})
			.catch(() => {});
		api<{ albums: SavedLink[]; counts: { all: number; later: number } }>(
			"/api/albums?limit=60",
		)
			.then((r) => {
				const month = new Date().toISOString().slice(0, 7);
				const n = r.albums.filter((l) =>
					l.listens.last?.startsWith(month),
				).length;
				setAlbums(
					n
						? `${n} heard this month`
						: r.counts.all
							? `${r.counts.all} albums`
							: "What you've heard",
				);
			})
			.catch(() => {});
		api<Folder[]>("/api/research")
			.then((r) => {
				const open = r.filter((f) => f.status === "open").length;
				setResearch(
					open
						? `${open} to buy`
						: r.length
							? `${r.length} researched`
							: "Where to buy it",
				);
			})
			.catch(() => {});
	}, []);

	return { drop, links, kept, albums, research };
}

function Home() {
	const lines = useTileLines();
	const { m } = Route.useSearch();
	const navigate = useNavigate({ from: "/" });
	const { memories, reload } = useMemories();
	const open = memories.find((x) => x.id === m);
	const [today, setToday] = useState("");
	useEffect(() => {
		const d = new Date();
		setToday(`${DAYS[d.getDay()]} ${d.getDate()} ${MONTHS[d.getMonth()]}`);
	}, []);

	const tools = [
		{ to: "/drop", name: "Drop", icon: "drop", line: lines.drop },
		{ to: "/links", name: "Links", icon: "links", line: lines.links },
		{ to: "/kept", name: "Kept", icon: "kept", line: lines.kept },
		{ to: "/albums", name: "Albums", icon: "albums", line: lines.albums },
		{
			to: "/research",
			name: "Research",
			icon: "research",
			line: lines.research,
		},
	] as const;

	return (
		<div className="mx-auto flex max-w-3xl flex-col gap-8 px-5 pt-6 pb-10 min-[60rem]:px-10 min-[60rem]:pt-10">
			<header className="flex items-baseline justify-between">
				<h1 className="page-title">Tools</h1>
				<span className="label">{today}</span>
			</header>

			<MemoryRow
				memories={memories}
				onOpen={(id) => navigate({ search: { m: id } })}
			/>

			{open && (
				<Story
					key={open.id}
					memory={open}
					onClose={() => {
						navigate({ search: {}, replace: true });
						reload();
					}}
					onFewer={() => {}}
				/>
			)}

			<section aria-labelledby="tools-h">
				<h2 id="tools-h" className="label mb-3">
					Tools
				</h2>
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
					{tools.map((t) => (
						<Link key={t.to} to={t.to} className="tile">
							<ToolIcon name={t.icon} size={38} />
							<span className="mt-auto pt-3 text-[16px] font-semibold">
								{t.name}
							</span>
							<span className="min-h-[1.3em] text-[12.5px] leading-snug faint">
								{t.line ?? " "}
							</span>
						</Link>
					))}
				</div>
			</section>

			<section aria-labelledby="apps-h">
				<h2 id="apps-h" className="label mb-4">
					Your apps
				</h2>
				<div className="grid grid-cols-4 gap-y-5 sm:grid-cols-6">
					{APPS.map((a) => (
						<a
							key={a.url}
							href={a.url}
							target="_blank"
							rel="noreferrer"
							className="flex flex-col items-center gap-1.5 text-center text-[12px] no-underline"
							style={{ color: "var(--text)" }}
							title={a.what}
						>
							<span className="app-icon" style={{ background: a.color }}>
								<AppGlyphIcon glyph={a.glyph} />
							</span>
							{a.name}
						</a>
					))}
				</div>
			</section>
		</div>
	);
}
