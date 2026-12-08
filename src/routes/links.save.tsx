import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useRef, useState } from "react";
import { api } from "../lib/drop.ts";
import type { Link } from "../lib/links.ts";

/**
 * Opened by the "Save to Tools" bookmark-bar button (a small popup) with the
 * current page's url and title. Saves at once, then offers a note and tags.
 */
export const Route = createFileRoute("/links/save")({
	validateSearch: (s: Record<string, unknown>) => ({
		url: typeof s.url === "string" ? s.url : "",
		title: typeof s.title === "string" ? s.title : "",
	}),
	component: SavePage,
});

function SavePage() {
	const { url, title } = Route.useSearch();
	const [link, setLink] = useState<Link | null>(null);
	const [existed, setExisted] = useState(false);
	const [note, setNote] = useState("");
	const [tags, setTags] = useState("");
	const [error, setError] = useState<string | null>(null);
	const [done, setDone] = useState(false);
	const started = useRef(false);

	useEffect(() => {
		if (started.current || !url) return;
		started.current = true;
		api<{ link: Link; existed: boolean }>("/api/links", {
			method: "POST",
			json: { url, title: title || null },
		})
			.then((r) => {
				setLink(r.link);
				setExisted(r.existed);
				setNote(r.link.note ?? "");
				setTags(r.link.tags.join(", "));
			})
			.catch((e) => setError(e.message));
	}, [url, title]);

	const close = () => {
		// A popup closes itself; a normal tab goes to the list.
		if (window.opener) window.close();
		else window.location.href = "/links";
	};

	async function finish() {
		if (link && (note !== (link.note ?? "") || tags !== link.tags.join(", ")))
			await api(`/api/links/${link.id}`, {
				method: "PATCH",
				json: { note, tags },
			});
		setDone(true);
		setTimeout(close, 400);
	}

	if (!url)
		return (
			<p className="py-8 text-center text-[14px] muted">No page to save.</p>
		);

	return (
		<div className="mx-auto max-w-md space-y-3 pt-2">
			{error ? (
				<p className="text-[14px]" style={{ color: "var(--drawably-error)" }}>
					{error}
				</p>
			) : !link ? (
				<p className="text-[14px] muted">Saving…</p>
			) : (
				<>
					<p
						className="text-[13px] font-semibold"
						style={{ color: "var(--accent)" }}
					>
						{done ? "Done ✓" : existed ? "Already saved ✓" : "Saved ✓"}
					</p>
					<section className="panel p-3">
						<div className="text-[15px] font-semibold">
							{link.title ?? title ?? link.url}
						</div>
						<div className="break-all text-[12px] faint">{link.url}</div>
					</section>
					<textarea
						className="field block min-h-[70px] w-full px-3 py-2 text-[14px]"
						placeholder="Note (optional): why you saved it"
						value={note}
						onChange={(e) => setNote(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter" && (e.metaKey || e.ctrlKey)) finish();
						}}
						// biome-ignore lint/a11y/noAutofocus: the popup exists to take this note
						autoFocus
					/>
					<input
						className="field h-10 w-full px-3 text-[14px]"
						placeholder="Tags, comma separated (optional)"
						value={tags}
						onChange={(e) => setTags(e.target.value)}
						onKeyDown={(e) => {
							if (e.key === "Enter") finish();
						}}
					/>
					<button
						type="button"
						className="btn btn-accent w-full py-2 text-[14px]"
						onClick={finish}
					>
						Done
					</button>
				</>
			)}
		</div>
	);
}
