import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
	EvalReportSchema,
	SpecDiffReportSchema,
} from "../src/contracts/envelopes.js";
import type { GraftSpec } from "../src/contracts/graft-spec.js";
import { createHttpAgentProvider, runAgentEval } from "../src/eval/agent.js";
import { evaluateJsonPath, runDirectEval } from "../src/eval/direct.js";
import { runEval } from "../src/eval/index.js";
import { startMockServer } from "../src/mock/server.js";
import { createRuntimeContext } from "../src/runtime/executor.js";
import { AiBudgetGuard } from "../src/security/logger.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "apigraft-eval-"): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(() => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir && existsSync(dir)) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
});

function makeSpec(baseUrl: string): GraftSpec {
	const now = "2026-12-10T00:00:00.000Z";
	return {
		schemaVersion: "1.0.0",
		specId: "items-api",
		name: "items-api",
		title: "Items API",
		description: "Manage items in the catalog",
		version: "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "web-learn",
			locator: baseUrl,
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
				description: "List all items from the backend catalog.",
				method: "GET",
				pathTemplate: "/api/v1/items",
				params: [],
				responseSchema: {
					type: "object",
					properties: {
						items: {
							type: "array",
							items: {
								type: "object",
								properties: {
									id: { type: "string" },
									name: { type: "string" },
								},
							},
						},
					},
				},
				extraction: { rootPointer: "", compactFields: ["items"] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
			{
				opId: "getItem",
				resource: "item",
				action: "get",
				summary: "Get item",
				description: "Get a single item by its unique identifier.",
				method: "GET",
				pathTemplate: "/api/v1/items/{id}",
				params: [
					{
						name: "id",
						location: "path",
						required: true,
						description: "Item identifier.",
						schema: { type: "string" },
					},
				],
				responseSchema: {
					type: "object",
					properties: {
						id: { type: "string" },
						name: { type: "string" },
					},
				},
				extraction: { rootPointer: "", compactFields: ["id", "name"] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
		],
		toolGroups: [],
	};
}

describe("Slice 8: Live Eval + Closed-Loop Auto-Heal & Offline Mock Sandbox", () => {
	it("serves GraftSpec HTTP + MCP JSON-RPC fixtures on 127.0.0.1 and rejects spoofed Host", async () => {
		const spec = makeSpec("http://127.0.0.1");
		const mock = await startMockServer({ spec });
		try {
			const liveRes = await fetch(`${mock.url}/healthz/live`);
			expect(liveRes.status).toBe(200);
			expect(await liveRes.json()).toEqual({ ok: true, status: "ready" });

			const wkRes = await fetch(`${mock.url}/.well-known/mcp.json`);
			expect(wkRes.status).toBe(200);
			const wk = (await wkRes.json()) as { tools: Array<{ name: string }> };
			expect(wk.tools.map((t) => t.name)).toContain("list_items");

			const httpRes = await fetch(`${mock.url}/api/v1/items/abc`);
			expect(httpRes.status).toBe(200);
			const itemJson = (await httpRes.json()) as { id: string; name: string };
			expect(itemJson.id).toBe("abc");

			const rpcList = await fetch(`${mock.url}/mcp`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
			});
			expect(rpcList.status).toBe(200);
			const rpcListBody = (await rpcList.json()) as {
				result: { tools: unknown[] };
			};
			expect(rpcListBody.result.tools.length).toBe(2);

			const rpcCall = await fetch(`${mock.url}/mcp`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 2,
					method: "tools/call",
					params: { name: "get_item", arguments: { id: "item-42" } },
				}),
			});
			expect(rpcCall.status).toBe(200);
			const rpcCallBody = (await rpcCall.json()) as {
				result: { content: Array<{ text: string }> };
			};
			const parsedText = JSON.parse(
				rpcCallBody.result.content[0]?.text ?? "{}",
			) as { id: string };
			expect(parsedText.id).toBe("item-42");

			const spoofStatus = await new Promise<number>((resolve, reject) => {
				const req = httpRequest(
					{
						host: "127.0.0.1",
						port: mock.port,
						path: "/healthz/live",
						method: "GET",
						headers: { Host: "evil.example.com" },
					},
					(res) => resolve(res.statusCode ?? 0),
				);
				req.on("error", reject);
				req.end();
			});
			expect(spoofStatus).toBe(403);
		} finally {
			await mock.close();
		}
	});

	it("replays redacted HAR 1.2 fixtures in mock server", async () => {
		const har = JSON.stringify({
			log: {
				version: "1.2",
				entries: [
					{
						request: {
							method: "GET",
							url: "https://api.example.com/v1/orders?status=open",
							headers: [
								{ name: "Authorization", value: "Bearer secret_12345" },
							],
						},
						response: {
							status: 200,
							headers: [],
							content: {
								mimeType: "application/json",
								text: JSON.stringify({ orders: [{ id: "ord-open" }] }),
							},
						},
					},
					{
						request: {
							method: "GET",
							url: "https://api.example.com/v1/orders?status=closed",
							headers: [],
						},
						response: {
							status: 200,
							headers: [],
							content: {
								mimeType: "application/json",
								text: JSON.stringify({ orders: [{ id: "ord-closed" }] }),
							},
						},
					},
					{
						request: {
							method: "DELETE",
							url: "https://api.example.com/v1/orders/ord-1",
							headers: [],
						},
						response: {
							status: 204,
							headers: [],
						},
					},
				],
			},
		});
		const mock = await startMockServer({ harJson: har });
		try {
			const openRes = await fetch(`${mock.url}/v1/orders?status=open`);
			expect(openRes.status).toBe(200);
			expect(await openRes.json()).toEqual({ orders: [{ id: "ord-open" }] });

			const closedRes = await fetch(`${mock.url}/v1/orders?status=closed`);
			expect(closedRes.status).toBe(200);
			expect(await closedRes.json()).toEqual({
				orders: [{ id: "ord-closed" }],
			});

			const delRes = await fetch(`${mock.url}/v1/orders/ord-1`, {
				method: "DELETE",
			});
			expect(delRes.status).toBe(204);
			expect(await delRes.text()).toBe("");

			const notifRes = await fetch(`${mock.url}/mcp`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					method: "notifications/initialized",
				}),
			});
			expect(notifRes.status).toBe(204);

			const badRpc = await fetch(`${mock.url}/mcp`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: "null",
			});
			expect(badRpc.status).toBe(400);
		} finally {
			await mock.close();
		}
	});

	it("parses markdown-fenced JSON in createHttpAgentProvider", async () => {
		const llmServer = createServer((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					choices: [
						{
							message: {
								content: '```json\n{"toolName": "list_items", "args": {}}\n```',
							},
						},
					],
				}),
			);
		});
		await new Promise<void>((r) => llmServer.listen(0, "127.0.0.1", r));
		try {
			const addr = llmServer.address() as { port: number };
			const provider = createHttpAgentProvider({
				endpoint: `http://127.0.0.1:${addr.port}/v1/chat/completions`,
				apiKey: "test-key",
				model: "mock-model",
				allowLocal: true,
			});
			const out = await provider({
				systemPrompt: "sys",
				userPrompt: "usr",
				tools: [],
			});
			expect(out.toolName).toBe("list_items");
			expect(out.args).toEqual({});
		} finally {
			await new Promise<void>((r) => llmServer.close(() => r()));
		}
	});

	it("evaluates JSON paths safely and blocks prototype pollution segments", () => {
		const sample = { items: [{ id: "10", name: "Widget" }] };
		expect(evaluateJsonPath(sample, "/items/0/id")).toEqual({
			found: true,
			value: "10",
		});
		expect(evaluateJsonPath(sample, "$.items[0].name")).toEqual({
			found: true,
			value: "Widget",
		});
		expect(evaluateJsonPath(sample, "items.0.id")).toEqual({
			found: true,
			value: "10",
		});
		expect(evaluateJsonPath(sample, "__proto__.polluted")).toEqual({
			found: false,
			value: undefined,
		});
		expect(evaluateJsonPath(sample, "/constructor/prototype")).toEqual({
			found: false,
			value: undefined,
		});
	});

	it("runs direct eval with closed-loop auto-heal and returns SpecDiffReport", async () => {
		const stateRoot = makeTempDir();
		const server = createServer((req, res) => {
			if (req.url === "/") {
				res.writeHead(200, { "content-type": "text/html" });
				res.end('<script>fetch("/api/v2/items")</script>');
				return;
			}
			if (req.url === "/api/v1/items") {
				res.writeHead(404, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "Not found" }));
				return;
			}
			if (req.url === "/api/v2/items") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ items: [{ id: "i1", name: "Healed" }] }));
				return;
			}
			res.writeHead(404);
			res.end();
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));

		try {
			const addr = server.address() as { port: number };
			const baseUrl = `http://127.0.0.1:${addr.port}`;
			const ctx = createRuntimeContext({ stateRoot, allowLocal: true });
			ctx.store.save(makeSpec(baseUrl));

			const outcome = await runEval({
				mode: "direct",
				specId: "items-api",
				ctx,
				autoHeal: true,
				cases: [
					{
						id: "case_list",
						toolName: "listItems",
						args: {},
						expectOk: true,
						expectJsonPaths: ["$.items[0].name"],
					},
				],
			});

			expect(EvalReportSchema.parse(outcome.report)).toEqual(outcome.report);
			expect(outcome.report.passRate).toBe(0);
			expect(outcome.report.autoHealTriggered).toBe(true);
			expect(outcome.report.postHealPassRate).toBe(1);
			expect(outcome.diffReport).not.toBeNull();
			if (outcome.diffReport) {
				expect(SpecDiffReportSchema.parse(outcome.diffReport)).toEqual(
					outcome.diffReport,
				);
				expect(outcome.diffReport.fromRevision).toBe(1);
				expect(outcome.diffReport.toRevision).toBe(2);
				expect(
					outcome.diffReport.breaking.some((b) => b.change === "path_changed"),
				).toBe(true);
			}
		} finally {
			await new Promise<void>((r) => server.close(() => r()));
		}
	});

	it("runs agent eval with AiBudgetGuard and fails loudly on BUDGET_EXCEEDED", async () => {
		const stateRoot = makeTempDir();
		const spec = makeSpec("http://127.0.0.1");
		const mock = await startMockServer({ spec });
		try {
			const ctx = createRuntimeContext({ stateRoot, allowLocal: true });
			ctx.store.save({ ...spec, baseUrl: mock.url });

			const budgetOk = new AiBudgetGuard(stateRoot, {
				perRunMaxSteps: 4,
				perRunMaxCostUsd: 0.5,
			});
			const okOutcome = await runEval({
				mode: "agent",
				specId: "items-api",
				ctx,
				budget: budgetOk,
				cases: [
					{
						id: "agent_1",
						toolName: "list_items",
						args: {},
						expectOk: true,
						naturalLanguagePrompt: "List all items in the catalog.",
					},
				],
				agentProvider: async () => ({
					toolName: "list_items",
					args: {},
					provider: "test",
					model: "mock-1",
					costUsd: 0.01,
				}),
			});
			expect(okOutcome.report.mode).toBe("agent");
			expect(okOutcome.report.passRate).toBe(1);

			const tightBudget = new AiBudgetGuard(makeTempDir(), {
				perRunMaxSteps: 1,
				perRunMaxCostUsd: 0.5,
			});
			await expect(
				runEval({
					mode: "agent",
					specId: "items-api",
					ctx,
					budget: tightBudget,
					cases: [
						{
							id: "a1",
							toolName: "list_items",
							args: {},
							expectOk: true,
							naturalLanguagePrompt: "First call",
						},
						{
							id: "a2",
							toolName: "list_items",
							args: {},
							expectOk: true,
							naturalLanguagePrompt: "Second call hits step cap",
						},
					],
					agentProvider: async () => ({
						toolName: "list_items",
						args: {},
						provider: "test",
						model: "mock-1",
						costUsd: 0.01,
					}),
				}),
			).rejects.toThrow(/maxSteps/i);
		} finally {
			await mock.close();
		}
	});

	it("evaluates shouldNotTrigger negative-routing cases in direct and agent modes without invoking real tools", async () => {
		const negCase = {
			id: "neg-1",
			toolName: "__none__",
			args: {},
			expectOk: false,
			expectErrorCode: "OP_NOT_FOUND" as const,
			shouldNotTrigger: true,
			naturalLanguagePrompt: "Translate this haiku into French.",
		};

		// Direct mode: passes on OP_NOT_FOUND
		const directPass = await runDirectEval([negCase], async () => ({
			schemaVersion: 1,
			ok: false,
			status: "error",
			code: "OP_NOT_FOUND",
			tier: null,
			opId: "__none__",
			specRevision: 1,
			latencyMs: 1,
			truncated: false,
			cursorId: null,
			changes: null,
			heal: null,
			data: null,
			error: {
				code: "OP_NOT_FOUND",
				message: "Not found",
				retryable: false,
				nextStep: "Stop",
			},
		}));
		expect(directPass.passRate).toBe(1);

		// Direct mode: fails if call succeeds or returns a different error code
		const directFailWrongCode = await runDirectEval([negCase], async () => ({
			schemaVersion: 1,
			ok: false,
			status: "error",
			code: "INTERNAL_ERROR",
			tier: null,
			opId: "__none__",
			specRevision: 1,
			latencyMs: 1,
			truncated: false,
			cursorId: null,
			changes: null,
			heal: null,
			data: null,
			error: {
				code: "INTERNAL_ERROR",
				message: "Wrong code",
				retryable: false,
				nextStep: "Stop",
			},
		}));
		expect(directFailWrongCode.passRate).toBe(0);

		const tools = [
			{
				name: "list_items",
				description: "List items from the catalog.",
				inputSchema: { type: "object", properties: {} },
			},
		];

		// Agent mode: passes when model selects "__none__" with zero invoke() calls
		let invokeCountPass = 0;
		const agentPass = await runAgentEval(
			[negCase],
			tools,
			async () => {
				invokeCountPass++;
				throw new Error("Should not invoke");
			},
			async () => ({
				toolName: "__none__",
				args: {},
				provider: "test",
				model: "mock-1",
				costUsd: 0.001,
			}),
			new AiBudgetGuard(makeTempDir()),
		);
		expect(agentPass.passRate).toBe(1);
		expect(invokeCountPass).toBe(0);

		// Agent mode: fails when model selects a real tool, with zero invoke() calls
		let invokeCountFail = 0;
		const agentFail = await runAgentEval(
			[negCase],
			tools,
			async () => {
				invokeCountFail++;
				throw new Error("Should not invoke");
			},
			async () => ({
				toolName: "list_items",
				args: {},
				provider: "test",
				model: "mock-1",
				costUsd: 0.001,
			}),
			new AiBudgetGuard(makeTempDir()),
		);
		expect(agentFail.passRate).toBe(0);
		expect(agentFail.results[0]?.error).toContain("__none__");
		expect(invokeCountFail).toBe(0);
	});
});
