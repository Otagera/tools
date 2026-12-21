import { startRegistration } from "@simplewebauthn/browser";
import { createFileRoute } from "@tanstack/react-router";
import { useCallback, useEffect, useRef, useState } from "react";
import { ThemeToggle } from "../components/ThemeToggle.tsx";
import { api } from "../lib/drop.ts";
import { bookmarklet } from "../lib/links.ts";

export const Route = createFileRoute("/settings")({ component: SettingsPage });

function Section({
	title,
	children,
}: {
	title: string;
	children: React.ReactNode;
}) {
	return (
		<section className="panel space-y-3 p-5">
			<h2 className="text-[16px] font-semibold">{title}</h2>
			{children}
		</section>
	);
}

function SettingsPage() {
	return (
		<div className="mx-auto flex max-w-3xl flex-col gap-4 px-4 pt-6 pb-10 min-[60rem]:px-10 min-[60rem]:pt-10">
			<h1 className="page-title px-1">Settings</h1>
			<Section title="Appearance">
				<div className="flex items-center gap-3">
					<ThemeToggle />
					<span className="text-[14px] muted">
						Light or dark. Until you choose, Tools follows the device.
					</span>
				</div>
			</Section>
			<Notifications />
			<MemoriesSettings />
			<ArtistNames />
			<ChromeLinks />
			<CliTokens />
			<ConnectedApps />
			<Passkeys />
			<button
				type="button"
				className="btn btn-quiet btn-danger self-start px-4 py-2 text-[14px]"
				onClick={async () => {
					await fetch("/auth/logout", { method: "POST" });
					navigator.serviceWorker?.controller?.postMessage("clear");
					location.href = "/login";
				}}
			>
				Sign out
			</button>
		</div>
	);
}

// ----------------------------------------------------------------- memories

interface MemorySettings {
	rules: { rule: string; label: string; level: number }[];
	nudge: boolean;
}

function MemoriesSettings() {
	const [data, setData] = useState<MemorySettings | null>(null);
	const load = useCallback(() => {
		api<MemorySettings>("/api/memories/settings")
			.then(setData)
			.catch(() => {});
	}, []);
	useEffect(load, [load]);
	if (!data) return null;
	const down = data.rules.filter((r) => r.level > 0);

	return (
		<Section title="Memories">
			<p className="text-[14px] muted">
				Worked out each time you open Home, from what you kept and saved.
				Nothing is sent to you about them.
			</p>
			{down.length > 0 && (
				<ul className="space-y-1.5">
					{down.map((r) => (
						<li key={r.rule} className="flex items-center gap-3 text-[14px]">
							<span className="flex-1">
								{r.label}{" "}
								<span className="faint">
									· {r.level >= 2 ? "off" : "less often"}
								</span>
							</span>
							<button
								type="button"
								className="btn btn-quiet px-3 py-1.5 text-[13px]"
								onClick={async () => {
									await api(`/api/memories/rules/${r.rule}`, {
										method: "DELETE",
									});
									load();
								}}
							>
								Bring back
							</button>
						</li>
					))}
				</ul>
			)}
			<label className="flex items-start gap-3 text-[14px]">
				<input
					type="checkbox"
					className="mt-1 h-4 w-4"
					style={{ accentColor: "var(--accent)" }}
					checked={data.nudge}
					onChange={async (e) => {
						await api("/api/nudge", {
							method: "PUT",
							json: { on: e.target.checked },
						});
						load();
					}}
				/>
				<span>
					Remind me Tools exists
					<span className="block text-[13px] faint">
						One notification if you haven't opened it in two weeks, at most once
						a fortnight. Needs notifications on above.
					</span>
				</span>
			</label>
		</Section>
	);
}

// ------------------------------------------------------------ artist names

interface ArtistRule {
	name: string;
	canonical: string;
	source: "you" | "musicbrainz";
}

