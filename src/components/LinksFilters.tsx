/**
 * The Links part of the Mac sidebar: kinds, then tags. Choosing one changes
 * the page's address (?kind= / ?tag=), so Back and the address bar work.
 * On the phone the same filters are chips above the list.
 */

import { useNavigate, useRouterState } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import { api } from "../lib/drop.ts";
import { KIND_LABELS, type Kind, tagColor } from "../lib/links.ts";
import { KindIcon } from "./icons.tsx";

export interface Facets {
	kinds: { kind: Kind; count: number }[];
	tags: { tag: string; count: number }[];
}

/** Kinds and tags with counts, kept fresh when links change anywhere. */
export function useFacets(): Facets {
	const [facets, setFacets] = useState<Facets>({ kinds: [], tags: [] });
	useEffect(() => {
		let stop = false;
		const load = () =>
			Promise.all([
				api<Facets["kinds"]>("/api/links/kinds"),
				api<Facets["tags"]>("/api/links/tags"),
			])
				.then(([kinds, tags]) => !stop && setFacets({ kinds, tags }))
				.catch(() => {});
		load();
		let t: ReturnType<typeof setTimeout> | undefined;
		const es = new EventSource("/api/events");
		es.onmessage = (m) => {
			if ((JSON.parse(m.data) as { type: string }).type !== "link") return;
			clearTimeout(t);
			t = setTimeout(load, 800);
		};
		return () => {
			stop = true;
			clearTimeout(t);
			es.close();
		};
	}, []);
	return facets;
}

export function LinksFilters() {
	const { kinds, tags } = useFacets();
	const search = useRouterState({
		select: (s) => s.location.search as { kind?: string; tag?: string },
	});
	const navigate = useNavigate();
	const go = (patch: { kind?: Kind; tag?: string }) =>
		navigate({
			to: "/links",
			search: (s) => ({
				...s,
				...patch,
				id: undefined,
				saved: undefined,
				existed: undefined,
			}),
		});

	return (
		<>
			{kinds.length > 0 && (
				<>
					<div className="label side-label">Kinds</div>
					{kinds.map((k) => (
						<button
							key={k.kind}
							type="button"
							className="side-item"
							aria-current={search.kind === k.kind}
							onClick={() =>
								go({ kind: search.kind === k.kind ? undefined : k.kind })
							}
						>
							<KindIcon kind={k.kind} />
							{KIND_LABELS[k.kind].many}
							<span className="count">{k.count}</span>
						</button>
					))}
				</>
			)}
			{tags.length > 0 && (
				<>
					<div className="label side-label">Tags</div>
					{tags.slice(0, 30).map((t) => (
						<button
							key={t.tag}
							type="button"
							className="side-item"
							aria-current={search.tag === t.tag}
							onClick={() =>
								go({ tag: search.tag === t.tag ? undefined : t.tag })
							}
						>
							<span
								className="dot"
								style={{ background: tagColor(t.tag), margin: "0 4px" }}
							/>
							<span className="one-line">{t.tag}</span>
							<span className="count">{t.count}</span>
						</button>
					))}
				</>
			)}
		</>
	);
}
