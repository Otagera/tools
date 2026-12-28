import {
	createRootRoute,
	HeadContent,
	Link,
	Outlet,
	Scripts,
	useRouterState,
} from "@tanstack/react-router";
import { useEffect } from "react";
import { ToolIcon } from "../components/icons.tsx";
import { KeptSidebar } from "../components/KeptSidebar.tsx";
import { LinksFilters } from "../components/LinksFilters.tsx";
import { ThemeToggle } from "../components/ThemeToggle.tsx";
import appCss from "../styles.css?url";

/** Applied before first paint, so a dark-theme user never sees a light flash. */
const themeInit = `(function(){try{var t=localStorage.getItem('tools-theme');if(t==='light'||t==='dark'){document.documentElement.setAttribute('data-theme',t)}}catch(e){}})()`;

export const Route = createRootRoute({
	head: () => ({
		meta: [
			{ charSet: "utf-8" },
			{
				name: "viewport",
				content: "width=device-width, initial-scale=1, viewport-fit=cover",
			},
			{ title: "Tools" },
			{ name: "description", content: "Small personal utilities" },
			{
				name: "theme-color",
				content: "#f4f5f7",
				media: "(prefers-color-scheme: light)",
			},
			{
				name: "theme-color",
				content: "#16181c",
				media: "(prefers-color-scheme: dark)",
			},
			{ name: "apple-mobile-web-app-title", content: "Tools" },
			{ name: "apple-mobile-web-app-capable", content: "yes" },
			{ name: "robots", content: "noindex, nofollow" },
		],
		links: [
			{ rel: "manifest", href: "/manifest.webmanifest" },
			{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
			{ rel: "apple-touch-icon", href: "/icon-192.png" },
			{ rel: "stylesheet", href: appCss },
		],
	}),
	shellComponent: RootDocument,
	component: Layout,
});

function RootDocument({ children }: { children: React.ReactNode }) {
	return (
		<html lang="en">
			<head>
				{/* biome-ignore lint/security/noDangerouslySetInnerHtml: static pre-paint theme script */}
				<script dangerouslySetInnerHTML={{ __html: themeInit }} />
				{/* Browser error capture; an empty script when not configured. */}
				<script src="/chatterbox.js" />
				<HeadContent />
			</head>
			<body>
				{children}
				<Scripts />
			</body>
		</html>
	);
}

const NAV = [
	{ to: "/", label: "Home", icon: "home" },
	{ to: "/drop", label: "Drop", icon: "drop" },
	{ to: "/links", label: "Links", icon: "links" },
	{ to: "/kept", label: "Kept", icon: "kept" },
	{ to: "/albums", label: "Albums", icon: "albums" },
	{ to: "/research", label: "Research", icon: "research" },
	{ to: "/settings", label: "Settings", icon: "settings" },
] as const;

/** Not in the phone's tab bar: reached from Home there. */
const ON_HOME: readonly string[] = ["/albums", "/research"];

function Layout() {
	const path = useRouterState({ select: (s) => s.location.pathname });

	useEffect(() => {
		if ("serviceWorker" in navigator && import.meta.env.PROD)
			navigator.serviceWorker.register("/sw.js").catch(() => {});
	}, []);

	// Sign-in and the bookmark-bar popup get no sidebar or tabs.
	if (path === "/login" || path === "/links/save") {
		return (
			<div className="px-4">
				<Outlet />
			</div>
		);
	}
	return (
		<div className="shell">
			<aside className="sidebar" aria-label="Tools">
				<Link
					to="/"
					className="serif px-2.5 pb-4 text-[26px] font-bold"
					style={{ color: "var(--text)", textDecoration: "none" }}
				>
					Tools
				</Link>
				<nav aria-label="Main" className="flex flex-col gap-0.5">
					{NAV.map((n) => (
						<Link
							key={n.to}
							to={n.to}
							className="side-item"
							activeOptions={{ exact: n.to === "/", includeSearch: false }}
						>
							<ToolIcon name={n.icon} />
							{n.label}
						</Link>
					))}
				</nav>
				{path.startsWith("/links") && <LinksFilters />}
				{path.startsWith("/kept") && <KeptSidebar />}
				<div className="mt-auto flex items-center gap-2 px-2.5 pt-6">
					<ThemeToggle />
				</div>
			</aside>
			<main className="min-w-0 pb-28 min-[60rem]:pb-0">
				<Outlet />
			</main>
			<nav className="tabbar" aria-label="Main">
				{/* Five fit the phone's tab bar; the rest are on Home there. */}
				{NAV.filter((n) => !ON_HOME.includes(n.to)).map((n) => (
					<Link
						key={n.to}
						to={n.to}
						activeOptions={{ exact: n.to === "/", includeSearch: false }}
					>
						<NavIcon name={n.label} />
						{n.label}
					</Link>
				))}
			</nav>
		</div>
	);
}

const ICON_PATHS: Record<string, string> = {
	Home: "M4 11l8-7 8 7M6 9.5V20h12V9.5",
	Drop: "M12 4v11M7 10l5 5 5-5M5 20h14",
	Links:
		"M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1",
	Kept: "M12 3.6l2.5 5.2 5.7.8-4.1 4 1 5.7L12 16.6l-5.1 2.7 1-5.7-4.1-4 5.7-.8z",
	Settings:
		"M12 15a3 3 0 1 0 0-6 3 3 0 0 0 0 6zM19 12h2M3 12h2M12 3v2M12 19v2M17 7l1.4-1.4M5.6 18.4 7 17M17 17l1.4 1.4M5.6 5.6 7 7",
};

function NavIcon({ name }: { name: string }) {
	return (
		<svg
			aria-hidden="true"
			width="20"
			height="20"
			viewBox="0 0 24 24"
			fill="none"
			stroke="currentColor"
			strokeWidth={1.8}
			strokeLinecap="round"
			strokeLinejoin="round"
		>
			<path d={ICON_PATHS[name]} />
		</svg>
	);
}
