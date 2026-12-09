import {
	createRootRoute,
	HeadContent,
	Link,
	Outlet,
	Scripts,
	useRouterState,
} from "@tanstack/react-router";
import { useEffect } from "react";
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
			{ name: "theme-color", content: "#4553c9" },
			{ name: "apple-mobile-web-app-title", content: "Tools" },
			{ name: "apple-mobile-web-app-capable", content: "yes" },
			{ name: "robots", content: "noindex, nofollow" },
		],
		links: [
			{ rel: "manifest", href: "/manifest.webmanifest" },
			{ rel: "icon", href: "/favicon.svg", type: "image/svg+xml" },
			{ rel: "apple-touch-icon", href: "/icon-192.png" },
			{ rel: "preconnect", href: "https://fonts.googleapis.com" },
			{
				rel: "preconnect",
				href: "https://fonts.gstatic.com",
				crossOrigin: "anonymous",
			},
			{
				rel: "stylesheet",
				href: "https://fonts.googleapis.com/css2?family=Outfit:wght@300;400;500;600;700&family=JetBrains+Mono:wght@400;500;600&display=swap",
			},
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
	{ to: "/", label: "Home" },
	{ to: "/drop", label: "Drop" },
	{ to: "/links", label: "Links" },
	{ to: "/settings", label: "Settings" },
] as const;

function Layout() {
	const path = useRouterState({ select: (s) => s.location.pathname });

	useEffect(() => {
		if ("serviceWorker" in navigator && import.meta.env.PROD)
			navigator.serviceWorker.register("/sw.js").catch(() => {});
	}, []);

	// Sign-in and the bookmark-bar popup get no header or tabs.
	if (path === "/login" || path === "/links/save") {
		return (
			<div className="px-4">
				<Outlet />
			</div>
		);
	}
	return (
		<div className="mx-auto max-w-3xl px-4 pb-28 sm:px-6 sm:pb-16">
			<header className="flex items-center gap-x-6 py-4">
				<Link
					to="/"
					className="pen text-[26px] leading-none"
					style={{ color: "var(--text)" }}
				>
					Tools
				</Link>
				<nav className="hidden gap-1 sm:flex">
					{NAV.map((n) => (
						<Link
							key={n.to}
							to={n.to}
							className="nav-link whitespace-nowrap"
							activeOptions={{ exact: n.to === "/" }}
						>
							{n.label}
						</Link>
					))}
				</nav>
				<div className="ml-auto flex items-center gap-2">
					<ThemeToggle />
				</div>
			</header>
			<main>
				<Outlet />
			</main>
			<nav className="tabbar sm:hidden" aria-label="Main">
				{NAV.map((n) => (
					<Link key={n.to} to={n.to} activeOptions={{ exact: n.to === "/" }}>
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
