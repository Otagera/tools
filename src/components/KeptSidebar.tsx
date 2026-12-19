import { Link, useRouterState } from "@tanstack/react-router";
import { useCallback, useEffect, useState } from "react";
import { api } from "../lib/drop.ts";
import type { Collection } from "../lib/links.ts";
import { Icon } from "./icons.tsx";

/** Run `fn` when links or collections change (debounced), e.g. to reload. */
export function useLiveReload(fn: () => void, wait = 500): void {
	useEffect(() => {
		let t: ReturnType<typeof setTimeout> | undefined;
		const es = new EventSource("/api/events");
		es.onmessage = (m) => {
			const { type } = JSON.parse(m.data) as { type: string };
			if (type !== "link" && type !== "collection") return;
			clearTimeout(t);
			t = setTimeout(fn, wait);
		};
		return () => {
			clearTimeout(t);
			es.close();
		};
	}, [fn, wait]);
}

/** The collections, kept current. */
export function useCollections(): {
	collections: Collection[];
	reload: () => void;
} {
	const [collections, setCollections] = useState<Collection[]>([]);
	const reload = useCallback(() => {
		api<Collection[]>("/api/collections")
			.then(setCollections)
			.catch(() => {});
	}, []);
	useEffect(reload, [reload]);
	useLiveReload(reload);
	return { collections, reload };
}

export function useKeptYears(): { year: number; count: number }[] {
	const [years, setYears] = useState<{ year: number; count: number }[]>([]);
	const load = useCallback(() => {
		api<{ years: { year: number; count: number }[] }>("/api/kept?limit=1")
			.then((r) => setYears(r.years))
			.catch(() => {});
	}, []);
	useEffect(load, [load]);
	useLiveReload(load);
	return years;
}

/** Under the nav on the Mac, on Kept: years, then collections. */
export function KeptSidebar() {
	const years = useKeptYears();
	const { collections } = useCollections();
	const search = useRouterState({
		select: (s) =>
			s.location.search as { year?: number; c?: string; view?: string },
	});

	return (
		<>
			{years.length > 1 && (
				<>
					<div className="label side-label">Years</div>
					{years.map((y) => (
						<Link
							key={y.year}
							to="/kept"
							search={{ year: y.year }}
							className="side-item"
							data-status={
								search.year === y.year && !search.c ? "active" : undefined
							}
						>
							<span className="tnum">{y.year}</span>
							<span className="count">{y.count}</span>
						</Link>
					))}
				</>
			)}
			<div className="label side-label">Collections</div>
			{collections.map((c) => (
				<Link
					key={c.id}
					to="/kept"
					search={{ c: c.id }}
					className="side-item"
					data-status={search.c === c.id ? "active" : undefined}
				>
					<span className="faint">
						<Icon name="collection" size={16} />
					</span>
					<span className="one-line">{c.name}</span>
					<span className="count">{c.count}</span>
				</Link>
			))}
			<Link
				to="/kept"
				search={{ view: "collections", add: 1 }}
				className="side-item faint"
			>
				<Icon name="plus" size={16} />
				New collection
			</Link>
		</>
	);
}
