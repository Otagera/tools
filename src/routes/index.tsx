import { createFileRoute, Link } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { APPS } from "../lib/apps.ts";
import { api, type DropItem, soleUrl, timeAgo } from "../lib/drop.ts";

export const Route = createFileRoute("/")({ component: Home });

/** Tools that live in this app. New ones get a line here and a route. */
const TOOLS = [
	{
		to: "/drop",
		name: "Drop",
		what: "Send text, links and files between your phone and Mac.",
	},
	{
		to: "/links",
		name: "Links",
		what: "Save pages and find them again by what they said.",
	},
] as const;

function Home() {
	const [latest, setLatest] = useState<DropItem | null>(null);
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		api<{ items: DropItem[] }>("/api/items?limit=1")
			.then((r) => setLatest(r.items[0] ?? null))
			.catch(() => {});
	}, []);

	return (
		<div className="space-y-8">
			<section>
				<h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide muted">
					Tools
				</h2>
				<div className="grid gap-3 sm:grid-cols-2">
					{TOOLS.map((t) => (
						<Link
							key={t.to}
							to={t.to}
							className="panel block p-4 hover:opacity-90"
						>
							<div className="text-[17px] font-semibold">{t.name}</div>
							<p className="mt-1 text-[14px] muted">{t.what}</p>
						</Link>
					))}
				</div>
			</section>

			{latest && (
				<section>
					<h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide muted">
						Last drop
					</h2>
					<div className="panel flex items-center gap-3 p-4">
						<div className="min-w-0 flex-1">
							<div className="truncate text-[15px]">
								{latest.kind === "file" ? latest.name : latest.text}
							</div>
							<div className="text-[12px] faint">
								{latest.device} · {timeAgo(latest.createdAt)}
							</div>
						</div>
						{latest.kind === "text" ? (
							<button
								type="button"
								className="btn px-3 py-1.5 text-[13px]"
								onClick={async () => {
									await navigator.clipboard.writeText(latest.text ?? "");
									setCopied(true);
									setTimeout(() => setCopied(false), 1500);
								}}
							>
								{copied
									? "Copied"
									: soleUrl(latest.text)
										? "Copy link"
										: "Copy"}
							</button>
						) : (
							<Link to="/drop" className="btn px-3 py-1.5 text-[13px]">
								Open
							</Link>
						)}
					</div>
				</section>
			)}

			<section>
				<h2 className="mb-3 text-[13px] font-semibold uppercase tracking-wide muted">
					Apps
				</h2>
				<div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
					{APPS.map((a) => (
						<a
							key={a.url}
							href={a.url}
							target="_blank"
							rel="noreferrer"
							className="panel block p-3 hover:opacity-90"
						>
							<div className="text-[15px] font-semibold">{a.name}</div>
							<div className="text-[12px] muted">{a.what}</div>
						</a>
					))}
				</div>
			</section>
		</div>
	);
}
