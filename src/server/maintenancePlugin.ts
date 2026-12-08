/**
 * Nitro plugin: a boot log line, then drop maintenance (expiry, abandoned uploads) shortly
 * after start and then every 30 minutes, in-process like Kudi's notifier.
 */

import { definePlugin } from "nitro";
import { runMaintenance } from "./drop/files.ts";
import { createLogger } from "./log.ts";

const log = createLogger("maintenance");

export default definePlugin(() => {
	// One line per boot: shows each deploy in Chatterbox, and proves logging works.
	log.info("SERVER_STARTED", {
		version: (process.env.TOOLS_VERSION ?? "dev").slice(0, 7),
	});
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
