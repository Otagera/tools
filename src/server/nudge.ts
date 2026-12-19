/**
 * The one push Tools sends unasked: if it's switched on in Settings and
 * Tools hasn't been opened for two weeks, a single reminder that it exists.
 * Never more than one a fortnight, and memories are never pushed.
 */

import { getSetting, setSetting } from "./db/index.ts";
import { listMemories } from "./links/memories.ts";
import { createLogger } from "./log.ts";
import { listSubscriptions, sendToAll } from "./push.ts";

const log = createLogger("nudge");
const AWAY_MS = 14 * 86_400_000;

export function nudgeOn(): boolean {
	return getSetting<boolean>("nudge") === true;
}

export function setNudge(on: boolean): void {
	setSetting("nudge", on);
}

let lastNoted = 0;

/** Called on browser requests: remembers Tools was opened (at most every 10 min). */
export function noteVisit(now = Date.now()): void {
	if (now - lastNoted < 10 * 60_000) return;
	lastNoted = now;
	setSetting("last_visit", new Date(now).toISOString());
}

/** From the maintenance tick. Returns whether a nudge went out. */
export async function maybeNudge(now = new Date()): Promise<boolean> {
	if (!nudgeOn() || !listSubscriptions().length) return false;
	const t = now.getTime();
	const visit = Date.parse(getSetting<string>("last_visit") ?? "");
	const nudged = Date.parse(getSetting<string>("last_nudge") ?? "");
	// Never visited is not "away": nothing to remind about yet.
	if (Number.isNaN(visit) || t - visit < AWAY_MS) return false;
	if (!Number.isNaN(nudged) && t - nudged < AWAY_MS) return false;
	setSetting("last_nudge", now.toISOString());
	const waiting = listMemories(now.toISOString().slice(0, 10), now).length;
	const r = await sendToAll({
		title: "Tools",
		body: waiting
			? `It's been a while. ${waiting === 1 ? "A memory is" : `${waiting} memories are`} waiting.`
			: "It's been a while. Your links and kept things are where you left them.",
		url: "/",
		tag: "nudge",
	});
	log.info("NUDGE_SENT", r);
	return true;
}
