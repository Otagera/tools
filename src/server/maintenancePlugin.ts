/**
 * Nitro plugin: drop maintenance (expiry, abandoned uploads) shortly
 * after start and then every 30 minutes, in-process like Kudi's notifier.
 */

import { definePlugin } from "nitro";
import { runMaintenance } from "./drop/files.ts";
import { createLogger } from "./log.ts";

const log = createLogger("maintenance");

export default definePlugin(() => {
	const tick = () => {
		try {
			runMaintenance();
		} catch (e) {
			log.error("MAINTENANCE_FAILED", undefined, e);
		}
	};
	setTimeout(tick, 30_000).unref?.();
	setInterval(tick, 30 * 60_000).unref?.();
});
