import { createFileRoute, Link, useNavigate } from "@tanstack/react-router";
import {
	type FormEvent,
	useCallback,
	useEffect,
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
	type Source,
	useEscape,
	useResearchReload,
} from "../lib/research.ts";

export const Route = createFileRoute("/research/$id")({
	component: FolderPage,
});

const CARD_W = 260;

interface Research {
	folder: Folder;
	sources: Source[];
}

function FolderPage() {
	const { id } = Route.useParams();
	const navigate = useNavigate();
	const canvas = useRef<CanvasHandle>(null);
	const [data, setData] = useState<Research | null>(null);
	const [missing, setMissing] = useState(false);
	const [error, setError] = useState<string | null>(null);
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<string | null>(null);

	const reload = useCallback(() => {
		api<Research>(`/api/research/${id}`)
			.then((r) => {
				setData(r);
				setError(null);
			})
			.catch((e) =>
				e.status === 404 ? setMissing(true) : setError(e.message),
			);
	}, [id]);
	useEffect(reload, [reload]);
	useResearchReload(reload);

	const sources = data?.sources ?? [];
	const selected = sources.find((s) => s.link.id === editing) ?? null;

	function move(linkId: string, x: number, y: number) {
		setData((d) =>
			d
				? {
						...d,
						sources: d.sources.map((s) =>
							s.link.id === linkId ? { ...s, x, y } : s,
						),
					}
				: d,
		);
		api(`/api/research/${id}/sources/${linkId}`, {
			method: "PATCH",
			json: { x, y },
		}).catch(reload);
	}

	async function patchFolder(patch: Record<string, unknown>) {
		try {
			await api(`/api/research/${id}`, { method: "PATCH", json: patch });
			reload();
		} catch (e) {
			setError(e instanceof Error ? e.message : String(e));
		}
	}

	if (missing)
		return (
			<div className="mx-auto max-w-md px-5 pt-16 text-center">
				<h1 className="page-title">Not here</h1>
				<p className="mt-2 muted">That folder was deleted or never existed.</p>
				<Link
					to="/research"
					className="btn mt-5 inline-flex min-h-11 items-center px-4"
				>
					Back to Research
				</Link>
			</div>
		);

	const f = data?.folder;
	return (
		<div className="canvas-page">
			<header className="canvas-bar">
				<nav
					aria-label="Breadcrumb"
					className="flex min-w-0 items-center gap-2 text-[15px]"
				>
					<Link
						to="/research"
						className="flex items-center gap-2 no-underline"
						style={{ color: "var(--text-2)" }}
					>
						<span
							aria-hidden="true"
							className="inline-block h-2.5 w-2.5 rounded-[3px]"
							style={{ background: "var(--t-research)" }}
						/>
						Research
					</Link>
					<span className="faint">/</span>
					<span className="one-line font-semibold">{f?.name ?? " "}</span>
				</nav>
				<div className="flex shrink-0 gap-2">
					<button
						type="button"
						className="btn min-h-10 px-3 text-[14px]"
						aria-expanded={adding}
						onClick={() => {
							setEditing(null);
							setAdding((a) => !a);
						}}
					>
						Add a source
					</button>
					{f && (
						<a
							href={askClaudeUrl(f.name)}
							target="_blank"
							rel="noreferrer"
							className="btn btn-accent hidden min-h-10 items-center px-3 text-[14px] no-underline sm:inline-flex"
						>
							Ask Claude to find more
						</a>
					)}
				</div>
			</header>
			<Canvas
				viewKey={`research:${id}`}
				label={`Sources for ${f?.name ?? "this folder"}`}
				handle={canvas}
				overlay={
					<>
						{f && (
							<Summary
								folder={f}
								sources={sources}
								onPatch={patchFolder}
								onDelete={async () => {
									if (
										!window.confirm(
											`Delete the ${f.name} folder? Its pages stay saved in Links.`,
										)
									)
										return;
									await api(`/api/research/${id}`, { method: "DELETE" });
									navigate({ to: "/research" });
								}}
							/>
						)}
						{adding && (
							<AddSource
								folderId={id}
								place={() => {
									const c = canvas.current?.center() ?? { x: 360, y: 40 };
									return { x: c.x - CARD_W / 2, y: c.y - 120 };
								}}
								onDone={(added) => {
									setAdding(false);
									if (added) reload();
								}}
							/>
						)}
						{selected && (
							<EditSource
								key={selected.link.id}
								folderId={id}
								source={selected}
								bought={f?.boughtLinkId === selected.link.id}
								onBought={() =>
									patchFolder({
										status: "bought",
										boughtLinkId: selected.link.id,
									})
								}
								onDone={(changed) => {
									setEditing(null);
									if (changed) reload();
								}}
							/>
						)}
						{error && (
							<p
								role="alert"
								className="float-card text-[14px]"
								style={{ left: 16, bottom: 16, color: "var(--error)" }}
							>
								{error}
							</p>
						)}
						{data && sources.length === 0 && !adding && (
							<div
								className="float-card max-w-sm"
								style={{ left: 340, top: 16 }}
							>
								<p className="text-[14px] muted">
									No sources yet. Add a page that sells it with its price, or
									ask Claude to find some: it adds them here through the Tools
									connector.
								</p>
							</div>
						)}
					</>
				}
			>
				{sources.map((s) => (
					<CanvasCard
						key={s.link.id}
						x={s.x}
						y={s.y}
						width={s.cheapest ? CARD_W + 20 : CARD_W}
						label={`${s.link.title || s.link.site}, ${s.total === null ? "no price yet" : naira(s.total)}${s.cheapest ? ", cheapest" : ""}`}
						onMove={(x, y) => move(s.link.id, x, y)}
						onOpen={() => {
							setAdding(false);
							setEditing(s.link.id);
						}}
					>
						<SourceCard source={s} />
					</CanvasCard>
				))}
			</Canvas>
		</div>
	);
}

