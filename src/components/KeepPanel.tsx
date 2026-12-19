import { Link as RouterLink } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../lib/drop.ts";
import {
	type Collection,
	dayLabel,
	doneWord,
	type Link,
	momentHint,
	momentUrl,
	noteOpened,
	today,
} from "../lib/links.ts";
import { Icon } from "./icons.tsx";
import { useCollections } from "./KeptSidebar.tsx";

/**
 * In a link's details: listened, watched or read, and when. A record of
 * everything got to, apart from keeping (only what stood out).
 */
export function DoneRow({
	link,
	onChanged,
}: {
	link: Link;
	onChanged: (next: Link) => void;
}) {
	const word = doneWord(link.kind);
	if (!word) return null;
	const set = async (done: boolean) =>
		onChanged(
			await api<Link>(`/api/links/${link.id}/done`, {
				method: done ? "PUT" : "DELETE",
				json: done ? { day: today() } : undefined,
			}),
		);
	if (!link.doneOn)
		return (
			<button
				type="button"
				className="btn flex items-center justify-center gap-2 py-3 text-[15px]"
				style={{ background: "var(--field)", color: "var(--text)" }}
				onClick={() => set(true)}
			>
				<Icon name="check" size={18} strokeWidth={2.4} />
				{word}
				<span className="text-[13px] font-normal faint">· today</span>
			</button>
		);
	return (
		<div className="flex items-center gap-2 px-1 text-[14px]">
			<span style={{ color: "var(--accent-text)" }}>
				<Icon name="check" size={18} strokeWidth={2.4} />
			</span>
			<span className="font-semibold">{word}</span>
			<span className="muted">{dayLabel(link.doneOn)}</span>
			<button
				type="button"
				className="ml-auto text-[13px] faint hover:underline"
				onClick={() => set(false)}
			>
				Not yet
			</button>
		</div>
	);
}

/** In a link's details: keep it, or show how it's kept. */
export function KeepPanel({
	link,
	onChanged,
}: {
	link: Link;
	onChanged: (next: Link) => void;
}) {
	const [editing, setEditing] = useState(false);
	const kept = link.kept;

	if (editing)
		return (
			<KeepForm
				link={link}
				onDone={(next) => {
					setEditing(false);
					if (next) onChanged(next);
				}}
			/>
		);

	if (!kept)
		return (
			<button
				type="button"
				className="btn flex items-center justify-center gap-2 py-3 text-[15px]"
				style={{
					background: "color-mix(in srgb, var(--t-kept) 13%, var(--card))",
					color: "var(--text)",
				}}
				onClick={() => setEditing(true)}
			>
				<span style={{ color: "var(--t-kept)" }}>
					<Icon name="kept" size={18} strokeWidth={2.2} />
				</span>
				Keep this
				<span className="text-[13px] font-normal faint">· it stood out</span>
			</button>
		);

	const jump = momentUrl(link.url, kept.moment);
	return (
		<section
			aria-label="Kept"
			className="rounded-2xl p-4"
			style={{
				background: "color-mix(in srgb, var(--t-kept) 10%, var(--card))",
				boxShadow:
					"0 0 0 1px color-mix(in srgb, var(--t-kept) 25%, transparent)",
			}}
		>
			<div className="flex items-center gap-2">
				<span style={{ color: "var(--t-kept)" }}>
					<svg aria-hidden="true" width="16" height="16" viewBox="0 0 24 24">
						<path
							fill="currentColor"
							d="M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.6l-5.1 2.7 1-5.7-4.1-4 5.7-.8z"
						/>
					</svg>
				</span>
				<RouterLink
					to="/kept"
					search={{ year: Number(kept.happenedOn.slice(0, 4)) }}
					className="label no-underline"
					style={{ color: "var(--text-2)" }}
				>
					Kept · {dayLabel(kept.happenedOn)}
				</RouterLink>
				<button
					type="button"
					className="ml-auto text-[13px] faint hover:underline"
					onClick={() => setEditing(true)}
				>
					Edit
				</button>
			</div>
			{kept.why && (
				<p className="serif mt-2 mb-0 text-[17px] leading-snug">{kept.why}</p>
			)}
			{kept.moment &&
				(jump ? (
					<a
						href={jump}
						target="_blank"
						rel="noreferrer"
						onClick={() => noteOpened(link.id)}
						className="tnum mt-2 inline-flex items-center gap-1 rounded-md px-2 py-1 text-[13px] font-semibold no-underline"
						style={{
							background: "var(--accent-soft)",
							color: "var(--accent-text)",
						}}
					>
						▶ Play from {kept.moment}
					</a>
				) : (
					<p className="serif mt-2 mb-0 text-[15px] leading-snug italic muted">
						“{kept.moment}”
					</p>
				))}
		</section>
	);
}

