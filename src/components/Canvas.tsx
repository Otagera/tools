/**
 * A dotted canvas you can pan (drag the background, or scroll) and zoom
 * (the buttons, or pinch / ⌘-scroll), with cards placed on it and dragged
 * around. Positions are in canvas units; the page saves them.
 */

import {
	createContext,
	type KeyboardEvent,
	type PointerEvent,
	type ReactNode,
	type RefObject,
	useContext,
	useEffect,
	useImperativeHandle,
	useRef,
	useState,
} from "react";

export interface View {
	x: number;
	y: number;
	scale: number;
}

export interface CanvasHandle {
	/** The canvas point at the middle of what's on screen. */
	center(): { x: number; y: number };
}

const MIN = 0.3;
const MAX = 2;
const DOT = 24;
const clamp = (s: number) => Math.min(MAX, Math.max(MIN, s));

const ScaleContext = createContext(1);

/** The view is kept per canvas (by key) for the session, so going back lands where you were. */
function savedView(key: string): View {
	try {
		const v = JSON.parse(sessionStorage.getItem(`canvas:${key}`) ?? "null");
		if (v && Number.isFinite(v.x) && Number.isFinite(v.y) && v.scale > 0)
			return { x: v.x, y: v.y, scale: clamp(v.scale) };
	} catch {}
	return { x: 0, y: 0, scale: 1 };
}

export function Canvas({
	viewKey,
	label,
	children,
	overlay,
	handle,
}: {
	viewKey: string;
	label: string;
	children: ReactNode;
	/** Fixed on top of the canvas: toolbars, the summary card. */
	overlay?: ReactNode;
	handle?: RefObject<CanvasHandle | null>;
}) {
	const box = useRef<HTMLDivElement>(null);
	const [view, setView] = useState<View>({ x: 0, y: 0, scale: 1 });
	const pan = useRef<{ px: number; py: number; x: number; y: number } | null>(
		null,
	);
	const pointers = useRef(new Map<number, { x: number; y: number }>());
	const pinch = useRef<{ d: number; scale: number } | null>(null);

	useEffect(() => setView(savedView(viewKey)), [viewKey]);
	useEffect(() => {
		try {
			sessionStorage.setItem(`canvas:${viewKey}`, JSON.stringify(view));
		} catch {}
	}, [view, viewKey]);

	useImperativeHandle(handle, () => ({
		center() {
			const r = box.current?.getBoundingClientRect();
			const w = r?.width ?? 800;
			const h = r?.height ?? 600;
			return {
				x: Math.round((w / 2 - view.x) / view.scale),
				y: Math.round((h / 2 - view.y) / view.scale),
			};
		},
	}));

	/** Zoom to `scale`, keeping the screen point (sx, sy) still. */
	function zoomAt(scale: number, sx: number, sy: number) {
		setView((v) => {
			const s = clamp(scale);
			return {
				scale: s,
				x: sx - ((sx - v.x) * s) / v.scale,
				y: sy - ((sy - v.y) * s) / v.scale,
			};
		});
	}

	function zoomBy(f: number) {
		const r = box.current?.getBoundingClientRect();
		zoomAt(view.scale * f, (r?.width ?? 0) / 2, (r?.height ?? 0) / 2);
	}

	// Wheel needs passive: false to stop the page zooming or scrolling.
	useEffect(() => {
		const el = box.current;
		if (!el) return;
		const onWheel = (e: WheelEvent) => {
			e.preventDefault();
			const r = el.getBoundingClientRect();
			if (e.ctrlKey || e.metaKey) {
				setView((v) => {
					const s = clamp(v.scale * Math.exp(-e.deltaY * 0.01));
					const sx = e.clientX - r.left;
					const sy = e.clientY - r.top;
					return {
						scale: s,
						x: sx - ((sx - v.x) * s) / v.scale,
						y: sy - ((sy - v.y) * s) / v.scale,
					};
				});
			} else setView((v) => ({ ...v, x: v.x - e.deltaX, y: v.y - e.deltaY }));
		};
		el.addEventListener("wheel", onWheel, { passive: false });
		return () => el.removeEventListener("wheel", onWheel);
	}, []);

	function onPointerDown(e: PointerEvent<HTMLDivElement>) {
		// Only the background pans; cards handle their own drags.
		if ((e.target as HTMLElement).closest("[data-card]")) return;
		pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
		e.currentTarget.setPointerCapture(e.pointerId);
		if (pointers.current.size === 2) {
			const [a, b] = [...pointers.current.values()];
			pinch.current = {
				d: Math.hypot(a.x - b.x, a.y - b.y),
				scale: view.scale,
			};
			pan.current = null;
		} else pan.current = { px: e.clientX, py: e.clientY, x: view.x, y: view.y };
	}

	function onPointerMove(e: PointerEvent<HTMLDivElement>) {
		if (!pointers.current.has(e.pointerId)) return;
		pointers.current.set(e.pointerId, { x: e.clientX, y: e.clientY });
		if (pinch.current && pointers.current.size === 2) {
			const [a, b] = [...pointers.current.values()];
			const r = e.currentTarget.getBoundingClientRect();
			zoomAt(
				(pinch.current.scale * Math.hypot(a.x - b.x, a.y - b.y)) /
					pinch.current.d,
				(a.x + b.x) / 2 - r.left,
				(a.y + b.y) / 2 - r.top,
			);
			return;
		}
		const p = pan.current;
		if (p)
			setView((v) => ({
				...v,
				x: p.x + e.clientX - p.px,
				y: p.y + e.clientY - p.py,
			}));
	}

	function onPointerUp(e: PointerEvent<HTMLDivElement>) {
		pointers.current.delete(e.pointerId);
		if (pointers.current.size < 2) pinch.current = null;
		pan.current = null;
	}

	const dot = DOT * view.scale;
	return (
		<div className="canvas-wrap">
			{/* biome-ignore lint/a11y/noStaticElementInteractions: dragging the background pans; the zoom buttons and each card's keys are the keyboard path */}
			<section
				ref={box}
				aria-label={label}
				className="canvas"
				style={{
					backgroundSize: `${dot}px ${dot}px`,
					backgroundPosition: `${view.x}px ${view.y}px`,
				}}
				onPointerDown={onPointerDown}
				onPointerMove={onPointerMove}
				onPointerUp={onPointerUp}
				onPointerCancel={onPointerUp}
			>
				<div
					className="canvas-world"
					style={{
						transform: `translate(${view.x}px, ${view.y}px) scale(${view.scale})`,
					}}
				>
					<ScaleContext.Provider value={view.scale}>
						{children}
					</ScaleContext.Provider>
				</div>
			</section>
			{overlay}
			<div className="canvas-zoom" role="group" aria-label="Zoom">
				<button
					type="button"
					aria-label="Zoom out"
					onClick={() => zoomBy(1 / 1.2)}
				>
					−
				</button>
				<button
					type="button"
					className="tnum"
					aria-label="Back to 100% and the start"
					title="Back to 100%"
					onClick={() => setView({ x: 0, y: 0, scale: 1 })}
				>
					{Math.round(view.scale * 100)}%
				</button>
				<button type="button" aria-label="Zoom in" onClick={() => zoomBy(1.2)}>
					+
				</button>
			</div>
		</div>
	);
}

