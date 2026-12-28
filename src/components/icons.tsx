/**
 * The app's icons, drawn inline so they take the theme. Kinds and tools are
 * filled, coloured glyphs (like a Mac sidebar); everything else is a plain
 * stroke in the current text colour.
 */

import type { Kind } from "../lib/links.ts";

type P = { size?: number };

export function KindIcon({ kind, size = 17 }: { kind: Kind } & P) {
	const c = `var(--k-${kind})`;
	const s = { width: size, height: size, viewBox: "0 0 24 24" };
	switch (kind) {
		case "video":
			return (
				<svg aria-hidden="true" {...s}>
					<rect x="2" y="5" width="20" height="14" rx="3.5" fill={c} />
					<path d="M10 9v6l5-3z" fill="#fff" />
				</svg>
			);
		case "music":
			return (
				<svg aria-hidden="true" {...s}>
					<circle cx="12" cy="12" r="10" fill={c} />
					<circle cx="12" cy="12" r="2.4" fill="#fff" />
				</svg>
			);
		case "film":
			return (
				<svg aria-hidden="true" {...s}>
					<path
						d="M3 8a2 2 0 0 1 2-2h14a2 2 0 0 1 2 2v2a2 2 0 0 0 0 4v2a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-2a2 2 0 0 0 0-4z"
						fill={c}
					/>
					<path
						d="M15 7v10"
						stroke="#fff"
						strokeWidth="1.4"
						strokeDasharray="1.6 1.6"
					/>
				</svg>
			);
		case "book":
			return (
				<svg aria-hidden="true" {...s}>
					<path d="M5 3h12a2 2 0 0 1 2 2v16H7a2 2 0 0 1-2-2z" fill={c} />
					<path
						d="M5 19a2 2 0 0 1 2-2h12"
						stroke="#fff"
						strokeWidth="1.6"
						fill="none"
					/>
				</svg>
			);
		case "article":
			return (
				<svg aria-hidden="true" {...s}>
					<rect x="4" y="3" width="16" height="18" rx="2.5" fill={c} />
					<path
						d="M8 8h8M8 12h8M8 16h5"
						stroke="#fff"
						strokeWidth="1.8"
						strokeLinecap="round"
					/>
				</svg>
			);
		case "code":
			return (
				<svg aria-hidden="true" {...s}>
					<rect x="2" y="4" width="20" height="16" rx="3.5" fill={c} />
					<path
						d="M9 9l-3 3 3 3M15 9l3 3-3 3"
						stroke="#fff"
						strokeWidth="1.8"
						fill="none"
						strokeLinecap="round"
						strokeLinejoin="round"
					/>
				</svg>
			);
		case "pdf":
			return (
				<svg aria-hidden="true" {...s}>
					<path
						d="M6 2h8l5 5v13a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2z"
						fill={c}
					/>
					<path d="M14 2v5h5" fill="#fff" opacity=".55" />
				</svg>
			);
		default:
			return (
				<svg aria-hidden="true" {...s}>
					<circle cx="12" cy="12" r="10" fill={c} />
					<path
						d="M2 12h20M12 2c3.2 3 3.2 17 0 20M12 2c-3.2 3-3.2 17 0 20"
						stroke="#fff"
						strokeWidth="1.4"
						fill="none"
					/>
				</svg>
			);
	}
}

const STROKE = {
	fill: "none",
	stroke: "currentColor",
	strokeWidth: 1.9,
	strokeLinecap: "round" as const,
	strokeLinejoin: "round" as const,
};

