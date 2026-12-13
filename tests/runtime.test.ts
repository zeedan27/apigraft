import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	ApigraftError,
	CallEnvelopeSchema,
} from "../src/contracts/envelopes.js";
import type { GraftSpec } from "../src/contracts/graft-spec.js";
import type {
	BrowserLoader,
	BrowserNetworkResponseLike,
} from "../src/learn/index.js";
import { searchOperationsBm25 } from "../src/runtime/bm25.js";
import {
	CursorStore,
	createRuntimeContext,
	executeCall,
	healOperation,
	OriginRateLimiter,
} from "../src/runtime/index.js";
import { SealedVault } from "../src/security/vault.js";

const tempDirs: string[] = [];
const servers: Server[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

async function startTestServer(
	handler: (
		req: import("node:http").IncomingMessage,
		res: import("node:http").ServerResponse,
	) => void,
): Promise<{ url: string; server: Server }> {
	const server = createServer(handler);
	servers.push(server);
	await new Promise<void>((resolve) =>
		server.listen(0, "127.0.0.1", () => resolve()),
	);
	const address = server.address();
	const port = typeof address === "object" && address ? address.port : 0;
	return { url: `http://127.0.0.1:${port}`, server };
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	while (servers.length > 0) {
		const server = servers.pop();
		if (server) {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	}
});

function buildSpec(
	baseUrl: string,
	overrides: Partial<GraftSpec> = {},
): GraftSpec {
	const now = new Date().toISOString();
	return {
		schemaVersion: "1.0.0",
		specId: "runtime-test",
		name: "Runtime Test",
		title: "Runtime Test API",
		description: "Test specification for runtime execution.",
		version: "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "brief",
			locator: "brief.yaml",
			contentHash: "sha256:0123456789abcdef0123456789abcdef",
		},
		baseUrl,
		auth: { kind: "none", authRef: null },
		operations: [
			{
				opId: "listItems",
				resource: "item",
				action: "list",
				summary: "List items",
				description: "List items from the local test server.",
				method: "GET",
				pathTemplate: "/v1/items",
				params: [],
				extraction: { rootPointer: "/data", compactFields: ["id", "name"] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
			{
				opId: "createItem",
				resource: "item",
				action: "create",
				summary: "Create item",
				description: "Create a new item on the local test server.",
				method: "POST",
				pathTemplate: "/v1/items",
				params: [],
				extraction: { rootPointer: "", compactFields: [] },
				annotations: {
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: true,
				},
				examples: [],
			},
		],
		toolGroups: [],
		...overrides,
	};
}

describe("Slice 5: Tiered Self-Healing Runtime", () => {
	it("executes Tier 1 reads, projects --fields, caps >maxBytes via CursorStore, and expires stale cursors", async () => {
		const bigPayload = Array.from({ length: 40 }, (_, i) => ({
			id: String(i + 1),
			name: `Item ${i + 1}`,
			extra: "x".repeat(40),
		}));
		const { url } = await startTestServer((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ data: bigPayload }));
		});

		const stateRoot = makeTempDir("apigraft-rt-proj-");
		const ctx = createRuntimeContext({ stateRoot, allowLocal: true });
		ctx.store.save(buildSpec(url));

		const env = await executeCall(
			{
				specId: "runtime-test",
				opId: "listItems",
				args: {},
				fields: ["id", "name"],
				maxBytes: 300,
			},
			ctx,
		);

		expect(() => CallEnvelopeSchema.parse(env)).not.toThrow();
		expect(env.ok).toBe(true);
		expect(env.tier).toBe(1);
		expect(env.truncated).toBe(true);
		expect(env.cursorId).toBeTruthy();

		const full = ctx.cursors.readCursor(env.cursorId ?? "");
		expect(Array.isArray(full)).toBe(true);
		expect((full as Array<Record<string, unknown>>)[0]).toEqual({
			id: "1",
			name: "Item 1",
		});

		let now = 1_000_000;
		const expiringStore = new CursorStore(stateRoot, {
			ttlMs: 1_000,
			nowFn: () => now,
		});
		const saved = expiringStore.capAndStore({ hello: "world" }, 5);
		expect(saved.truncated).toBe(true);
		now += 2_000;
		expect(() => expiringStore.readCursor(saved.cursorId ?? "")).toThrowError(
			ApigraftError,
		);
	});

	it("computes --changes snapshot diffs across consecutive calls", async () => {
		let callNum = 0;
		const { url } = await startTestServer((_req, res) => {
			callNum++;
			res.writeHead(200, { "content-type": "application/json" });
			if (callNum === 1) {
				res.end(
					JSON.stringify({
						data: { count: 1, removedKey: "bye", status: "pending" },
					}),
				);
			} else {
				res.end(
					JSON.stringify({
						data: { count: 2, addedKey: "hi", status: "pending" },
					}),
				);
			}
		});

		const stateRoot = makeTempDir("apigraft-rt-changes-");
		const ctx = createRuntimeContext({ stateRoot, allowLocal: true });
		ctx.store.save(buildSpec(url));

		const first = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {}, changes: true },
			ctx,
		);
		expect(first.changes).toEqual({ added: [], removed: [], modified: [] });

		const second = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {}, changes: true },
			ctx,
		);
		expect(second.changes).toEqual({
			added: [{ key: "addedKey", value: "hi" }],
			removed: [{ key: "removedKey", value: "bye" }],
			modified: [{ key: "count", before: 1, after: 2 }],
		});
	});

	it("enforces WRITE_NOT_ALLOWED and never auto-retries timed-out mutations", async () => {
		let hits = 0;
		const { url } = await startTestServer((req, res) => {
			hits++;
			if (req.url === "/v1/slow") {
				// Leave socket open until timeout
				return;
			}
			res.writeHead(201, { "content-type": "application/json" });
			res.end(JSON.stringify({ created: true }));
		});

		const stateRoot = makeTempDir("apigraft-rt-write-");
		const ctx = createRuntimeContext({
			stateRoot,
			allowLocal: true,
			timeoutMs: 80,
		});
		const spec = buildSpec(url);
		spec.operations.push({
			opId: "slowWrite",
			resource: "item",
			action: "create",
			summary: "Slow write",
			description: "Slow mutating endpoint that times out.",
			method: "POST",
			pathTemplate: "/v1/slow",
			params: [],
			extraction: { rootPointer: "", compactFields: [] },
			annotations: {
				readOnlyHint: false,
				destructiveHint: false,
				idempotentHint: false,
				openWorldHint: true,
			},
			examples: [],
		});
		ctx.store.save(spec);

		const blocked = await executeCall(
			{ specId: "runtime-test", opId: "createItem", args: {} },
			ctx,
		);
		expect(blocked.ok).toBe(false);
		expect(blocked.code).toBe("WRITE_NOT_ALLOWED");
		expect(hits).toBe(0);

		const allowed = await executeCall(
			{
				specId: "runtime-test",
				opId: "createItem",
				args: {},
				allowWrites: true,
			},
			ctx,
		);
		expect(allowed.ok).toBe(true);
		expect(allowed.data).toEqual({ created: true });
		expect(hits).toBe(1);

		const timedOut = await executeCall(
			{
				specId: "runtime-test",
				opId: "slowWrite",
				args: {},
				allowWrites: true,
			},
			ctx,
		);
		expect(timedOut.ok).toBe(false);
		expect(timedOut.code).toBe("UPSTREAM_TIMEOUT");
		expect(timedOut.error?.retryable).toBe(false);
		expect(timedOut.heal).toBeNull();
		expect(hits).toBe(2);
	});

	it("injects SealedVault credentials and writes pre-redacted JSONL runtime logs", async () => {
		let receivedAuth = "";
		const { url } = await startTestServer((req, res) => {
			receivedAuth = String(req.headers.authorization ?? "");
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ data: { ok: true } }));
		});

		const stateRoot = makeTempDir("apigraft-rt-vault-");
		const vault = new SealedVault(stateRoot, "test-passphrase");
		vault.set("svc_bearer", { token: "super_secret_vault_token_999" });

		const ctx = createRuntimeContext({
			stateRoot,
			vault,
			allowLocal: true,
		});
		ctx.store.save(
			buildSpec(url, {
				auth: {
					kind: "bearer",
					authRef: "svc_bearer",
					headerName: "Authorization",
				},
			}),
		);

		const res = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {} },
			ctx,
		);
		expect(res.ok).toBe(true);
		expect(receivedAuth).toBe("Bearer super_secret_vault_token_999");
		expect(existsSync(ctx.logger.logPath)).toBe(true);
		const logText = readFileSync(ctx.logger.logPath, "utf8");
		expect(logText).not.toContain("super_secret_vault_token_999");
	});

	it("enforces OriginRateLimiter bursts and maxAgeMs TTL cache", async () => {
		let hits = 0;
		const { url } = await startTestServer((_req, res) => {
			hits++;
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ data: { hit: hits } }));
		});

		const stateRoot = makeTempDir("apigraft-rt-cache-");
		const ctx = createRuntimeContext({ stateRoot, allowLocal: true });
		ctx.store.save(buildSpec(url));

		const first = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {}, maxAgeMs: 5_000 },
			ctx,
		);
		const second = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {}, maxAgeMs: 5_000 },
			ctx,
		);
		expect(first.data).toEqual({ hit: 1 });
		expect(second.data).toEqual({ hit: 1 });
		expect(hits).toBe(1);

		const limiter = new OriginRateLimiter({ capacity: 1, refillPerSec: 0 });
		limiter.consume("https://example.com");
		expect(() => limiter.consume("https://example.com")).toThrowError(
			ApigraftError,
		);
	});

	it("heals drifted read operations via Tier 2 rescan and Tier 3 browser capture with atomic revision promotion", async () => {
		const { url } = await startTestServer((req, res) => {
			if (req.url === "/v1/old-items") {
				res.writeHead(404, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "not found" }));
				return;
			}
			if (req.url === "/") {
				res.writeHead(200, { "content-type": "text/html" });
				res.end('<html><script>fetch("/v2/items")</script></html>');
				return;
			}
			if (req.url === "/v2/items") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ data: [{ id: "h1", name: "Healed" }] }));
				return;
			}
			res.writeHead(404);
			res.end();
		});

		const stateRoot = makeTempDir("apigraft-rt-heal2-");
		const ctx = createRuntimeContext({ stateRoot, allowLocal: true });
		const spec = buildSpec(url);
		if (spec.operations[0]) {
			spec.operations[0].pathTemplate = "/v1/old-items";
		}
		ctx.store.save(spec);

		const healed2 = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {}, maxTier: 2 },
			ctx,
		);
		expect(healed2.ok).toBe(true);
		expect(healed2.tier).toBe(2);
		expect(healed2.specRevision).toBe(2);
		expect(healed2.heal).toEqual({
			attempted: true,
			succeeded: true,
			previousRevision: 1,
			newRevision: 2,
			strategy: "tier2-rescan",
		});
		expect(ctx.store.load("runtime-test").operations[0]?.pathTemplate).toBe(
			"/v2/items",
		);

		// Tier 3 browser fallback when Tier 2 finds no candidate
		const { url: url3 } = await startTestServer((req, res) => {
			if (req.url === "/v1/old-items") {
				res.writeHead(404);
				res.end();
				return;
			}
			if (req.url === "/") {
				res.writeHead(200, { "content-type": "text/html" });
				res.end("<html><body>Empty shell</body></html>");
				return;
			}
			if (req.url === "/v3/items") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({ data: [{ id: "b1", name: "BrowserHealed" }] }),
				);
				return;
			}
			res.writeHead(404);
			res.end();
		});

		const fakeLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async () => ({
					newContext: async () => ({
						newPage: async () => {
							const handlers: Record<
								string,
								Array<(res: BrowserNetworkResponseLike) => void>
							> = {};
							return {
								on: (
									event: "response",
									cb: (res: BrowserNetworkResponseLike) => void,
								) => {
									handlers[event] = handlers[event] ?? [];
									handlers[event].push(cb);
								},
								goto: async (targetUrl: string) => {
									for (const cb of handlers.response ?? []) {
										cb({
											status: () => 200,
											url: () => `${url3}/v3/items`,
											headers: () => ({ "content-type": "application/json" }),
											request: () => ({
												method: () => "GET",
												headers: () => ({}),
												postData: () => null,
											}),
											text: async () =>
												JSON.stringify({
													data: [{ id: "b1", name: "BrowserHealed" }],
												}),
										});
									}
									return {
										status: () => 200,
										url: () => targetUrl,
										headers: () => ({ "content-type": "text/html" }),
										text: async () => "<html></html>",
									};
								},
								close: async () => {},
							};
						},
						close: async () => {},
					}),
					close: async () => {},
				}),
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});

		const stateRoot3 = makeTempDir("apigraft-rt-heal3-");
		const ctx3 = createRuntimeContext({
			stateRoot: stateRoot3,
			allowLocal: true,
			browserLoader: fakeLoader,
		});
		const spec3 = buildSpec(url3);
		if (spec3.operations[0]) {
			spec3.operations[0].pathTemplate = "/v1/old-items";
		}
		ctx3.store.save(spec3);

		const healed3 = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {}, maxTier: 3 },
			ctx3,
		);
		expect(healed3.ok).toBe(true);
		expect(healed3.tier).toBe(3);
		expect(healed3.specRevision).toBe(2);
		expect(healed3.heal?.strategy).toBe("tier3-browser");
	});

	it("handles 204 No Content, cookie params, retryable read timeouts, failed heal metadata, and prototype safety", async () => {
		let receivedCookie = "";
		const { url } = await startTestServer((req, res) => {
			if (req.url === "/v1/items") {
				receivedCookie = String(req.headers.cookie ?? "");
				res.writeHead(204);
				res.end();
				return;
			}
			if (req.url === "/v1/slow-read") {
				return;
			}
			res.writeHead(404);
			res.end();
		});

		const stateRoot = makeTempDir("apigraft-rt-edge-");
		const ctx = createRuntimeContext({
			stateRoot,
			allowLocal: true,
			timeoutMs: 80,
		});
		const spec = buildSpec(url);
		if (spec.operations[0]) {
			spec.operations[0].params = [
				{
					name: "session_id",
					location: "cookie",
					required: true,
					description: "Session cookie param",
					schema: { type: "string" },
				},
			];
		}
		spec.operations.push(
			{
				opId: "slowRead",
				resource: "item",
				action: "get",
				summary: "Slow read",
				description: "Read-only endpoint that times out.",
				method: "GET",
				pathTemplate: "/v1/slow-read",
				params: [],
				extraction: { rootPointer: "", compactFields: [] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
			{
				opId: "missingRead",
				resource: "missing",
				action: "get",
				summary: "Missing read",
				description: "Missing endpoint where heal fails.",
				method: "GET",
				pathTemplate: "/v1/missing",
				params: [],
				extraction: { rootPointer: "", compactFields: [] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
		);
		ctx.store.save(spec);

		const noContentRes = await executeCall(
			{
				specId: "runtime-test",
				opId: "listItems",
				args: { session_id: "abc123" },
				fields: ["__proto__.polluted", "id"],
			},
			ctx,
		);
		expect(noContentRes.ok).toBe(true);
		expect(noContentRes.data).toBeNull();
		expect(receivedCookie).toBe("session_id=abc123");
		expect(({} as { polluted?: unknown }).polluted).toBeUndefined();

		const readTimeout = await executeCall(
			{ specId: "runtime-test", opId: "slowRead", args: {} },
			ctx,
		);
		expect(readTimeout.code).toBe("UPSTREAM_TIMEOUT");
		expect(readTimeout.error?.retryable).toBe(true);

		const failedHeal = await executeCall(
			{ specId: "runtime-test", opId: "missingRead", args: {}, maxTier: 2 },
			ctx,
		);
		expect(failedHeal.code).toBe("HEAL_FAILED");
		expect(failedHeal.heal).toEqual({
			attempted: true,
			succeeded: false,
			previousRevision: 1,
			newRevision: 1,
			strategy: null,
		});
	});

	it("propagates PLAYWRIGHT_BROWSER_MISSING through Tier 3 executeCall and forwards browserChannel in healOperation", async () => {
		const { url } = await startTestServer((req, res) => {
			if (req.url === "/v1/old-items") {
				res.writeHead(404);
				res.end();
				return;
			}
			if (req.url === "/") {
				res.writeHead(200, { "content-type": "text/html" });
				res.end("<html><body>Empty shell</body></html>");
				return;
			}
			res.writeHead(404);
			res.end();
		});

		const allMissingLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async (opts = {}) => {
					if (!opts.channel) {
						throw new Error("Executable doesn't exist at /tmp/chromium");
					}
					throw new Error(
						`Chromium distribution '${opts.channel}' is not found`,
					);
				},
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});

		const stateRoot = makeTempDir("apigraft-rt-missing-pw-");
		const ctx = createRuntimeContext({
			stateRoot,
			allowLocal: true,
			browserLoader: allMissingLoader,
		});
		const spec = buildSpec(url);
		if (spec.operations[0]) {
			spec.operations[0].pathTemplate = "/v1/old-items";
		}
		ctx.store.save(spec);

		const env = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {}, maxTier: 3 },
			ctx,
		);
		expect(env.ok).toBe(false);
		expect(env.code).toBe("PLAYWRIGHT_BROWSER_MISSING");
		expect(env.error?.retryable).toBe(false);
		expect(env.heal).toEqual({
			attempted: true,
			succeeded: false,
			previousRevision: 1,
			newRevision: 1,
			strategy: null,
		});

		const savedOp = spec.operations[0];
		if (!savedOp) throw new Error("expected operation");

		await expect(
			healOperation(spec, savedOp, {
				store: ctx.store,
				maxTier: 3,
				allowLocal: true,
				browserLoader: allMissingLoader,
			}),
		).rejects.toMatchObject({
			code: "PLAYWRIGHT_BROWSER_MISSING",
			exitCode: 1,
		});

		const channelCalls: Array<{ headless?: boolean; channel?: string }> = [];
		const channelLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async (opts = {}) => {
					channelCalls.push(opts);
					throw new Error(
						`Chromium distribution '${opts.channel ?? "default"}' is not found`,
					);
				},
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});

		await expect(
			healOperation(spec, savedOp, {
				store: ctx.store,
				maxTier: 3,
				allowLocal: true,
				browserLoader: channelLoader,
				browserChannel: "msedge",
			}),
		).rejects.toMatchObject({
			code: "PLAYWRIGHT_BROWSER_MISSING",
			exitCode: 1,
		});
		expect(channelCalls).toEqual([{ headless: true, channel: "msedge" }]);
	});

	it("executes htmlSource operations at Tier 1 plain HTTP and heals shifted selectorIndex/kind at Tier 2 without Playwright", async () => {
		let receivedAccept = "";
		let pageVersion: "v1" | "v2-shifted" | "v3-table" | "v4-error" = "v1";
		const { url } = await startTestServer((req, res) => {
			if (req.url === "/pricing") {
				receivedAccept = String(req.headers.accept ?? "");
				if (pageVersion === "v4-error") {
					res.writeHead(404, { "content-type": "text/html; charset=utf-8" });
					res.end(
						"<!doctype html><html><body><table><tr><th>Error</th></tr><tr><td>Not Found</td></tr></table></body></html>",
					);
					return;
				}
				res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
				if (pageVersion === "v1") {
					res.end(
						'<!doctype html><html><head><script type="application/ld+json">{"items":[{"id":1,"name":"Starter"}]}</script></head></html>',
					);
					return;
				}
				if (pageVersion === "v2-shifted") {
					res.end(
						'<!doctype html><html><head><script type="application/ld+json">{"meta":"banner"}</script><script type="application/ld+json">{"items":[{"id":2,"name":"Shifted"}]}</script></head></html>',
					);
					return;
				}
				res.end(
					"<!doctype html><html><body><table><tr><th>Plan</th><th>Price</th></tr><tr><td>Pro</td><td>$29</td></tr></table></body></html>",
				);
				return;
			}
			res.writeHead(404);
			res.end();
		});

		const stateRoot = makeTempDir("apigraft-rt-html-");
		let browserCalled = false;
		const spyLoader: BrowserLoader = async () => {
			browserCalled = true;
			throw new Error("Should not launch Playwright for Tier 2 HTML heal");
		};
		const ctx = createRuntimeContext({
			stateRoot,
			allowLocal: true,
			browserLoader: spyLoader,
		});

		const spec = buildSpec(url);
		spec.source.kind = "html-extract";
		if (spec.operations[0]) {
			spec.operations[0].pathTemplate = "/pricing";
			spec.operations[0].extraction = {
				rootPointer: "/items",
				compactFields: ["id", "name"],
				htmlSource: { kind: "json-ld", selectorIndex: 0 },
			};
		}
		ctx.store.save(spec);

		// Tier 1 plain-HTTP HTML extraction
		const t1 = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {} },
			ctx,
		);
		expect(t1.ok).toBe(true);
		expect(t1.tier).toBe(1);
		expect(receivedAccept).toBe("text/html,application/xhtml+xml");
		expect(t1.data).toEqual([{ id: 1, name: "Starter" }]);

		// Tier 2 browserless heal when json-ld block shifts to selectorIndex 1
		pageVersion = "v2-shifted";
		const specAfterT1 = ctx.store.load("runtime-test");
		const opAfterT1 = specAfterT1.operations[0];
		if (!opAfterT1) throw new Error("expected op");
		const healedShift = await healOperation(specAfterT1, opAfterT1, {
			store: ctx.store,
			maxTier: 2,
			allowLocal: true,
			browserLoader: spyLoader,
		});
		expect(browserCalled).toBe(false);
		expect(healedShift.strategy).toBe("tier2-rescan");
		expect(healedShift.newRevision).toBe(2);
		expect(healedShift.operation.extraction.htmlSource).toEqual({
			kind: "json-ld",
			selectorIndex: 1,
		});

		// Tier 2 browserless heal when page switches from json-ld to html-table
		pageVersion = "v3-table";
		const healedTable = await executeCall(
			{ specId: "runtime-test", opId: "listItems", args: {}, maxTier: 2 },
			ctx,
		);
		expect(browserCalled).toBe(false);
		expect(healedTable.ok).toBe(true);
		expect(healedTable.tier).toBe(2);
		expect(healedTable.specRevision).toBe(3);
		expect(healedTable.data).toEqual([{ Plan: "Pro", Price: "$29" }]);
		expect(
			ctx.store.load("runtime-test").operations[0]?.extraction.htmlSource,
		).toEqual({
			kind: "html-table",
			selectorIndex: 0,
		});

		// Tier 2 HTML heal rejects non-2xx error pages containing layout tables
		pageVersion = "v4-error";
		const revBeforeErr = ctx.store.load("runtime-test");
		const opBeforeErr = revBeforeErr.operations[0];
		if (!opBeforeErr) throw new Error("expected op");
		await expect(
			healOperation(revBeforeErr, opBeforeErr, {
				store: ctx.store,
				maxTier: 2,
				allowLocal: true,
				browserLoader: spyLoader,
			}),
		).rejects.toMatchObject({ code: "HEAL_FAILED" });
		expect(ctx.store.load("runtime-test").revision).toBe(3);
	});

	it("ranks operations deterministically via BM25 with score > 0 floor, tie-breaking, and honest emptyReason", () => {
		const specA = buildSpec("https://a.example.com");
		specA.specId = "alpha-api";
		specA.operations = [
			{
				opId: "createInvoice",
				resource: "invoice",
				action: "create",
				summary: "Create invoice",
				description: "Generate a new billing invoice for a customer account.",
				method: "POST",
				pathTemplate: "/invoices",
				params: [],
				extraction: { rootPointer: "", compactFields: ["id"] },
				annotations: {
					readOnlyHint: false,
					destructiveHint: false,
					idempotentHint: false,
					openWorldHint: true,
				},
				examples: [],
			},
			{
				opId: "listUsers",
				resource: "user",
				action: "list",
				summary: "List users",
				description: "List workspace users.",
				method: "GET",
				pathTemplate: "/users",
				params: [],
				extraction: { rootPointer: "", compactFields: ["id"] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
		];
		const specB = buildSpec("https://b.example.com");
		specB.specId = "beta-api";
		specB.operations = [
			{
				opId: "listUsers",
				resource: "user",
				action: "list",
				summary: "List users",
				description: "List workspace users.",
				method: "GET",
				pathTemplate: "/users",
				params: [],
				extraction: { rootPointer: "", compactFields: ["id"] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
		];

		// Single-op spec still clears score > 0
		const singleRes = searchOperationsBm25([specB], "users");
		expect(singleRes.totalIndexedOperations).toBe(1);
		expect(singleRes.matches).toHaveLength(1);
		expect(singleRes.matches[0]?.score).toBeGreaterThan(0);

		// Multi-spec ranking
		const ranked = searchOperationsBm25([specA, specB], "billing invoice");
		expect(ranked.totalIndexedOperations).toBe(3);
		expect(ranked.matches[0]?.opId).toBe("createInvoice");
		expect(ranked.matches[0]?.specId).toBe("alpha-api");
		expect(ranked.emptyReason).toBeUndefined();

		// Deterministic tie-breaking by specId
		const tied = searchOperationsBm25([specB, specA], "list users");
		expect(tied.matches.map((m) => m.specId)).toEqual([
			"alpha-api",
			"beta-api",
		]);

		// Blank query and non-matching query return honest emptyReason
		const blank = searchOperationsBm25([specA], "   ");
		expect(blank.matches).toEqual([]);
		expect(blank.emptyReason).toBeTruthy();

		const miss = searchOperationsBm25([specA], "zzzznotfound");
		expect(miss.matches).toEqual([]);
		expect(miss.emptyReason).toBeTruthy();

		// Invalid limit rejected
		expect(() => searchOperationsBm25([specA], "invoice", 0)).toThrow(
			ApigraftError,
		);
		expect(() => searchOperationsBm25([specA], "invoice", 1.5)).toThrow(
			ApigraftError,
		);
	});
});
