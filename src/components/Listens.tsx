import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/drop.ts";
import {
	doneWord,
	type Link,
	type Listen,
	roughLabel,
	today,
} from "../lib/links.ts";
import { Icon } from "./icons.tsx";
import { useLiveReload } from "./KeptSidebar.tsx";

/**
 * In a link's details: each time it was listened to (watched, read), with a
 * rough date and the thoughts from then, newest first. Apart from Kept.
 */
export function ListensPanel({
	link,
	onChanged,
}: {
	link: Link;
	onChanged: (next: Link) => void;
}) {
	const word = doneWord(link.kind);
	const [list, setList] = useState<Listen[] | null>(null);
	const [adding, setAdding] = useState(false);
	const [editing, setEditing] = useState<string | null>(null);

	const load = useCallback(() => {
		api<Listen[]>(`/api/links/${link.id}/listens`)
			.then(setList)
			.catch(() => setList([]));
	}, [link.id]);
	useEffect(load, [load]);
	useLiveReload(load);

	if (!word) return null;

	async function after() {
		setAdding(false);
		setEditing(null);
		load();
		onChanged(await api<Link>(`/api/links/${link.id}`));
	}

	return (
		<section aria-label={word} className="flex flex-col gap-2">
			{adding ? (
				<ListenForm
					word={word}
					onCancel={() => setAdding(false)}
					onSave={async (v) => {
						await api(`/api/links/${link.id}/listens`, {
							method: "POST",
							json: v,
						});
						await after();
					}}
				/>
			) : (
				<button
					type="button"
					className="btn flex items-center justify-center gap-2 py-3 text-[15px]"
					style={{ background: "var(--field)", color: "var(--text)" }}
					onClick={() => setAdding(true)}
				>
					<Icon
						name={list?.length ? "plus" : "check"}
						size={18}
						strokeWidth={2.4}
					/>
					{list?.length ? `${word} again` : word}
					<span className="text-[13px] font-normal faint">
						· add your thoughts
					</span>
				</button>
			)}

			{!!list?.length && (
				<ol className="m-0 flex list-none flex-col p-0">
					{list.map((x) =>
						editing === x.id ? (
							<li key={x.id} className="py-2">
								<ListenForm
									word={word}
									initial={x}
									onCancel={() => setEditing(null)}
									onSave={async (v) => {
										await api(`/api/listens/${x.id}`, {
											method: "PATCH",
											json: v,
										});
										await after();
									}}
									onDelete={async () => {
										if (!confirm("Delete this listen and its thoughts?"))
											return;
										await api(`/api/listens/${x.id}`, { method: "DELETE" });
										await after();
									}}
								/>
							</li>
						) : (
							<li
								key={x.id}
								className="flex flex-col gap-1 py-3"
								style={{ borderTop: "1px solid var(--hairline)" }}
							>
								<div className="flex items-center gap-2 text-[13px]">
									<span style={{ color: "var(--accent-text)" }}>
										<Icon name="check" size={14} strokeWidth={2.6} />
									</span>
									<span className="font-semibold">{roughLabel(x.on)}</span>
									{x.byChat && (
										<span
											className="label rounded px-1.5 py-0.5"
											style={{ background: "var(--field)" }}
											title="Added from a Claude chat"
										>
											via Claude
										</span>
									)}
									<button
										type="button"
										className="ml-auto faint hover:underline"
										onClick={() => setEditing(x.id)}
									>
										Edit
									</button>
								</div>
								{x.thoughts && (
									<p className="serif m-0 text-[16px] leading-snug whitespace-pre-wrap">
										{x.thoughts}
									</p>
								)}
							</li>
						),
					)}
				</ol>
			)}
		</section>
	);
}

type When = "today" | "day" | "month" | "year" | "none";

function whenOf(on: string | null | undefined): When {
	if (on === undefined) return "today";
	if (on === null) return "none";
	if (on.length === 4) return "year";
	if (on.length === 7) return "month";
	return on === today() ? "today" : "day";
}

