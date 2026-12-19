import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { Icon } from "../components/icons.tsx";
import { api } from "../lib/drop.ts";
import { firstUrl, type Link, tagColor, today } from "../lib/links.ts";

/**
 * Where a shared link lands (sw.js sends link shares here; files and plain
 * text still go straight to Drop). Android allows one share entry per app,
 * so this screen is the fork: send it to the Mac, or keep it in Links.
 */
export const Route = createFileRoute("/shared")({
	validateSearch: (s: Record<string, unknown>) => ({
		title: typeof s.title === "string" ? s.title : "",
		text: typeof s.text === "string" ? s.text : "",
		url: typeof s.url === "string" ? s.url : "",
	}),
	component: SharedPage,
});

function SharedPage() {
	const { title, text, url } = Route.useSearch();
	const navigate = useNavigate();
	const link = firstUrl(url) ?? firstUrl(text) ?? "";
	// What Drop gets: everything shared, with the url once.
	const full = [title, text, url]
		.filter(
			(v, i, all) => v.trim() && !all.slice(0, i).some((o) => o.includes(v)),
		)
		.join("\n")
		.trim();
	const [note, setNote] = useState("");
	const [tags, setTags] = useState<string[]>([]);
	const [chosen, setChosen] = useState<string[]>([]);
	useEffect(() => {
		api<{ tag: string }[]>("/api/links/tags")
			.then((r) => setTags(r.slice(0, 10).map((t) => t.tag)))
			.catch(() => {});
	}, []);
	const [busy, setBusy] = useState<"drop" | "link" | "keep" | null>(null);
	const [error, setError] = useState<string | null>(null);

	async function sendToMac() {
		setBusy("drop");
		setError(null);
		try {
			await api("/api/items", {
				method: "POST",
				json: { text: note.trim() ? `${full}\n${note.trim()}` : full },
			});
			navigate({ to: "/drop" });
		} catch (e) {
			setError((e as Error).message);
			setBusy(null);
		}
	}

	/** Save it; keeping it too makes the note the reason it stood out. */
	async function saveLink(keep = false) {
		setBusy(keep ? "keep" : "link");
		setError(null);
		try {
			const r = await api<{ link: Link; existed: boolean }>("/api/links", {
				method: "POST",
				json: {
					url: link,
					title: title || null,
					note: keep ? null : note,
					tags: chosen,
					keep: keep
						? { why: note.trim() || null, happenedOn: today() }
						: undefined,
				},
			});
			navigate({
				to: "/links",
				search: keep
					? { id: r.link.id }
					: { saved: r.link.id, existed: r.existed ? 1 : undefined },
			});
		} catch (e) {
			setError((e as Error).message);
			setBusy(null);
		}
	}

	if (!link) {
		return (
			<p className="py-8 text-center text-[14px] muted">
				Nothing to share. Go to{" "}
				<a className="underline" href="/drop">
					Drop
				</a>
				.
			</p>
		);
	}

	let site = "";
	try {
		site = new URL(link).hostname.replace(/^www\./, "");
	} catch {}

	return (
		<div className="mx-auto flex max-w-md flex-col gap-5 px-5 pt-6 pb-10">
			<h1 className="page-title">Shared with Tools</h1>
			<section
				className="flex items-center gap-4 rounded-2xl p-4"
				style={{ background: "var(--accent-soft)" }}
			>
				<span
					aria-hidden="true"
					className="grid h-14 w-14 shrink-0 place-items-center rounded-xl"
					style={{
						background: "var(--card)",
						color: "var(--accent-text)",
						transform: "rotate(-5deg)",
						boxShadow: "var(--shadow)",
					}}
				>
					<Icon name="links" size={24} />
				</span>
				<div className="min-w-0">
					<div className="label" style={{ color: "var(--accent-text)" }}>
						New link
					</div>
					<div className="one-line mt-0.5 text-[16px] font-semibold">
						{title || site || link}
					</div>
					<div className="one-line tnum text-[12px] faint">{site || link}</div>
				</div>
			</section>

			<label className="flex flex-col gap-1.5">
				<span className="label">Note</span>
				<input
					className="field h-12 w-full px-3.5 text-[15px]"
					placeholder="Why you saved it, or why it stood out"
					value={note}
					onChange={(e) => setNote(e.target.value)}
				/>
			</label>

			{tags.length > 0 && (
				<div className="flex flex-col gap-2">
					<span className="label">Tags</span>
					<div className="flex flex-wrap gap-2">
						{tags.map((t) => {
							const on = chosen.includes(t);
							return (
								<button
									key={t}
									type="button"
									className="chip"
									style={{ minHeight: 36, fontSize: 13.5 }}
									aria-pressed={on}
									onClick={() =>
										setChosen((c) =>
											on ? c.filter((x) => x !== t) : [...c, t],
										)
									}
								>
									<span className="dot" style={{ background: tagColor(t) }} />
									{t}
								</button>
							);
						})}
					</div>
				</div>
			)}

			<div className="grid grid-cols-3 gap-2.5 pt-1">
				<button
					type="button"
					className="btn h-14 text-[15px]"
					disabled={busy !== null}
					onClick={sendToMac}
				>
					{busy === "drop" ? "Sending…" : "Send to Mac"}
				</button>
				<button
					type="button"
					className="btn h-14 text-[15px]"
					disabled={busy !== null}
					onClick={() => saveLink(true)}
					style={{
						background: "color-mix(in srgb, var(--t-kept) 16%, var(--card))",
						color: "var(--text)",
					}}
				>
					{busy === "keep" ? "Keeping…" : "★ Keep"}
				</button>
				<button
					type="button"
					className="btn btn-accent h-14 text-[15px]"
					disabled={busy !== null}
					onClick={() => saveLink()}
				>
					{busy === "link" ? "Saving…" : "Save link"}
				</button>
			</div>
			{error && (
				<p className="text-[13px]" style={{ color: "var(--error)" }}>
					{error}
				</p>
			)}
		</div>
	);
}
