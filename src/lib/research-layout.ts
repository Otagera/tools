/**
 * Where folders sit on the Research canvas. Shared by the server (placing a
 * new folder) and the page (showing folders that ended up on top of each
 * other), so both agree on how big a folder is and what counts as free.
 */

/** A folder card's footprint in canvas units: its width, and its height with sources. */
export const FOLDER_W = 340;
export const FOLDER_H = 240;
/** Space kept between two folders. */
export const FOLDER_GAP = 40;

export interface Spot {
	x: number;
	y: number;
}

const overlapArea = (a: Spot, b: Spot) =>
	Math.max(0, FOLDER_W - Math.abs(a.x - b.x)) *
	Math.max(0, FOLDER_H - Math.abs(a.y - b.y));

/** Would a folder at `s` touch any of `taken`, counting the gap between them? */
function crowded(s: Spot, taken: Spot[]): boolean {
	return taken.some(
		(t) =>
			Math.abs(t.x - s.x) < FOLDER_W + FOLDER_GAP &&
			Math.abs(t.y - s.y) < FOLDER_H + FOLDER_GAP,
	);
}

/**
 * The free spot nearest to `want`, stepping a whole folder at a time:
 * `want` itself if nothing is there, else to the right, below, left or above,
 * then further out.
 */
export function freeSpot(taken: Spot[], want: Spot): Spot {
	if (!crowded(want, taken)) return want;
	const sx = FOLDER_W + FOLDER_GAP;
	const sy = FOLDER_H + FOLDER_GAP;
	for (let ring = 1; ring <= 40; ring++) {
		const steps: [number, number][] = [];
		for (let i = -ring; i <= ring; i++)
			for (let j = -ring; j <= ring; j++)
				if (Math.max(Math.abs(i), Math.abs(j)) === ring) steps.push([i, j]);
		// Closest first; on a tie, right, then below, then left, then above.
		steps.sort(
			([ai, aj], [bi, bj]) =>
				Math.abs(ai) + Math.abs(aj) - (Math.abs(bi) + Math.abs(bj)) ||
				Number(aj < 0) - Number(bj < 0) ||
				Number(ai < 0) - Number(bi < 0) ||
				Math.abs(aj) - Math.abs(bj) ||
				bi - ai,
		);
		for (const [i, j] of steps) {
			const s = { x: want.x + i * sx, y: want.y + j * sy };
			if (!crowded(s, taken)) return s;
		}
	}
	// A canvas this full is unlikely; past everything on the right is free.
	return { x: Math.max(...taken.map((t) => t.x)) + sx, y: want.y };
}

/**
 * Where to show each folder. A folder that's mostly hidden under one made
 * before it is shown at the nearest free spot instead, so none can vanish
 * under another. Nothing is saved: dragging it there keeps it.
 */
export function spread<T extends Spot & { id: string; createdAt: string }>(
	folders: T[],
): Map<string, Spot> {
	const shown = new Map<string, Spot>();
	const placed: Spot[] = [];
	const oldestFirst = [...folders].sort(
		(a, b) =>
			a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id),
	);
	for (const f of oldestFirst) {
		const hidden = placed.some(
			(p) => overlapArea(p, f) > (FOLDER_W * FOLDER_H) / 2,
		);
		const at = hidden
			? freeSpot(placed, { x: f.x, y: f.y })
			: { x: f.x, y: f.y };
		shown.set(f.id, at);
		placed.push(at);
	}
	return shown;
}