function ListenForm({
	word,
	initial,
	onSave,
	onCancel,
	onDelete,
}: {
	word: string;
	initial?: Listen;
	onSave: (v: { on: string | null; thoughts: string | null }) => Promise<void>;
	onCancel: () => void;
	onDelete?: () => void;
}) {
	const [when, setWhen] = useState<When>(whenOf(initial?.on));
	const [day, setDay] = useState(
		initial?.on?.length === 10 ? initial.on : today(),
	);
	const [month, setMonth] = useState(
		initial?.on?.length === 7 ? initial.on : today().slice(0, 7),
	);
	const [year, setYear] = useState(
		initial?.on?.slice(0, 4) ?? today().slice(0, 4),
	);
	const [thoughts, setThoughts] = useState(initial?.thoughts ?? "");
	const [error, setError] = useState<string | null>(null);
	const [busy, setBusy] = useState(false);

	const on =
		when === "today"
			? today()
			: when === "day"
				? day
				: when === "month"
					? month
					: when === "year"
						? year
						: null;

	async function save(e: React.FormEvent) {
		e.preventDefault();
		setBusy(true);
		setError(null);
		try {
			await onSave({ on, thoughts: thoughts.trim() || null });
		} catch (err) {
			setError(err instanceof Error ? err.message : "Couldn't save that.");
		} finally {
			setBusy(false);
		}
	}

	const field = "field h-10 px-3 text-[15px]";
	return (
		<form
			onSubmit={save}
			className="flex flex-col gap-3 rounded-2xl p-4"
			style={{
				background: "var(--card)",
				boxShadow: "0 0 0 1px var(--hairline)",
			}}
		>
			<div className="label">{initial ? `Edit · ${word}` : word}</div>
			<div className="flex flex-wrap gap-1.5">
				{(
					[
						["today", "Today"],
						["day", "A day"],
						["month", "A month"],
						["year", "A year"],
						["none", "Don't know"],
					] as const
				).map(([w, label]) => (
					<button
						key={w}
						type="button"
						className="chip"
						aria-pressed={when === w}
						onClick={() => setWhen(w)}
					>
						{label}
					</button>
				))}
			</div>
			{when === "day" && (
				<input
					type="date"
					className={field}
					aria-label="Day"
					value={day}
					max={today()}
					onChange={(e) => setDay(e.target.value)}
				/>
			)}
			{when === "month" && (
				<input
					type="month"
					className={field}
					aria-label="Month"
					value={month}
					max={today().slice(0, 7)}
					onChange={(e) => setMonth(e.target.value)}
				/>
			)}
			{when === "year" && (
				<input
					type="number"
					inputMode="numeric"
					className={`${field} tnum`}
					aria-label="Year"
					min={1900}
					max={Number(today().slice(0, 4))}
					value={year}
					onChange={(e) => setYear(e.target.value)}
				/>
			)}
			<textarea
				className="field min-h-[96px] px-3 py-2 text-[15px]"
				aria-label="Thoughts"
				placeholder="What you thought of it, this time"
				value={thoughts}
				onChange={(e) => setThoughts(e.target.value)}
			/>
			{error && (
				<p className="m-0 text-[13px]" style={{ color: "var(--error)" }}>
					{error}
				</p>
			)}
			<div className="flex gap-2">
				<button
					type="submit"
					className="btn btn-accent px-4 py-2"
					disabled={busy}
				>
					Save
				</button>
				<button
					type="button"
					className="btn btn-quiet px-4 py-2"
					onClick={onCancel}
				>
					Cancel
				</button>
				{onDelete && (
					<button
						type="button"
						className="ml-auto px-2 text-[13px] hover:underline"
						style={{ color: "var(--error)" }}
						onClick={onDelete}
					>
						Delete
					</button>
				)}
			</div>
		</form>
	);
}
