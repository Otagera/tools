/**
 * Nitro plugin: a boot log line, then drop maintenance (expiry, abandoned uploads) shortly
 * after start and then every 30 minutes, in-process like Kudi's notifier.
 */

import { definePlugin } from "nitro";
import { runMaintenance } from "./drop/files.ts";
import { resumeLookups, retryFailedLookups } from "./links/music.ts";
import { resumePendingFetches } from "./links/store.ts";
import { createLogger } from "./log.ts";
import { maybeNudge } from "./nudge.ts";
import { pruneOAuth } from "./oauth/store.ts";

const log = createLogger("maintenance");

export default definePlugin(() => {
	// One line per boot: shows each deploy in Chatterbox, and proves logging works.
	log.info("SERVER_STARTED", {
		version: (process.env.TOOLS_VERSION ?? "dev").slice(0, 7),
	});
	const tick = () => {
		try {
			runMaintenance();
			pruneOAuth();
			retryFailedLookups();
			maybeNudge().catch((e) => log.error("NUDGE_FAILED", undefined, e));
		} catch (e) {
			log.error("MAINTENANCE_FAILED", undefined, e);
		}
	};
	// Links saved just before a restart still need their page fetched.
	setTimeout(() => resumePendingFetches(), 5_000).unref?.();
	// Albums not looked up yet (all of them, the first time), one at a time.
	setTimeout(() => {
		const n = resumeLookups();
		if (n) log.info("ALBUM_LOOKUPS_RESUMED", { count: n });
	}, 20_000).unref?.();
	setTimeout(tick, 30_000).unref?.();
	setInterval(tick, 30 * 60_000).unref?.();
});