/**
 * A card on the canvas. Drag to move it (saved on drop through onMove);
 * a click without a drag, or Enter, opens it. Arrow keys nudge it.
 */
export function CanvasCard({
	x,
	y,
	width,
	label,
	onMove,
	onOpen,
	className,
	children,
}: {
	x: number;
	y: number;
	width: number;
	label: string;
	onMove?: (x: number, y: number) => void;
	onOpen: () => void;
	className?: string;
	children: ReactNode;
}) {
	const scale = useContext(ScaleContext);
	/** Where it was dragged to, and the saved place it was dragged from. */
	const [pos, setPos] = useState<{
		x: number;
		y: number;
		fromX: number;
		fromY: number;
	} | null>(null);
	const drag = useRef<{ px: number; py: number; moved: boolean } | null>(null);
	// Until the new place is saved and comes back, show where it was dropped.
	const here = pos && pos.fromX === x && pos.fromY === y ? pos : { x, y };

	function onPointerDown(e: PointerEvent<HTMLButtonElement>) {
		if (e.button !== 0) return;
		e.stopPropagation();
		e.currentTarget.setPointerCapture(e.pointerId);
		drag.current = { px: e.clientX, py: e.clientY, moved: false };
	}

	function onPointerMove(e: PointerEvent<HTMLButtonElement>) {
		const d = drag.current;
		if (!d || !onMove) return;
		const dx = e.clientX - d.px;
		const dy = e.clientY - d.py;
		if (!d.moved && Math.hypot(dx, dy) < 5) return;
		d.moved = true;
		setPos({
			x: Math.round(x + dx / scale),
			y: Math.round(y + dy / scale),
			fromX: x,
			fromY: y,
		});
	}

	function onPointerUp() {
		const d = drag.current;
		drag.current = null;
		if (!d) return;
		if (d.moved && pos) onMove?.(pos.x, pos.y);
		else onOpen();
	}

	function onKeyDown(e: KeyboardEvent<HTMLButtonElement>) {
		const step = e.shiftKey ? 80 : 20;
		const move: Record<string, [number, number]> = {
			ArrowLeft: [-step, 0],
			ArrowRight: [step, 0],
			ArrowUp: [0, -step],
			ArrowDown: [0, step],
		};
		const m = move[e.key];
		if (!m || !onMove) return;
		e.preventDefault();
		const next = { x: here.x + m[0], y: here.y + m[1] };
		setPos({ ...next, fromX: x, fromY: y });
		onMove(next.x, next.y);
	}

	return (
		<button
			type="button"
			data-card
			aria-label={label}
			className={`canvas-card${className ? ` ${className}` : ""}`}
			style={{ left: here.x, top: here.y, width }}
			onPointerDown={onPointerDown}
			onPointerMove={onPointerMove}
			onPointerUp={onPointerUp}
			onPointerCancel={() => {
				drag.current = null;
				setPos(null);
			}}
			// Clicks come from pointer up (so a drag isn't a click); the
			// keyboard's Enter and Space still arrive here.
			onClick={(e) => {
				if (e.detail === 0) onOpen();
			}}
			onKeyDown={onKeyDown}
		>
			{children}
		</button>
	);
}
