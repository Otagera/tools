import assert from "node:assert/strict";
import { afterEach, test } from "node:test";
import { ApiError, api } from "../src/lib/drop.ts";

const realFetch = globalThis.fetch;
afterEach(() => {
	globalThis.fetch = realFetch;
});

/** Answers with the given statuses in turn and counts the calls. */
function stubFetch(statuses: number[]) {
	const calls: string[] = [];
	globalThis.fetch = (async (_url: string, init?: RequestInit) => {
		calls.push(init?.method ?? "GET");
		const status = statuses[Math.min(calls.length - 1, statuses.length - 1)];
		return new Response(
			status === 200 ? '{"ok":true}' : "<html>Bad Gateway</html>",
			{
				status,
			},
		);
	}) as typeof fetch;
	return calls;
}

const fast = { retryDelays: [1, 1, 1] };

test("a DELETE that meets a deploy's 502s is retried and succeeds", async () => {
	const calls = stubFetch([502, 503, 200]);
	const r = await api<{ ok: boolean }>("/api/links/x", {
		method: "DELETE",
		...fast,
	});
	assert.deepEqual(r, { ok: true });
	assert.equal(calls.length, 3);
});

test("retries are bounded, then the user gets a clear error", async () => {
	const calls = stubFetch([504]);
	await assert.rejects(api("/api/links", fast), (e: unknown) => {
		assert.ok(e instanceof ApiError);
		assert.equal(e.status, 504);
		assert.match(e.message, /isn't responding right now \(504\).*Try again/);
		return true;
	});
	assert.equal(calls.length, 4); // the first try plus three retries
});

test("a POST is not retried unless it opts in", async () => {
	const calls = stubFetch([502, 200]);
	await assert.rejects(
		api("/api/links", { method: "POST", json: {}, ...fast }),
		ApiError,
	);
	assert.equal(calls.length, 1);

	const again = stubFetch([502, 200]);
	await api("/api/links/x", {
		method: "PATCH",
		json: {},
		retry: true,
		...fast,
	});
	assert.equal(again.length, 2);
});

test("other errors are not retried and keep the server's message", async () => {
	const calls = stubFetch([500]);
	globalThis.fetch = (async () => {
		calls.push("GET");
		return Response.json({ error: "No such link" }, { status: 404 });
	}) as typeof fetch;
	await assert.rejects(api("/api/links/x", fast), /No such link/);
	assert.equal(calls.length, 1);
});
