import { Link as RouterLink } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/drop.ts";
import {
	dayLabel,
	KIND_LABELS,
	type Memory,
	momentUrl,
	noteOpened,
	RULE_FEWER,
	shortDate,
	today,
} from "../lib/links.ts";
import { Icon, KindIcon } from "./icons.tsx";

/** Today's memories, by this device's date. */
export function useMemories(): {
	memories: Memory[];
	reload: () => void;
} {
	const [memories, setMemories] = useState<Memory[]>([]);
	const reload = useCallback(() => {
		api<Memory[]>(`/api/memories?today=${today()}`)
			.then(setMemories)
			.catch(() => {});
	}, []);
	useEffect(reload, [reload]);
	return { memories, reload };
}

const coverOf = (m: Memory) => m.links.find((l) => l.image)?.image ?? null;

/** The row of memory cards at the top of Home. */
export function MemoryRow({
	memories,
	onOpen,
}: {
	memories: Memory[];
	onOpen: (id: string) => void;
}) {
	if (!memories.length) return null;
	return (
		<section aria-labelledby="memories-h">
			<h2 id="memories-h" className="label mb-3">
				Memories
			</h2>
			<div className="-mx-5 flex gap-3 overflow-x-auto px-5 pb-1 min-[60rem]:mx-0 min-[60rem]:px-0">
				{memories.map((m) => {
					const cover = coverOf(m);
					const kind = m.links[0]?.kind ?? "site";
					return (
						<button
							key={m.id}
							type="button"
							onClick={() => onOpen(m.id)}
							className="relative h-[196px] w-[132px] shrink-0 overflow-hidden rounded-[18px] text-left text-white min-[60rem]:h-[220px] min-[60rem]:w-[150px]"
							style={{
								background: `color-mix(in srgb, var(--k-${kind}) 55%, #1c1f24)`,
								opacity: m.seen ? 0.62 : 1,
								boxShadow: m.seen
									? "none"
									: "0 0 0 2px var(--bg), 0 0 0 3.5px var(--t-kept)",
							}}
						>
							{cover && (
								<img
									src={cover}
									alt=""
									className="absolute inset-0 h-full w-full object-cover"
								/>
							)}
							<span
								className="absolute inset-x-0 bottom-0 flex flex-col px-3 pt-8 pb-3"
								style={{
									background: "linear-gradient(transparent, rgba(0,0,0,.78))",
								}}
							>
								<span className="text-[11px] opacity-90">{m.kicker}</span>
								<span className="mt-0.5 line-clamp-3 text-[15px] leading-tight font-bold">
									{m.title}
								</span>
							</span>
						</button>
					);
				})}
			</div>
		</section>
	);
}