/** Paths for the plain stroke icons (24×24). */
const PATHS = {
	home: "M4 11l8-7 8 7M6 9.5V20h12V9.5",
	drop: "M12 4v11M7 10l5 5 5-5M5 20h14",
	links:
		"M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
	settings:
		"M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h2M3 12h2M12 3v2M12 19v2M17 7l1.4-1.4M5.6 18.4 7 17M17 17l1.4 1.4M5.6 5.6 7 7",
	kept: "M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.6l-5.1 2.7 1-5.7-4.1-4 5.7-.8z",
	albums:
		"M12 21a9 9 0 1 0 0-18 9 9 0 0 0 0 18zM12 14.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z",
	research:
		"M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01",
	folder: "M3 6h6l2 2h10v11H3z",
	spark:
		"M12 3v4M12 17v4M3 12h4M17 12h4M6 6l2.5 2.5M15.5 15.5L18 18M6 18l2.5-2.5M15.5 8.5L18 6",
	check: "M5 12.5l4.5 4.5L19 7.5",
	collection: "M4 9h16v11H4zM6 6h12M8 3h8",
	up: "M6 15l6-6 6 6",
	down: "M6 9l6 6 6-6",
	grip: "M9 6h.01M15 6h.01M9 12h.01M15 12h.01M9 18h.01M15 18h.01",
	search: "M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4",
	open: "M14 4h6v6M20 4l-9 9M19 14v5a1 1 0 0 1-1 1H5a1 1 0 0 1-1-1V6a1 1 0 0 1 1-1h5",
	copy: "M9 9h10v11H9zM15 9V5a1 1 0 0 0-1-1H5a1 1 0 0 0-1 1v10a1 1 0 0 0 1 1h4",
	phone:
		"M8 2h8a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2zM11 18h2",
	edit: "M4 20h4L19 9l-4-4L4 16zM13.5 6.5l4 4",
	trash: "M4 7h16M9 7V4h6v3M6 7l1 13h10l1-13",
	back: "M15 5l-7 7 7 7",
	plus: "M12 5v14M5 12h14",
	retry:
		"M4 12a8 8 0 0 1 14-5.3L20 9M20 4v5h-5M20 12a8 8 0 0 1-14 5.3L4 15M4 20v-5h5",
	send: "M12 19V5M6 11l6-6 6 6",
	pin: "M9 4h6l-1 6 4 3H6l4-3zM12 13v7",
	download: "M12 4v11M7 10l5 5 5-5M5 20h14",
	sun: "M12 16a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM12 2.6v2.2M12 19.2v2.2M21.4 12h-2.2M4.8 12H2.6M18.6 5.4l-1.6 1.6M7 17l-1.6 1.6M18.6 18.6L17 17M7 7L5.4 5.4",
	moon: "M20.5 14.6A8.6 8.6 0 0 1 9.4 3.5a8.6 8.6 0 1 0 11.1 11.1Z",
};

export type IconName = keyof typeof PATHS;

export function Icon({
	name,
	size = 18,
	strokeWidth,
}: { name: IconName; strokeWidth?: number } & P) {
	return (
		<svg
			aria-hidden="true"
			width={size}
			height={size}
			viewBox="0 0 24 24"
			{...STROKE}
			strokeWidth={strokeWidth ?? STROKE.strokeWidth}
		>
			<path d={PATHS[name]} />
		</svg>
	);
}

/** A tool's sidebar icon: a white glyph on its colour. */
export function ToolIcon({
	name,
	size = 20,
}: {
	name: "home" | "drop" | "links" | "kept" | "albums" | "research" | "settings";
} & P) {
	const bg = name === "home" ? "var(--accent)" : `var(--t-${name})`;
	return (
		<span
			aria-hidden="true"
			style={{
				width: size,
				height: size,
				borderRadius: size * 0.28,
				background: bg,
				color: "#fff",
				display: "inline-flex",
				alignItems: "center",
				justifyContent: "center",
				flexShrink: 0,
			}}
		>
			<Icon name={name} size={size * 0.68} strokeWidth={2.4} />
		</span>
	);
}

/** Glyphs for the other apps on the home page (stroke, white on colour). */
export const APP_GLYPHS = {
	money: "M3 6h18v13H3zM3 10h18M15 15h3",
	tv: "M3 5h18v12H3zM8 21h8M12 17v4",
	comic: "M4 5h16v11H10l-4 4v-4H4z",
	book: "M12 6c-2-1.5-5-2-8-1.5v13c3-.5 6 0 8 1.5 2-1.5 5-2 8-1.5v-13c-3-.5-6 0-8 1.5zM12 6v13",
	calendar: "M4 5h16v15H4zM4 10h16M9 3v4M15 3v4",
	logs: "M5 7h14M5 12h10M5 17h6",
	deploy: "M12 19V5M6 11l6-6 6 6",
	car: "M3 16V7h11l4 4h3v5h-2M15 16H9M5 16H3M3 11h15M7 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4zM17 18a2 2 0 1 0 0-4 2 2 0 0 0 0 4z",
	app: "M5 5h14v14H5z",
} as const;

export type AppGlyph = keyof typeof APP_GLYPHS;

export function AppGlyphIcon({ glyph, size = 26 }: { glyph: AppGlyph } & P) {
	return (
		<svg
			aria-hidden="true"
			width={size}
			height={size}
			viewBox="0 0 24 24"
			{...STROKE}
			stroke="#fff"
			strokeWidth={2}
		>
			<path d={APP_GLYPHS[glyph]} />
		</svg>
	);
}