/** Merged artist names: shown only once there are some. */
function ArtistNames() {
	const [rules, setRules] = useState<ArtistRule[] | null>(null);
	const load = useCallback(() => {
		api<ArtistRule[]>("/api/artists/rules")
			.then(setRules)
			.catch(() => {});
	}, []);
	useEffect(load, [load]);
	if (!rules?.length) return null;
	return (
		<Section title="Artist names">
			<p className="text-[14px] muted">
				Names used as one, for the albums you have and the ones you save later.
				Undo puts back each album's own name.
			</p>
			<ul className="space-y-1.5">
				{rules.map((r) => (
					<li key={r.name} className="flex items-center gap-3 text-[14px]">
						<span className="flex-1">
							{r.name} → <b>{r.canonical}</b>{" "}
							<span className="faint">
								· {r.source === "you" ? "by you" : "same artist on MusicBrainz"}
							</span>
						</span>
						<button
							type="button"
							className="btn btn-quiet px-3 py-1.5 text-[13px]"
							onClick={async () => {
								await api(`/api/artists/rules/${encodeURIComponent(r.name)}`, {
									method: "DELETE",
								});
								load();
							}}
						>
							Undo
						</button>
					</li>
				))}
			</ul>
		</Section>
	);
}

// ------------------------------------------------------------ notifications

const keyBytes = (b64u: string) => {
	const s = atob(b64u.replace(/-/g, "+").replace(/_/g, "/"));
	return Uint8Array.from(s, (c) => c.charCodeAt(0));
};

async function registration(): Promise<ServiceWorkerRegistration | null> {
	if (!("serviceWorker" in navigator) || !("PushManager" in window))
		return null;
	return (await navigator.serviceWorker.getRegistration()) ?? null;
}

function Notifications() {
	const [state, setState] = useState<
		"checking" | "on" | "off" | "denied" | "unsupported"
	>("checking");
	const [msg, setMsg] = useState<string | null>(null);

	useEffect(() => {
		(async () => {
			const reg = await registration();
			if (!reg) return setState("unsupported");
			if (Notification.permission === "denied") return setState("denied");
			setState((await reg.pushManager.getSubscription()) ? "on" : "off");
		})().catch(() => setState("unsupported"));
	}, []);

	async function turnOn() {
		setMsg(null);
		try {
			const reg = await registration();
			if (!reg) throw new Error("This browser can't receive notifications.");
			if ((await Notification.requestPermission()) !== "granted")
				return setState("denied");
			const { publicKey } = await api<{ publicKey: string }>("/api/push/key");
			const sub =
				(await reg.pushManager.getSubscription()) ??
				(await reg.pushManager.subscribe({
					userVisibleOnly: true,
					applicationServerKey: keyBytes(publicKey),
				}));
			await api("/api/push/subscribe", { method: "POST", json: sub.toJSON() });
			setState("on");
		} catch (e) {
			setMsg((e as Error).message);
		}
	}

	async function turnOff() {
		const sub = await (await registration())?.pushManager.getSubscription();
		if (sub) {
			await api("/api/push/unsubscribe", {
				method: "POST",
				json: { endpoint: sub.endpoint },
			});
			await sub.unsubscribe().catch(() => {});
		}
		setState("off");
	}

	return (
		<Section title="Notifications on this device">
			<p className="text-[14px] muted">
				Get a notification when another device drops something here.
			</p>
			{state === "unsupported" && (
				<p className="text-[14px]">
					Not available here. On Android, install Tools first (browser menu →
					Add to Home screen), then open it from the icon.
				</p>
			)}
			{state === "denied" && (
				<p className="text-[14px]">
					Notifications are blocked for this site in the browser settings.
				</p>
			)}
			{state === "off" && (
				<button
					type="button"
					className="btn btn-accent px-4 py-2 text-[14px]"
					onClick={turnOn}
				>
					Turn on
				</button>
			)}
			{state === "on" && (
				<div className="flex gap-2">
					<button
						type="button"
						className="btn px-4 py-2 text-[14px]"
						onClick={turnOff}
					>
						Turn off
					</button>
					<button
						type="button"
						className="btn px-4 py-2 text-[14px]"
						onClick={async () => {
							const r = await api<{ sent: number; failed: number }>(
								"/api/push/test",
								{ method: "POST" },
							);
							setMsg(
								`Sent to ${r.sent} device(s)${r.failed ? `, ${r.failed} failed` : ""}.`,
							);
						}}
					>
						Send a test
					</button>
				</div>
			)}
			{msg && <p className="text-[13px] muted">{msg}</p>}
		</Section>
	);
}

// ------------------------------------------------------------ Chrome + Links

