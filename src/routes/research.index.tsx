import { createFileRoute, useNavigate } from "@tanstack/react-router";
import {
	type FormEvent,
	useCallback,
	useEffect,
	useMemo,
	useRef,
	useState,
} from "react";
import {
	Canvas,
	CanvasCard,
	type CanvasHandle,
} from "../components/Canvas.tsx";
import { Icon } from "../components/icons.tsx";
import { api } from "../lib/drop.ts";
import {
	askClaudeUrl,
	type Folder,
	naira,
	nairaShort,
	useEscape,
	useResearchReload,
} from "../lib/research.ts";
import { FOLDER_W, spread } from "../lib/research-layout.ts";

export const Route = createFileRoute("/research/")({
	component: ResearchHome,
});

const CLOSED_W = 240;

/** Every folder, kept current. */
function useFolders() {
	const [folders, setFolders] = useState<Folder[] | null>(null);
	const [error, setError] = useState<string | null>(null);
	const reload = useCallback(() => {
		api<Folder[]>("/api/research")
			.then((f) => {
				setFolders(f);
				setError(null);
			})
			.catch((e) => setError(e.message));
	}, []);
	useEffect(reload, [reload]);
	useResearchReload(reload);
	return { folders, setFolders, error, reload };
}

function ResearchHome() {
	const { folders, setFolders, error, reload } = useFolders();
	const navigate = useNavigate();
	const canvas = useRef<CanvasHandle>(null);
	const [adding, setAdding] = useState(false);

	// A folder that ended up under another one is shown beside it instead.
	const open = useMemo(() => {
		const all = (folders ?? []).filter((f) => f.status === "open");
		const at = spread(all);
		return all.map((f) => ({ ...f, ...at.get(f.id) }));
	}, [folders]);
	const closed = (folders ?? []).filter((f) => f.status !== "open");
	// Bought and dropped folders sit in a row of their own under the rest.
	const closedTop =
		Math.max(40, ...open.map((f) => f.y + (f.count ? 240 : 180))) + 90;
	const left = Math.min(40, ...open.map((f) => f.x));

	function move(id: string, x: number, y: number) {
		setFolders((all) =>
			all ? all.map((f) => (f.id === id ? { ...f, x, y } : f)) : all,
		);
		api(`/api/research/${id}`, { method: "PATCH", json: { x, y } }).catch(
			reload,
		);
	}

	return (
		<div className="canvas-page">
			<header className="canvas-bar">
				<h1 className="flex items-center gap-2 text-[17px] font-semibold">
					<span
						aria-hidden="true"
						className="inline-block h-2.5 w-2.5 rounded-[3px]"
						style={{ background: "var(--t-research)" }}
					/>
					Research
				</h1>
				<span className="text-[13px] faint">
					{folders
						? `${open.length} to buy${closed.length ? ` · ${closed.length} done` : ""}`
						: " "}
				</span>
			</header>
			<Canvas
				viewKey="research"
				label="Research canvas"
				handle={canvas}
				overlay={
					<>
						<div className="canvas-tools" role="toolbar" aria-label="Add">
							<button
								type="button"
								aria-label="New folder"
								title="New folder"
								aria-expanded={adding}
								onClick={() => setAdding((a) => !a)}
							>
								<Icon name="folder" size={20} />
							</button>
							<a
								href={askClaudeUrl()}
								target="_blank"
								rel="noreferrer"
								aria-label="Ask Claude to find sources"
								title="Ask Claude to find sources"
							>
								<Icon name="spark" size={20} />
							</a>
						</div>
						{adding && (
							<NewFolder
								onDone={(f) => {
									setAdding(false);
									if (f) {
										reload();
										navigate({
											to: "/research/$id",
											params: { id: f.id },
										});
									}
								}}
								place={() => {
									const c = canvas.current?.center() ?? { x: 40, y: 40 };
									return { x: c.x - FOLDER_W / 2, y: c.y - 110 };
								}}
							/>
						)}
						{error && (
							<p
								role="alert"
								className="float-card text-[14px]"
								style={{ left: 80, bottom: 16, color: "var(--error)" }}
							>
								{error}
							</p>
						)}
						{folders?.length === 0 && !adding && (
							<div
								className="float-card max-w-sm"
								style={{ left: 88, top: 16 }}
							>
								<h2 className="serif text-[20px] font-semibold">
									Something to buy?
								</h2>
								<p className="mt-1 text-[14px] muted">
									Make a folder for it, then add the places that sell it with
									their prices. The cheapest shows at a glance.
								</p>
								<button
									type="button"
									className="btn btn-accent mt-3 min-h-11 px-4"
									onClick={() => setAdding(true)}
								>
									New folder
								</button>
							</div>
						)}
					</>
				}
			>
				{open.map((f) => (
					<CanvasCard
						key={f.id}
						x={f.x}
						y={f.y}
						width={FOLDER_W}
						label={`${f.name}: ${f.count} sources${f.cheapest ? `, from ${naira(f.cheapest.total)}` : ""}`}
						onMove={(x, y) => move(f.id, x, y)}
						onOpen={() =>
							navigate({ to: "/research/$id", params: { id: f.id } })
						}
					>
						<FolderCard folder={f} />
					</CanvasCard>
				))}
				{closed.length > 0 && (
					<div className="label absolute" style={{ left, top: closedTop - 28 }}>
						Bought and dropped
					</div>
				)}
				{closed.map((f, i) => (
					<CanvasCard
						key={f.id}
						x={left + i * (CLOSED_W + 24)}
						y={closedTop}
						width={CLOSED_W}
						label={`${f.name}, ${f.status}`}
						onOpen={() =>
							navigate({ to: "/research/$id", params: { id: f.id } })
						}
					>
						<ClosedFolder folder={f} />
					</CanvasCard>
				))}
			</Canvas>
		</div>
	);
}