function SourceCard({ source: s }: { source: Source }) {
	const name = s.link.title || s.link.site;
	const what = s.detail || s.link.note || s.link.description;
	return (
		<div className={`source-card${s.cheapest ? " cheapest" : ""}`}>
			<div
				className="source-pic"
				data-pic={s.link.image ? "" : undefined}
				style={
					s.link.image
						? { backgroundImage: `url("${s.link.image}")` }
						: undefined
				}
			>
				{!s.link.image && <span className="one-line">{s.link.site}</span>}
				{s.cheapest && <span className="pill ml-auto">Cheapest</span>}
			</div>
			<div className="px-3.5 pt-3 pb-3.5">
				<div className="flex items-baseline justify-between gap-2">
					<span className="one-line text-[15px] font-semibold">{name}</span>
					<span
						className={`tnum shrink-0 text-[15px] font-bold${s.cheapest ? " research-price" : ""}`}
					>
						{s.total === null ? "—" : naira(s.total)}
					</span>
				</div>
				{what && <p className="two-lines mt-1 text-[13px] muted">{what}</p>}
				<p className="mt-2 text-[12px] faint">
					{s.price === null
						? "No price yet"
						: s.extra
							? `${naira(s.price)} + ${naira(s.extra)} delivery`
							: naira(s.price)}
					{" · "}
					{s.addedBy === "claude" ? "Claude" : "you"}
				</p>
			</div>
		</div>
	);
}

