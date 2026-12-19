/** Browser-side link types and helpers. */

export const KINDS = [
	"video",
	"music",
	"film",
	"book",
	"article",
	"code",
	"pdf",
	"site",
] as const;
export type Kind = (typeof KINDS)[number];

/** Sidebar and filter names, plural; `one` is for a single link. */
export const KIND_LABELS: Record<Kind, { many: string; one: string }> = {
	video: { many: "Videos", one: "Video" },
	music: { many: "Music", one: "Music" },
	film: { many: "Films & TV", one: "Film" },
	book: { many: "Books", one: "Book" },
	article: { many: "Articles", one: "Article" },
	code: { many: "Code", one: "Code" },
	pdf: { many: "PDFs", one: "PDF" },
	site: { many: "Sites", one: "Site" },
};

/** Tag colours: fixed by name, so a tag keeps its colour everywhere. */
const TAG_COLORS = [
	"#e88a2e",
	"#d9579b",
	"#3fa76b",
	"#3d8fe0",
	"#8a7cdb",
	"#c9a227",
	"#1a9aa0",
	"#e5534b",
];

export function tagColor(tag: string): string {
	let h = 0;
	for (const ch of tag) h = (h * 31 + (ch.codePointAt(0) ?? 0)) >>> 0;
	return TAG_COLORS[h % TAG_COLORS.length];
}

export interface Link {
	id: string;
	url: string;
	title: string | null;
	description: string | null;
	site: string;
	icon: string | null;
	kind: Kind | null;
	/** The saved preview picture, served by this app. */
	image: string | null;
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

const MONTHS = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");

/** "12:14" today, "14 Dec" this year, "14 Dec 2025" before. */
export function shortDate(iso: string): string {
	const d = new Date(iso);
	const now = new Date();
	if (d.toDateString() === now.toDateString())
		return d.toTimeString().slice(0, 5);
	const day = `${d.getDate()} ${MONTHS[d.getMonth()]}`;
	return d.getFullYear() === now.getFullYear()
		? day
		: `${day} ${d.getFullYear()}`;
}