function FolderCard({ folder: f }: { folder: Folder }) {
	return (
		<div className={`folder${f.count ? "" : " empty"}`}>
			<span className="folder-tab" aria-hidden="true" />
			<div className="folder-body">
				{f.preview.length > 0 && (
					<div className="mb-3.5 flex gap-2">
						{f.preview.map((p) => (
							<div
								key={p.linkId}
								className={`folder-mini${p.linkId === f.cheapest?.linkId ? " cheapest" : ""}`}
							>
								<span
									className="two-lines font-semibold"
									style={{ color: "var(--text)" }}
								>
									{p.name}
								</span>
								<span
									className={`tnum font-semibold${p.linkId === f.cheapest?.linkId ? " research-price" : ""}`}
								>
									{nairaShort(p.total)}
								</span>
							</div>
						))}
					</div>
				)}
				<div className="flex items-baseline justify-between gap-3">
					<span className="serif one-line text-[22px] font-semibold">
						{f.name}
					</span>
					{f.cheapest && (
						<span className="research-price shrink-0 text-[14px] font-semibold">
							from {naira(f.cheapest.total)}
						</span>
					)}
				</div>
				<div className="mt-1 text-[13px] muted">
					{f.count
						? `${f.count} ${f.count === 1 ? "source" : "sources"}${f.unpriced ? ` · ${f.unpriced} without a price` : ""}`
						: "No sources yet"}
				</div>
			</div>
		</div>
	);
}

function ClosedFolder({ folder: f }: { folder: Folder }) {
	const from = f.status === "bought" ? f.bought : null;
	return (
		<div className="folder closed">
			<span className="folder-tab" aria-hidden="true" style={{ width: 90 }} />
			<div className="folder-body" style={{ padding: 14 }}>
				<div className="one-line text-[17px] font-semibold muted">{f.name}</div>
				<div className="mt-1 text-[13px] faint">
					{f.status === "dropped"
						? "Dropped"
						: from
							? `Bought from ${from.name} · ${naira(from.total)}`
							: "Bought"}
				</div>
			</div>
		</div>
	);
}

function NewFolder({
	onDone,
	place,
}: {
	onDone: (f: Folder | null) => void;
	place: () => { x: number; y: number };
}) {
	const [name, setName] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEscape(() => onDone(null));

	async function submit(e: FormEvent) {
		e.preventDefault();
		if (!name.trim()) return;
		setBusy(true);
		try {
			const f = await api<Folder>("/api/research", {
				method: "POST",
				json: { name, ...place() },
			});
			onDone(f);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setBusy(false);
		}
	}

	return (
		<form
			className="float-card flex w-[300px] flex-col gap-2"
			style={{ left: 80, top: 16 }}
			onSubmit={submit}
		>
			<label htmlFor="new-folder" className="label">
				What are you buying?
			</label>
			<input
				id="new-folder"
				className="field min-h-11 px-3"
				placeholder="Art print"
				maxLength={80}
				// biome-ignore lint/a11y/noAutofocus: the form opens to type one thing
				autoFocus
				value={name}
				onChange={(e) => setName(e.target.value)}
			/>
			{error && (
				<p
					role="alert"
					className="text-[13px]"
					style={{ color: "var(--error)" }}
				>
					{error}
				</p>
			)}
			<div className="flex justify-end gap-2">
				<button
					type="button"
					className="btn btn-quiet min-h-10 px-3"
					onClick={() => onDone(null)}
				>
					Cancel
				</button>
				<button
					type="submit"
					className="btn btn-accent min-h-10 px-4"
					disabled={busy || !name.trim()}
				>
					Make folder
				</button>
			</div>
		</form>
	);
}