function Summary({
	folder: f,
	sources,
	onPatch,
	onDelete,
}: {
	folder: Folder;
	sources: Source[];
	onPatch: (patch: Record<string, unknown>) => Promise<void>;
	onDelete: () => void;
}) {
	const [renaming, setRenaming] = useState(false);
	const [name, setName] = useState(f.name);
	const cheapest = sources.find((s) => s.cheapest);

	return (
		<section
			aria-label="At a glance"
			className="float-card w-[290px]"
			style={{ left: 16, top: 16 }}
		>
			{renaming ? (
				<form
					onSubmit={(e) => {
						e.preventDefault();
						onPatch({ name }).then(() => setRenaming(false));
					}}
					className="flex gap-2"
				>
					<label htmlFor="folder-name" className="sr-only">
						Folder name
					</label>
					<input
						id="folder-name"
						className="field min-h-10 min-w-0 flex-1 px-2.5"
						maxLength={80}
						value={name}
						onChange={(e) => setName(e.target.value)}
					/>
					<button type="submit" className="btn min-h-10 px-3">
						Save
					</button>
				</form>
			) : (
				<h1 className="serif text-[26px] leading-tight font-semibold">
					{f.name}
				</h1>
			)}
			<div className="mt-1 text-[13px] muted">
				{f.status === "bought"
					? f.bought
						? `Bought from ${f.bought.name}`
						: "Bought"
					: f.status === "dropped"
						? "Dropped"
						: `${f.count} ${f.count === 1 ? "source" : "sources"}${f.unpriced ? ` · ${f.unpriced} without a price` : ""}`}
			</div>

			<div className="label mt-4">Cheapest</div>
			<div className="tnum mt-1 text-[28px] font-semibold">
				{f.cheapest ? naira(f.cheapest.total) : "—"}
			</div>
			<div className="text-[13px] muted">
				{cheapest
					? `${cheapest.link.title || cheapest.link.site}${cheapest.extra ? ", delivered" : ""}`
					: "Add prices to compare"}
			</div>
			{f.range && f.range.high !== f.range.low && (
				<div
					className="mt-4 flex justify-between border-t pt-3 text-[14px]"
					style={{ borderColor: "var(--hairline)" }}
				>
					<span className="muted">Range</span>
					<span className="tnum font-semibold">
						{naira(f.range.low)} – {naira(f.range.high)}
					</span>
				</div>
			)}

			<div className="mt-4 flex flex-wrap gap-2">
				{f.status === "open" ? (
					<>
						{cheapest && (
							<button
								type="button"
								className="btn min-h-10 px-3 text-[13.5px]"
								onClick={() =>
									onPatch({ status: "bought", boughtLinkId: cheapest.link.id })
								}
							>
								Bought the cheapest
							</button>
						)}
						<button
							type="button"
							className="btn btn-quiet min-h-10 px-3 text-[13.5px]"
							onClick={() => onPatch({ status: "dropped" })}
						>
							Drop it
						</button>
					</>
				) : (
					<button
						type="button"
						className="btn min-h-10 px-3 text-[13.5px]"
						onClick={() => onPatch({ status: "open" })}
					>
						Reopen
					</button>
				)}
			</div>
			<div className="mt-2 flex gap-1">
				<button
					type="button"
					className="btn btn-quiet min-h-9 px-2 text-[12.5px]"
					onClick={() => {
						setName(f.name);
						setRenaming((r) => !r);
					}}
				>
					Rename
				</button>
				<button
					type="button"
					className="btn btn-quiet btn-danger min-h-9 px-2 text-[12.5px]"
					onClick={onDelete}
				>
					Delete folder
				</button>
			</div>
		</section>
	);
}

/** The price fields: naira, commas and ₦ allowed, empty for none. */
function PriceFields({
	price,
	extra,
	onPrice,
	onExtra,
}: {
	price: string;
	extra: string;
	onPrice: (v: string) => void;
	onExtra: (v: string) => void;
}) {
	return (
		<div className="grid grid-cols-2 gap-2">
			<label className="flex flex-col gap-1">
				<span className="label">Price ₦</span>
				<input
					className="field tnum min-h-11 px-3"
					inputMode="decimal"
					placeholder="0"
					value={price}
					onChange={(e) => onPrice(e.target.value)}
				/>
			</label>
			<label className="flex flex-col gap-1">
				<span className="label">Delivery ₦</span>
				<input
					className="field tnum min-h-11 px-3"
					inputMode="decimal"
					placeholder="0"
					value={extra}
					onChange={(e) => onExtra(e.target.value)}
				/>
			</label>
		</div>
	);
}

const asText = (n: number | null) => (n === null ? "" : String(n));

