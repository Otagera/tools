/**
 * Maintenance CLI. Runs from TypeScript source with no node_modules:
 *
 *   docker exec <container> node src/server/cli.ts <command>
 *   npm run cli -- <command>              (locally)
 *
 *   status            items and storage
 *   maintenance       delete expired files and abandoned uploads
 *   backup <file>     consistent copy of the database (VACUUM INTO)
 *   passkeys list     registered passkeys
 *   passkeys reset    forget all passkeys and sessions; the setup code works again
 *   token <name>      make a CLI token (prints it once)
 *
 * (The Mac-side `tools` command is bin/tools.mjs, not this.)
 */

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { createApiToken, listPasskeys, resetAuth } from "./auth/store.ts";
import { config } from "./config.ts";
import { closeDb, getDb } from "./db/index.ts";
import { runMaintenance, usedBytes } from "./drop/files.ts";
import { formatSize } from "./drop/notify.ts";
import { flushLogs } from "./log.ts";

const [cmd, sub] = process.argv.slice(2);

function count(sql: string): number {
	return (getDb().prepare(sql).get() as { n: number }).n;
}

async function main(): Promise<number> {
	switch (cmd) {
		case "status": {
			console.log(`database  ${config.dbPath}`);
			console.log(
				`items     ${count("SELECT COUNT(*) AS n FROM drop_item")} (${count("SELECT COUNT(*) AS n FROM drop_item WHERE kind = 'file' AND expired_at IS NULL")} live files)`,
			);
			console.log(
				`storage   ${formatSize(usedBytes())} of ${formatSize(config.drop.quotaBytes)}`,
			);
			console.log(`passkeys  ${listPasskeys().length}`);
			return 0;
		}
		case "maintenance": {
			const r = runMaintenance();
			console.log(`expired ${r.expired}, abandoned uploads ${r.abandoned}`);
			return 0;
		}
		case "backup": {
			const target = sub ? resolve(sub) : "";
			if (!target) {
				console.error("usage: backup <file>");
				return 1;
			}
			if (existsSync(target)) {
				console.error(`${target} exists; pick a new name.`);
				return 1;
			}
			getDb().prepare("VACUUM INTO ?").run(target);
			console.log(`backed up to ${target}`);
			return 0;
		}
		case "passkeys": {
			if (sub === "list") {
				for (const p of listPasskeys())
					console.log(
						`${p.name}\tadded ${p.createdAt}\tlast used ${p.lastUsedAt ?? "never"}`,
					);
				return 0;
			}
			if (sub === "reset") {
				const r = resetAuth();
				console.log(
					`removed ${r.passkeys} passkeys and ${r.sessions} sessions; sign in with the setup code again.`,
				);
				return 0;
			}
			break;
		}
		case "token": {
			const t = createApiToken(sub || "CLI", "Mac");
			console.log(t.token);
			return 0;
		}
	}
	console.error(
		"commands: status | maintenance | backup <file> | passkeys list|reset | token <name>",
	);
	return 1;
}

const code = await main();
closeDb();
await flushLogs();
process.exit(code);