function ChromeLinks() {
	const button = useRef<HTMLAnchorElement>(null);
	const [origin, setOrigin] = useState("");
	const [copied, setCopied] = useState(false);

	useEffect(() => {
		setOrigin(location.origin);
		// React refuses javascript: URLs in markup, so the bookmarklet's href
		// is set directly. Dragging the link to the bookmarks bar keeps it.
		button.current?.setAttribute("href", bookmarklet(location.origin));
	}, []);

	const searchUrl = `${origin}/links?q=%s`;

	return (
		<Section title="Links from Chrome (Mac)">
			<div className="space-y-2">
				<p className="text-[14px] font-medium">Save button</p>
				<p className="text-[14px] muted">
					Drag this to your bookmarks bar. On any page, click it to save the
					page to Links, with an optional note and tags.
				</p>
				{/* biome-ignore lint/a11y/useValidAnchor: a bookmarklet: it exists to be dragged to the bookmarks bar, its real href is set on mount */}
				<a
					ref={button}
					href="#save"
					onClick={(e) => e.preventDefault()}
					className="btn btn-accent inline-block px-4 py-2 text-[14px]"
					title="Drag me to the bookmarks bar"
				>
					Save to Tools
				</a>
			</div>
			<div className="space-y-2">
				<p className="text-[14px] font-medium">Search from the address bar</p>
				<ol className="list-decimal space-y-1 pl-5 text-[14px] muted">
					<li>
						Open <code className="tnum">chrome://settings/searchEngines</code>,
						then next to “Site search” click <b>Add</b>.
					</li>
					<li>
						Name <b>Links</b>, shortcut <b>l</b>, URL:
					</li>
				</ol>
				<div className="flex items-center gap-2">
					<code
						className="tnum min-w-0 flex-1 truncate rounded-lg px-3 py-2 text-[13px]"
						style={{ background: "var(--field)" }}
					>
						{searchUrl}
					</code>
					<button
						type="button"
						className="btn px-3 py-1.5 text-[13px]"
						onClick={async () => {
							await navigator.clipboard.writeText(searchUrl);
							setCopied(true);
							setTimeout(() => setCopied(false), 1500);
						}}
					>
						{copied ? "Copied" : "Copy"}
					</button>
				</div>
				<p className="text-[14px] muted">
					Then type <b>l</b>, a space and your words in the address bar.
				</p>
			</div>
		</Section>
	);
}

// --------------------------------------------------------------- CLI tokens

interface Token {
	id: number;
	name: string;
	device: string;
	createdAt: string;
	lastUsedAt: string | null;
}

function CliTokens() {
	const [tokens, setTokens] = useState<Token[]>([]);
	const [fresh, setFresh] = useState<string | null>(null);

	const load = useCallback(() => {
		api<Token[]>("/api/tokens")
			.then(setTokens)
			.catch(() => {});
	}, []);
	useEffect(load, [load]);

	return (
		<Section title="Mac command line">
			<p className="text-[14px] muted">
				The <code className="tnum">tools</code> command (
				<code className="tnum">bin/tools.mjs</code> in the repo) pushes files
				and the clipboard from the terminal. It needs a token.
			</p>
			{fresh && (
				<div
					className="space-y-2 rounded-lg p-3"
					style={{ background: "var(--field)" }}
				>
					<p className="text-[13px]">
						Shown once. On the Mac, run{" "}
						<code className="tnum">tools login</code> and paste it:
					</p>
					<code className="tnum block break-all text-[13px]">{fresh}</code>
					<button
						type="button"
						className="btn px-3 py-1.5 text-[13px]"
						onClick={() => navigator.clipboard.writeText(fresh)}
					>
						Copy
					</button>
				</div>
			)}
			<ul className="space-y-1 text-[14px]">
				{tokens.map((t) => (
					<li key={t.id} className="flex items-center gap-2">
						<span className="flex-1">
							{t.name} <span className="faint">as {t.device}</span>
						</span>
						<span className="text-[12px] faint">
							{t.lastUsedAt
								? `used ${t.lastUsedAt.slice(0, 10)}`
								: "never used"}
						</span>
						<button
							type="button"
							className="underline text-[13px]"
							onClick={async () => {
								if (!confirm(`Revoke ${t.name}?`)) return;
								await api(`/api/tokens/${t.id}`, { method: "DELETE" });
								load();
							}}
						>
							Revoke
						</button>
					</li>
				))}
			</ul>
			<button
				type="button"
				className="btn px-4 py-2 text-[14px]"
				onClick={async () => {
					const r = await api<{ token: string }>("/api/tokens", {
						method: "POST",
						json: { name: "Mac CLI", device: "Mac" },
					});
					setFresh(r.token);
					load();
				}}
			>
				New token
			</button>
		</Section>
	);
}

