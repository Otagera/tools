/** Browser-side Research types and helpers. */

import { useEffect } from "react";
import type { Link } from "./links.ts";

export type Status = "open" | "bought" | "dropped";

export interface SourcePreview {
	linkId: string;
	name: string;
	site: string;
	/** Naira; null if not priced yet. */
	total: number | null;
}

export interface Folder {
	id: string;
	name: string;
	status: Status;
	boughtLinkId: string | null;
	/** The source it was bought from. */
	bought: SourcePreview | null;
	x: number;
	y: number;
	count: number;
	unpriced: number;
	cheapest: SourcePreview | null;
	range: { low: number; high: number } | null;
	preview: SourcePreview[];
	createdAt: string;
	updatedAt: string;
}

export interface Source {
	link: Link;
	price: number | null;
	extra: number | null;
	total: number | null;
	currency: "NGN";
	detail: string | null;
	addedBy: "you" | "claude";
	pricedAt: string | null;
	x: number;
	y: number;
	cheapest: boolean;
	addedAt: string;
}

/** ₦43,500 or ₦120,000.50. */
export function naira(n: number | null | undefined): string {
	if (n === null || n === undefined) return "No price";
	return `₦${n.toLocaleString("en-NG", {
		minimumFractionDigits: Number.isInteger(n) ? 0 : 2,
		maximumFractionDigits: 2,
	})}`;
}

/** ₦43k, ₦1.2m: for the small cards on a folder. */
export function nairaShort(n: number | null): string {
	if (n === null) return "—";
	if (n >= 1_000_000)
		return `₦${(n / 1_000_000).toFixed(n >= 10_000_000 ? 0 : 1).replace(/\.0$/, "")}m`;
	if (n >= 10_000) return `₦${Math.round(n / 1000)}k`;
	return naira(n);
}

/** Run `fn` when research or its links change (debounced), e.g. to reload. */
export function useResearchReload(fn: () => void, wait = 400): void {
	useEffect(() => {
		let t: ReturnType<typeof setTimeout> | undefined;
		const es = new EventSource("/api/events");
		es.onmessage = (m) => {
			const { type } = JSON.parse(m.data) as { type: string };
			// Link events fill in a source's title and picture after its fetch.
			if (type !== "research" && type !== "link") return;
			clearTimeout(t);
			t = setTimeout(fn, wait);
		};
		return () => {
			clearTimeout(t);
			es.close();
		};
	}, [fn, wait]);
}

/** Run `fn` when Escape is pressed, e.g. to close a panel. */
export function useEscape(fn: () => void): void {
	useEffect(() => {
		const onKey = (e: KeyboardEvent) => {
			if (e.key === "Escape") fn();
		};
		window.addEventListener("keydown", onKey);
		return () => window.removeEventListener("keydown", onKey);
	}, [fn]);
}

/** A Claude chat that starts the search; Claude adds what it finds through the Tools connector. */
export function askClaudeUrl(folder?: string): string {
	const q = folder
		? `Find more places in Nigeria where I can buy "${folder}", with prices in naira, and add them to my Research folder "${folder}" in Tools.`
		: "Help me research something I want to buy: find places in Nigeria selling it, with prices in naira, and add them to a Research folder in Tools.";
	return `https://claude.ai/new?q=${encodeURIComponent(q)}`;
}
