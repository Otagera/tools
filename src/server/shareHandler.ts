/**
 * Android's share sheet POSTs multipart to /share (the manifest's
 * share_target). Normally the service worker catches it first and uploads
 * in chunks with progress (sw.js); this is the fallback for when it isn't
 * running yet: small shares still work, straight from memory.
 */

import { defineEventHandler } from "h3";
import { callerDevice } from "./auth/store.ts";
import { DropError, saveBlob } from "./drop/files.ts";
import { notifyNewItem } from "./drop/notify.ts";
import { addText } from "./drop/store.ts";
import { createLogger } from "./log.ts";

const log = createLogger("share");

const go = (to: string) =>
	new Response(null, { status: 303, headers: { Location: to } });

export default defineEventHandler(async (event) => {
	const req = event.req as Request;
	if (req.method !== "POST") return go("/drop");
	const device = callerDevice(req);
	try {
		const form = await req.formData();
		const text = ["title", "text", "url"]
			.map((k) => form.get(k))
			.filter((v): v is string => typeof v === "string" && v.trim() !== "")
			// Apps often repeat the url inside the text.
			.filter((v, i, all) => all.findIndex((o) => o.includes(v)) === i)
			.join("\n")
			.trim();
		const files = form
			.getAll("files")
			.filter((f): f is File => typeof f !== "string" && f.size > 0);
		for (const f of files)
			notifyNewItem(
				await saveBlob(f, device, files.length === 1 ? text || null : null),
			);
		if (text && files.length !== 1) notifyNewItem(addText(text, device));
		return go("/drop");
	} catch (error) {
		log.warn("SHARE_FAILED", undefined, error);
		const msg = error instanceof DropError ? error.message : "Share failed.";
		return go(`/drop?error=${encodeURIComponent(msg)}`);
	}
});