// ----------------------------------------------------------- connected apps

interface Grant {
	id: number;
	name: string;
	device: string;
	createdAt: string;
	lastUsedAt: string | null;
}

function ConnectedApps() {
	const [grants, setGrants] = useState<Grant[]>([]);
	// Read after hydration: the server render doesn't know the origin.
	const [origin, setOrigin] = useState("");
	useEffect(() => setOrigin(location.origin), []);

	const load = useCallback(() => {
		api<Grant[]>("/api/oauth/grants")
			.then(setGrants)
			.catch(() => {});
	}, []);
	useEffect(load, [load]);

	return (
		<Section title="Connected apps">
			<p className="text-[14px] muted">
				Apps like Claude can search your links and use Drop. Add{" "}
				<code className="tnum break-all">{`${origin}/mcp`}</code> as a custom
				connector; you'll be asked to allow it here.
			</p>
			{grants.length > 0 ? (
				<ul className="space-y-1 text-[14px]">
					{grants.map((g) => (
						<li key={g.id} className="flex items-center gap-2">
							<span className="flex-1">
								{g.name}{" "}
								<span className="faint">since {g.createdAt.slice(0, 10)}</span>
							</span>
							<span className="text-[12px] faint">
								{g.lastUsedAt
									? `used ${g.lastUsedAt.slice(0, 10)}`
									: "never used"}
							</span>
							<button
								type="button"
								className="underline text-[13px]"
								onClick={async () => {
									if (!confirm(`Disconnect ${g.name}?`)) return;
									await api(`/api/oauth/grants/${g.id}`, {
										method: "DELETE",
									});
									load();
								}}
							>
								Disconnect
							</button>
						</li>
					))}
				</ul>
			) : (
				<p className="text-[13px] faint">None yet.</p>
			)}
		</Section>
	);
}

// ----------------------------------------------------------------- passkeys

interface Passkey {
	id: string;
	name: string;
	createdAt: string;
	lastUsedAt: string | null;
}

function Passkeys() {
	const [keys, setKeys] = useState<Passkey[]>([]);
	const [code, setCode] = useState<string | null>(null);
	const [msg, setMsg] = useState<string | null>(null);

	const load = useCallback(() => {
		api<Passkey[]>("/auth/passkeys")
			.then(setKeys)
			.catch(() => {});
	}, []);
	useEffect(load, [load]);

	async function addHere() {
		setMsg(null);
		try {
			const optionsJSON = await api<
				Parameters<typeof startRegistration>[0]["optionsJSON"]
			>("/auth/register/options", { method: "POST", json: {} });
			await api("/auth/register/verify", {
				method: "POST",
				json: { response: await startRegistration({ optionsJSON }) },
			});
			load();
		} catch (e) {
			setMsg((e as Error).message);
		}
	}

	return (
		<Section title="Passkeys">
			<ul className="space-y-1 text-[14px]">
				{keys.map((k) => (
					<li key={k.id} className="flex items-center gap-2">
						<span className="flex-1">{k.name}</span>
						<span className="text-[12px] faint">
							{k.lastUsedAt
								? `used ${k.lastUsedAt.slice(0, 10)}`
								: "never used"}
						</span>
						<button
							type="button"
							className="underline text-[13px]"
							onClick={async () => {
								if (!confirm(`Remove ${k.name}?`)) return;
								try {
									await api("/auth/passkeys/remove", {
										method: "POST",
										json: { id: k.id },
									});
									load();
								} catch (e) {
									setMsg((e as Error).message);
								}
							}}
						>
							Remove
						</button>
					</li>
				))}
			</ul>
			<div className="flex flex-wrap gap-2">
				<button
					type="button"
					className="btn px-4 py-2 text-[14px]"
					onClick={addHere}
				>
					Add a passkey here
				</button>
				<button
					type="button"
					className="btn px-4 py-2 text-[14px]"
					onClick={async () => {
						const r = await api<{ code: string }>("/auth/link-code", {
							method: "POST",
						});
						setCode(r.code);
					}}
				>
					Add another device
				</button>
			</div>
			{code && (
				<p className="text-[14px]">
					On the other device, open Tools → “New device? Use a code” and enter{" "}
					<code className="tnum text-[16px] font-semibold">{code}</code> (valid
					10 minutes).
				</p>
			)}
			{msg && <p className="text-[13px] muted">{msg}</p>}
		</Section>
	);
}