/** One memory, a thing at a time. Full screen, over everything. */
export function Story({
	memory,
	onClose,
	onFewer,
}: {
	memory: Memory;
	onClose: () => void;
	onFewer: () => void;
}) {
	const [i, setI] = useState(0);
	const [fewer, setFewer] = useState(false);
	const items = memory.links;
	const link = items[i];
	const last = i === items.length - 1;

	const next = useCallback(
		() => setI((x) => Math.min(x + 1, items.length - 1)),
		[items.length],
	);
	const prev = useCallback(() => setI((x) => Math.max(x - 1, 0)), []);

	// Seen once the last one is shown.
	useEffect(() => {
		if (last && !memory.seen)
			api("/api/memories/seen", {
				method: "POST",
				json: { id: memory.id },
			}).catch(() => {});
	}, [last, memory.id, memory.seen]);

	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "ArrowRight" || e.key === " ") {
				e.preventDefault();
				next();
			} else if (e.key === "ArrowLeft") prev();
			else if (e.key === "Escape") onClose();
		};
		window.addEventListener("keydown", onKey);
		document.body.style.overflow = "hidden";
		return () => {
			window.removeEventListener("keydown", onKey);
			document.body.style.overflow = "";
		};
	}, [next, prev, onClose]);

	if (!link) return null;
	const kind = link.kind ?? "site";
	const jump = momentUrl(link.url, link.kept?.moment ?? null);
	const when = link.kept
		? `kept ${dayLabel(link.kept.happenedOn)}`
		: `saved ${shortDate(link.createdAt)}`;

	return (
		<div
			role="dialog"
			aria-modal="true"
			aria-label={`${memory.kicker}: ${memory.title}`}
			className="fixed inset-0 z-50 flex flex-col overflow-hidden text-white"
			style={{ background: "#121418" }}
		>
			{link.image && (
				<img
					src={link.image}
					alt=""
					aria-hidden="true"
					className="absolute inset-0 h-full w-full scale-110 object-cover opacity-45"
					style={{ filter: "blur(40px) saturate(1.3)" }}
				/>
			)}
			<div
				className="absolute inset-0"
				style={{
					background:
						"linear-gradient(rgba(0,0,0,.35), rgba(0,0,0,.15) 40%, rgba(0,0,0,.7))",
				}}
			/>

			<div className="relative mx-auto flex w-full max-w-[520px] flex-1 flex-col px-5 pt-[max(14px,env(safe-area-inset-top))] pb-[max(18px,env(safe-area-inset-bottom))]">
				<div className="flex gap-1" aria-hidden="true">
					{items.map((l, k) => (
						<span
							key={l.id}
							className="h-[3px] flex-1 rounded-full"
							style={{
								background: k <= i ? "#fff" : "rgba(255,255,255,.32)",
							}}
						/>
					))}
				</div>
				<div className="mt-3 flex items-start gap-3">
					<div className="min-w-0 flex-1">
						<div className="text-[12px] opacity-80">{memory.kicker}</div>
						<div className="serif text-[22px] leading-tight font-bold">
							{memory.title}
						</div>
						<div className="mt-0.5 text-[12.5px] opacity-75">
							{i + 1} of {items.length}
							{memory.summary ? ` · ${memory.summary}` : ""}
						</div>
					</div>
					<button
						type="button"
						aria-label="Close"
						className="grid h-10 w-10 shrink-0 place-items-center rounded-full"
						style={{ background: "rgba(255,255,255,.14)" }}
						onClick={onClose}
					>
						<svg
							aria-hidden="true"
							width="16"
							height="16"
							viewBox="0 0 24 24"
							fill="none"
							stroke="currentColor"
							strokeWidth="2.6"
							strokeLinecap="round"
						>
							<path d="M6 6l12 12M18 6L6 18" />
						</svg>
					</button>
				</div>

				{/* The thing itself; tap left or right of it to move. */}
				<div className="relative flex flex-1 flex-col items-center justify-center py-5">
					<button
						type="button"
						aria-label="Previous"
						className="absolute inset-y-0 left-0 z-10 w-1/3"
						onClick={prev}
						disabled={i === 0}
					/>
					<button
						type="button"
						aria-label="Next"
						className="absolute inset-y-0 right-0 z-10 w-2/3"
						onClick={next}
						disabled={last}
					/>
					{link.image ? (
						<img
							key={link.id}
							src={link.image}
							alt=""
							className="max-h-[42vh] w-full max-w-[400px] rounded-2xl object-cover"
							style={{
								aspectRatio: "1.25",
								boxShadow: "0 18px 50px rgba(0,0,0,.45)",
							}}
						/>
					) : (
						<span
							className="grid w-full max-w-[400px] place-items-center rounded-2xl"
							style={{
								aspectRatio: "1.6",
								background: `color-mix(in srgb, var(--k-${kind}) 40%, #1c1f24)`,
							}}
						>
							<KindIcon kind={kind} size={56} />
						</span>
					)}
					<div className="mt-5 w-full max-w-[400px]">
						<div className="text-[12px] opacity-75">
							{KIND_LABELS[kind].one} · {link.site} · {when}
						</div>
						<div className="serif mt-1 text-[24px] leading-tight font-bold">
							{link.title ?? link.url}
						</div>
						{link.kept?.why && (
							<p className="serif mt-2 mb-0 text-[18px] leading-snug italic opacity-95">
								“{link.kept.why}”
							</p>
						)}
						{link.kept?.moment && !jump && (
							<p className="mt-2 mb-0 text-[14.5px] opacity-80">
								{link.kept.moment}
							</p>
						)}
					</div>
				</div>

				<div className="relative z-20 grid grid-cols-2 gap-2.5">
					<a
						href={jump ?? link.url}
						target="_blank"
						rel="noreferrer"
						onClick={() => noteOpened(link.id)}
						className="flex h-12 items-center justify-center gap-2 rounded-xl text-[15px] font-semibold no-underline"
						style={{ background: "#fff", color: "#16181c" }}
					>
						<Icon name="open" size={17} />
						{jump ? `Play from ${link.kept?.moment}` : "Open"}
					</a>
					<RouterLink
						{...(memory.collectionId
							? { to: "/kept", search: { c: memory.collectionId } }
							: { to: "/links", search: { id: link.id } })}
						className="flex h-12 items-center justify-center rounded-xl text-[15px] font-semibold text-white no-underline"
						style={{ background: "rgba(255,255,255,.16)" }}
					>
						{memory.collectionId ? "See collection" : "Details"}
					</RouterLink>
				</div>
				<button
					type="button"
					className="relative z-20 mt-3 self-center text-[13px] underline opacity-75 disabled:no-underline"
					disabled={fewer}
					onClick={async () => {
						await api("/api/memories/fewer", {
							method: "POST",
							json: { rule: memory.rule },
						});
						setFewer(true);
						onFewer();
					}}
				>
					{fewer ? `Got it: ${RULE_FEWER[memory.rule]}` : "Fewer like this"}
				</button>
			</div>
		</div>
	);
}
