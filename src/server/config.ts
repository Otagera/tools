/**
 * Runtime configuration, read from the environment once.
 *
 * Server code imports only node: builtins and sibling modules, so the
 * maintenance CLI runs straight from TypeScript with Node's type stripping.
 *
 * Storage on lumina-1: everything lives on the Hetzner volume, which is
 * shared with the comics cache (it budgets 80% of the volume), so Tools has
 * a hard quota. Nothing here may grow on the root disk.
 */

import { join, resolve } from "node:path";

const env = (name: string): string | undefined => {
	const value = process.env[name]?.trim();
	return value ? value : undefined;
};

const num = (name: string, fallback: number): number => {
	const n = Number(env(name));
	return Number.isFinite(n) && n > 0 ? n : fallback;
};

const dataDir = resolve(env("TOOLS_DATA_DIR") ?? ".data");
const MB = 1024 * 1024;

export const config = {
	dataDir,
	dbPath: resolve(env("TOOLS_DB_PATH") ?? join(dataDir, "tools.db")),
	/** Finished files that live locally. */
	filesDir: join(dataDir, "files"),
	/** Chunked uploads in progress. */
	uploadsDir: join(dataDir, "uploads"),
	/** Links' preview pictures, one file per link. Small, never expire. */
	linkImagesDir: join(dataDir, "link-images"),
	/** A preview picture bigger than this isn't kept. */
	linkImageMaxBytes: num("TOOLS_LINK_IMAGE_MB", 2) * MB,
	timeZone: env("TZ") ?? "Africa/Lagos",

	music: {
		/**
		 * How Tools introduces itself to MusicBrainz and Deezer. Generic by
		 * default: MusicBrainz asks for a contact, which would point to the
		 * owner, so it's only added if TOOLS_MUSIC_CONTACT is set.
		 */
		userAgent: `ToolsPersonalApp/1.0${env("TOOLS_MUSIC_CONTACT") ? ` ( ${env("TOOLS_MUSIC_CONTACT")} )` : ""}`,
		/** "off" stops album lookups. Off under the test runner unless a test gives replies. */
		lookups: env("TOOLS_MUSIC_LOOKUP") !== "off",
	},

	drop: {
		/** Unpinned files are deleted after this. */
		fileDays: num("TOOLS_FILE_DAYS", 7),
		/** Files (pinned included) plus uploads in progress may not exceed this. */
		quotaBytes: num("TOOLS_QUOTA_MB", 3072) * MB,
		maxFileBytes: num("TOOLS_MAX_FILE_MB", 2048) * MB,
		/** Each upload request carries at most this much (under Traefik's 60s read timeout). */
		chunkBytes: num("TOOLS_CHUNK_MB", 8) * MB,
		/** Unfinished uploads are discarded after this. */
		uploadStaleMs: 24 * 3600_000,
	},
};
