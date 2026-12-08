import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { useState } from "react";
import { api } from "../lib/drop.ts";
import { firstUrl, type Link } from "../lib/links.ts";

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
	const [busy, setBusy] = useState<"drop" | "link" | null>(null);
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

	async function saveLink() {
		setBusy("link");
		setError(null);
		try {
			const r = await api<{ link: Link; existed: boolean }>("/api/links", {
				method: "POST",
				json: { url: link, title: title || null, note },
			});
			navigate({
				to: "/links",
				search: { saved: r.link.id, existed: r.existed ? 1 : undefined },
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

	return (
		<div className="mx-auto max-w-md space-y-4 pt-4">
			<section className="panel space-y-2 p-4">
				{title && <div className="text-[16px] font-semibold">{title}</div>}
				<div className="break-all text-[13px] muted">{link}</div>
			</section>
			<input
				className="field h-11 w-full px-3 text-[15px]"
				placeholder="Add a note (optional)"
				value={note}
				onChange={(e) => setNote(e.target.value)}
			/>
			<div className="grid grid-cols-2 gap-3">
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
					className="btn btn-accent h-14 text-[15px]"
					disabled={busy !== null}
					onClick={saveLink}
				>
					{busy === "link" ? "Saving…" : "Save link"}
				</button>
			</div>
			{error && (
				<p className="text-[13px]" style={{ color: "var(--drawably-error)" }}>
					{error}
				</p>
			)}
		</div>
	);
}
