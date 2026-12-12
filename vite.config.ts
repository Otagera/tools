import { fileURLToPath } from "node:url";
import tailwindcss from "@tailwindcss/vite";
import { tanstackStart } from "@tanstack/react-start/plugin/vite";
import viteReact from "@vitejs/plugin-react";
import { nitro } from "nitro/vite";
import { defineConfig } from "vite";
import { hiddenSourceMaps } from "./chatterbox.vite.ts";

const here = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
	resolve: { tsconfigPaths: true },
	plugins: [
		nitro({
			// Server source maps: with node --enable-source-maps (see Dockerfile),
			// server stack traces name src/server/*.ts, not hashed bundle chunks.
			sourcemap: true,
			// Loaded from node_modules at runtime, not bundled: its X.509
			// dependency needs reflect-metadata to load first, and bundling into
			// shared chunks breaks that order.
			traceDeps: ["@simplewebauthn/server", "reflect-metadata"],
			// Drop expiry, Drive archiving and the local quota.
			plugins: [
				here("./src/server/maintenancePlugin.ts"),
				here("./src/server/chatterboxPlugin.ts"),
			],
			handlers: [
				// Middleware runs ahead of every route, pages and API alike, so
				// auth cannot be bypassed.
				{
					middleware: true,
					route: "/**",
					handler: here("./src/server/authHandler.ts"),
				},
				{ route: "/api/**", handler: here("./src/server/api.ts") },
				{ route: "/mcp", handler: here("./src/server/mcp/handler.ts") },
				{ route: "/oauth/**", handler: here("./src/server/oauth/handler.ts") },
				{
					route: "/.well-known/**",
					handler: here("./src/server/oauth/handler.ts"),
				},
				{ route: "/share", handler: here("./src/server/shareHandler.ts") },
				{
					route: "/chatterbox.js",
					handler: here("./src/server/chatterboxScript.ts"),
				},
				{ route: "/auth/**", handler: here("./src/server/auth/handlers.ts") },
			],
		}),
		hiddenSourceMaps(),
		tailwindcss(),
		tanstackStart(),
		viteReact(),
	],
});
