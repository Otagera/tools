/**
 * Buzz the other devices when something is dropped. Best-effort: a push
 * failure never fails the drop.
 */

import { createLogger } from "../log.ts";
import { sendToAll } from "../push.ts";
import type { DropItem } from "./store.ts";

const log = createLogger("drop");

export function formatSize(bytes: number): string {
	if (bytes < 1024) return `${bytes} B`;
	if (bytes < 1048576) return `${(bytes / 1024).toFixed(0)} KB`;
	if (bytes < 1073741824) return `${(bytes / 1048576).toFixed(1)} MB`;
	return `${(bytes / 1073741824).toFixed(2)} GB`;
}

export function noticeFor(item: DropItem) {
	const body =
		item.kind === "file"
			? `${item.name} · ${formatSize(item.size ?? 0)}`
			: (item.text ?? "").replace(/\s+/g, " ").trim().slice(0, 140);
	return {
		title: `From ${item.device}`,
		body,
		url: `/drop#${item.id}`,
		tag: `drop-${item.id}`,
	};
}

export function notifyNewItem(item: DropItem): void {
	sendToAll(noticeFor(item), item.device).catch((e) =>
		log.warn("DROP_PUSH_FAILED", undefined, e),
	);
}