function KeepForm({
	link,
	onDone,
}: {
	link: Link;
	onDone: (next: Link | null) => void;
}) {
	const [day, setDay] = useState(link.kept?.happenedOn ?? today());
	const [why, setWhy] = useState(link.kept?.why ?? "");
	const [moment, setMoment] = useState(link.kept?.moment ?? "");
	const [busy, setBusy] = useState(false);
	const [error, setError] = useState<string | null>(null);

	async function run(fn: () => Promise<Link>) {
		setBusy(true);
		setError(null);
		try {
			onDone(await fn());
		} catch (e) {
			setError((e as Error).message);
		} finally {
			setBusy(false);
		}
	}

	return (
		<form
			className="flex flex-col gap-2.5 rounded-2xl p-4"
			style={{
				background: "color-mix(in srgb, var(--t-kept) 10%, var(--card))",
				boxShadow:
					"0 0 0 1px color-mix(in srgb, var(--t-kept) 25%, transparent)",
			}}
			onSubmit={(e) => {
				e.preventDefault();
				run(() =>
					api<Link>(`/api/links/${link.id}/keep`, {
						method: "PUT",
						json: { happenedOn: day, why, moment },
					}),
				);
			}}
		>
			<div className="label">{link.kept ? "Kept" : "Keep it"}</div>
			<label className="flex items-center gap-3 text-[14px]">
				<span className="w-14 shrink-0 muted">When</span>
				<input
					type="date"
					className="field h-10 px-3 text-[15px]"
					value={day}
					max={today()}
					required
					onChange={(e) => setDay(e.target.value)}
				/>
			</label>
			<label className="flex items-center gap-3 text-[14px]">
				<span className="w-14 shrink-0 muted">Why</span>
				<input
					className="field h-10 min-w-0 flex-1 px-3 text-[15px]"
					placeholder="One line, optional"
					maxLength={300}
					value={why}
					onChange={(e) => setWhy(e.target.value)}
					// biome-ignore lint/a11y/noAutofocus: opened on purpose to type into
					autoFocus
				/>
			</label>
			<label className="flex items-center gap-3 text-[14px]">
				<span className="w-14 shrink-0 muted">Moment</span>
				<input
					className="field h-10 min-w-0 flex-1 px-3 text-[15px]"
					placeholder={`${momentHint(link.kind)}, optional`}
					maxLength={300}
					value={moment}
					onChange={(e) => setMoment(e.target.value)}
				/>
			</label>
			{error && (
				<p className="m-0 text-[13px]" style={{ color: "var(--error)" }}>
					{error}
				</p>
			)}
			<div className="flex gap-2 pt-1">
				<button
					type="submit"
					className="btn btn-accent px-4 py-2 text-[14px]"
					disabled={busy}
				>
					{link.kept ? "Save" : "Keep"}
				</button>
				<button
					type="button"
					className="btn btn-quiet px-4 py-2 text-[14px]"
					onClick={() => onDone(null)}
				>
					Cancel
				</button>
				{link.kept && (
					<button
						type="button"
						className="btn btn-quiet btn-danger ml-auto px-3 py-2 text-[14px]"
						disabled={busy}
						onClick={() =>
							run(() =>
								api<Link>(`/api/links/${link.id}/keep`, { method: "DELETE" }),
							)
						}
					>
						Don't keep
					</button>
				)}
			</div>
		</form>
	);
}

/** In the index card: the collections a link is in, and adding it to one. */
export function CollectionsField({ link }: { link: Link }) {
	const { collections, reload } = useCollections();
	const [adding, setAdding] = useState(false);
	const [naming, setNaming] = useState(false);
	const [name, setName] = useState("");
	const inThese = collections.filter((c) => link.collections.includes(c.id));
	const others = collections.filter((c) => !link.collections.includes(c.id));

	async function add(c: Collection) {
		await api(`/api/collections/${c.id}/items`, {
			method: "POST",
			json: { linkId: link.id },
		});
		setAdding(false);
		reload();
	}

	return (
		<span className="flex items-center gap-1.5">
			{inThese.map((c) => (
				<RouterLink
					key={c.id}
					to="/kept"
					search={{ c: c.id }}
					className="chip no-underline"
					style={{ lineHeight: 1.4 }}
				>
					<Icon name="collection" size={13} />
					{c.name}
				</RouterLink>
			))}
			{naming ? (
				<form
					className="flex gap-1.5"
					onSubmit={async (e) => {
						e.preventDefault();
						if (!name.trim()) return;
						await api("/api/collections", {
							method: "POST",
							json: { name, linkId: link.id },
						});
						setNaming(false);
						setAdding(false);
						setName("");
						reload();
					}}
				>
					<input
						className="field h-8 w-44 px-2 text-[13.5px]"
						placeholder="New collection"
						aria-label="New collection name"
						value={name}
						onChange={(e) => setName(e.target.value)}
						// biome-ignore lint/a11y/noAutofocus: opened on purpose to type into
						autoFocus
					/>
					<button
						type="submit"
						className="btn btn-accent px-2.5 text-[13px]"
						disabled={!name.trim()}
					>
						Add
					</button>
				</form>
			) : adding ? (
				<select
					className="field h-8 px-2 text-[13.5px]"
					aria-label="Add to collection"
					value=""
					onChange={(e) => {
						const v = e.target.value;
						if (v === "__new") setNaming(true);
						else {
							const c = others.find((x) => x.id === v);
							if (c) add(c);
						}
					}}
					onBlur={() => setAdding(false)}
					// biome-ignore lint/a11y/noAutofocus: opened on purpose to pick from
					autoFocus
				>
					<option value="" disabled>
						Choose…
					</option>
					{others.map((c) => (
						<option key={c.id} value={c.id}>
							{c.name}
						</option>
					))}
					<option value="__new">New collection…</option>
				</select>
			) : (
				<button
					type="button"
					className="faint underline"
					onClick={() => (others.length ? setAdding(true) : setNaming(true))}
				>
					{inThese.length ? "+ Add" : "Add to a collection"}
				</button>
			)}
		</span>
	);
}
