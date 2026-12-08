/** Browser-side link types and helpers. */

export interface Link {
	id: string;
	url: string;
	title: string | null;
	description: string | null;
	site: string;
	icon: string | null;
	note: string | null;
	tags: string[];
	fetchStatus: "pending" | "ok" | "failed";
	fetchError: string | null;
	device: string;
	createdAt: string;
	updatedAt: string;
	snippet?: string | null;
}

/** The first http(s) URL in a piece of text. */
export function firstUrl(text: string | null | undefined): string | null {
	const m = (text ?? "").match(/https?:\/\/[^\s<>"']+[^\s<>"'.,;:!?)\]]/);
	return m ? m[0] : null;
}

/** Split an FTS snippet ("…the [recipe] for…") into plain and highlighted parts, keyed by offset. */
export function snippetParts(
	s: string,
): { text: string; hit: boolean; key: string }[] {
	let at = 0;
	return s
		.split(/(\[[^\]]*\])/)
		.filter(Boolean)
		.map((p) => {
			const key = String(at);
			at += p.length;
			return p.startsWith("[") && p.endsWith("]")
				? { text: p.slice(1, -1), hit: true, key }
				: { text: p, hit: false, key };
		});
}

export const bookmarklet = (origin: string) =>
	`javascript:(()=>{window.open('${origin}/links/save?url='+encodeURIComponent(location.href)+'&title='+encodeURIComponent(document.title),'tools-save','width=440,height=560')})()`;