function AddSource({
	folderId,
	place,
	onDone,
}: {
	folderId: string;
	place: () => { x: number; y: number };
	onDone: (added: boolean) => void;
}) {
	const [url, setUrl] = useState("");
	const [price, setPrice] = useState("");
	const [extra, setExtra] = useState("");
	const [detail, setDetail] = useState("");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEscape(() => onDone(false));

	async function submit(e: FormEvent) {
		e.preventDefault();
		setBusy(true);
		try {
			await api(`/api/research/${folderId}/sources`, {
				method: "POST",
				// Left-empty fields are left out, so adding a page that's
				// already here doesn't clear its price.
				json: {
					url,
					...(price.trim() ? { price } : {}),
					...(extra.trim() ? { extra } : {}),
					...(detail.trim() ? { detail } : {}),
					...place(),
				},
			});
			onDone(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setBusy(false);
		}
	}

	return (
		<form
			className="float-card flex w-[320px] flex-col gap-3"
			style={{ right: 16, top: 16 }}
			onSubmit={submit}
		>
			<h2 className="text-[15px] font-semibold">Add a source</h2>
			<label className="flex flex-col gap-1">
				<span className="label">Web address</span>
				<input
					className="field min-h-11 px-3"
					type="url"
					inputMode="url"
					placeholder="https://"
					required
					// biome-ignore lint/a11y/noAutofocus: the form opens to paste one address
					autoFocus
					value={url}
					onChange={(e) => setUrl(e.target.value)}
				/>
			</label>
			<PriceFields
				price={price}
				extra={extra}
				onPrice={setPrice}
				onExtra={setExtra}
			/>
			<label className="flex flex-col gap-1">
				<span className="label">What it is</span>
				<input
					className="field min-h-11 px-3"
					placeholder="A2, framed, ships from abroad"
					maxLength={300}
					value={detail}
					onChange={(e) => setDetail(e.target.value)}
				/>
			</label>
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
					onClick={() => onDone(false)}
				>
					Cancel
				</button>
				<button
					type="submit"
					className="btn btn-accent min-h-10 px-4"
					disabled={busy || !url.trim()}
				>
					Add
				</button>
			</div>
		</form>
	);
}

function EditSource({
	folderId,
	source: s,
	bought,
	onBought,
	onDone,
}: {
	folderId: string;
	source: Source;
	bought: boolean;
	onBought: () => void;
	onDone: (changed: boolean) => void;
}) {
	const [price, setPrice] = useState(asText(s.price));
	const [extra, setExtra] = useState(asText(s.extra));
	const [detail, setDetail] = useState(s.detail ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);
	useEscape(() => onDone(false));
	const path = `/api/research/${folderId}/sources/${s.link.id}`;

	async function save(e: FormEvent) {
		e.preventDefault();
		setBusy(true);
		try {
			await api(path, {
				method: "PATCH",
				json: { price, extra, detail },
			});
			onDone(true);
		} catch (err) {
			setError(err instanceof Error ? err.message : String(err));
			setBusy(false);
		}
	}

	async function remove() {
		setBusy(true);
		await api(path, { method: "DELETE" }).catch(() => {});
		onDone(true);
	}

	return (
		<form
			className="float-card flex w-[320px] flex-col gap-3"
			style={{ right: 16, top: 16 }}
			onSubmit={save}
		>
			<div className="flex items-start justify-between gap-3">
				<div className="min-w-0">
					<h2 className="one-line text-[15px] font-semibold">
						{s.link.title || s.link.site}
					</h2>
					<div className="one-line text-[12.5px] faint">
						{s.link.site} · added by {s.addedBy === "claude" ? "Claude" : "you"}
					</div>
				</div>
				<a
					href={s.link.url}
					target="_blank"
					rel="noreferrer"
					className="btn btn-quiet inline-flex min-h-9 shrink-0 items-center gap-1 px-2 text-[13px] no-underline"
				>
					<Icon name="open" size={15} />
					Open
				</a>
			</div>
			<PriceFields
				price={price}
				extra={extra}
				onPrice={setPrice}
				onExtra={setExtra}
			/>
			<label className="flex flex-col gap-1">
				<span className="label">What it is</span>
				<input
					className="field min-h-11 px-3"
					maxLength={300}
					value={detail}
					onChange={(e) => setDetail(e.target.value)}
				/>
			</label>
			{s.link.note && (
				<p className="text-[13px] muted">
					<span className="label mr-1.5">Note</span>
					{s.link.note}
				</p>
			)}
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
					onClick={() => onDone(false)}
				>
					Close
				</button>
				<button
					type="submit"
					className="btn btn-accent min-h-10 px-4"
					disabled={busy}
				>
					Save
				</button>
			</div>
			<div
				className="flex justify-between gap-2 border-t pt-2"
				style={{ borderColor: "var(--hairline)" }}
			>
				<button
					type="button"
					className="btn btn-quiet min-h-9 px-2 text-[13px]"
					disabled={busy || bought}
					onClick={() => {
						onBought();
						onDone(false);
					}}
				>
					{bought ? "Bought here" : "I bought it here"}
				</button>
				<button
					type="button"
					className="btn btn-quiet btn-danger min-h-9 px-2 text-[13px]"
					disabled={busy}
					onClick={remove}
				>
					Take out
				</button>
			</div>
		</form>
	);
}
