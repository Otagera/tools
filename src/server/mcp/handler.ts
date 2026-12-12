/**
 * POST /mcp: the MCP endpoint (Streamable HTTP, stateless, JSON responses).
 *
 * The sign-in gate has already run: like /api/, a CLI bearer token gets a
 * request here. Make one called "Claude" in Settings and add it with
 *
 *   claude mcp add --transport http tools https://tools.otagera.xyz/mcp \
 *     --header "Authorization: Bearer tl_..."
 *
 * Stateless: each request gets a fresh server and transport, so nothing is
 * kept between calls and any instance can answer.
 */

import { WebStandardStreamableHTTPServerTransport } from "@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js";
import { defineEventHandler } from "h3";
import { callerDevice } from "../auth/store.ts";
import { createLogger } from "../log.ts";
import { createMcpServer } from "./tools.ts";

const log = createLogger("mcp");

export async function handleMcp(req: Request): Promise<Response> {
	const origin =
		process.env.TOOLS_PUBLIC_URL?.replace(/\/$/, "") ?? new URL(req.url).origin;
	const server = createMcpServer({ device: callerDevice(req), origin });
	const transport = new WebStandardStreamableHTTPServerTransport({
		sessionIdGenerator: undefined,
		enableJsonResponse: true,
	});
	try {
		await server.connect(transport);
		return await transport.handleRequest(req);
	} catch (error) {
		log.error("MCP_FAILED", {}, error);
		return new Response(
			JSON.stringify({
				jsonrpc: "2.0",
				error: { code: -32603, message: "Something went wrong." },
				id: null,
			}),
			{ status: 500, headers: { "Content-Type": "application/json" } },
		);
	} finally {
		// With JSON responses the body is complete once handleRequest returns.
		void server.close();
	}
}

export default defineEventHandler((event) => handleMcp(event.req as Request));
