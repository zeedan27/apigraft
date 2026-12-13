import {
	existsSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer, request as httpRequest } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli-commands.js";
import type { GraftSpec } from "../src/contracts/graft-spec.js";
import { gradeTools } from "../src/grade/rules.js";
import { startHttpServer } from "../src/server/http-server.js";
import {
	BUILTIN_MCP_TOOLS,
	createBuiltinMcpServer,
	startBuiltinMcpHttp,
} from "../src/server/mcp-server.js";
import { SpecStore } from "../src/storage/spec-store.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "apigraft-s9-"): string {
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
		specId: "notes-api",
		name: "notes-api",
		title: "Notes API",
		description: "Manage notes in workspace",
		version: "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "openapi",
			locator: `${baseUrl}/openapi.json`,
			contentHash: "sha256:0123456789abcdef0123456789abcdef",
		},
		baseUrl,
		auth: { kind: "none", authRef: null },
		operations: [
			{
				opId: "listNotes",
				resource: "note",
				action: "list",
				summary: "List notes",
				description: "List all saved notes from the backend service.",
				method: "GET",
				pathTemplate: "/notes",
				params: [],
				extraction: { rootPointer: "", compactFields: ["id", "title"] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
			{
				opId: "createNote",
				resource: "note",
				action: "create",
				summary: "Create note",
				description: "Create a new note entry in the backend service.",
				method: "POST",
				pathTemplate: "/notes",
				params: [],
				requestBodySchema: {
					type: "object",
					properties: { title: { type: "string" } },
				},
				extraction: { rootPointer: "", compactFields: ["id", "title"] },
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
	};
}

describe("Slice 9: Built-in MCP Server, Loopback REST/OpenAPI Server & Full CLI", () => {
	it("self-grades BUILTIN_MCP_TOOLS at >= 90 / 100 (Grade A/A+)", () => {
		const report = gradeTools(BUILTIN_MCP_TOOLS, {
			target: "apigraft-mcp",
			minScore: 90,
		});
		expect(report.score).toBeGreaterThanOrEqual(90);
		expect(report.passedMinScore).toBe(true);
		expect(["A+", "A"]).toContain(report.letterGrade);
	});

	it("serves built-in MCP tools via InMemoryTransport and enforces write safety", async () => {
		const stateRoot = makeTempDir();
		const upstream = createServer((req, res) => {
			if (req.method === "GET" && req.url === "/notes") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify([{ id: "n1", title: "Hello" }]));
				return;
			}
			res.writeHead(404).end();
		});
		await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));

		const addr = upstream.address() as { port: number };
		const store = new SpecStore(stateRoot);
		store.save(makeSpec(`http://127.0.0.1:${addr.port}`));

		const server = createBuiltinMcpServer({
			stateRoot,
			allowLocal: true,
			allowWrites: false,
		});
		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "test-mcp-client", version: "0.1.0" });
		await Promise.all([
			server.connect(serverTransport),
			client.connect(clientTransport),
		]);

		try {
			const listed = await client.listTools();
			expect(listed.tools.map((t) => t.name)).toEqual(
				BUILTIN_MCP_TOOLS.map((t) => t.name),
			);

			const listSpecs = await client.callTool({
				name: "manage_specs",
				arguments: { action: "list" },
			});
			const listText = (listSpecs.content as Array<{ text: string }>)[0]?.text;
			expect(JSON.parse(listText ?? "{}")).toEqual({ specs: ["notes-api"] });

			const readCall = await client.callTool({
				name: "call_operation",
				arguments: { specId: "notes-api", opId: "listNotes", argsJson: "{}" },
			});
			const readText = (readCall.content as Array<{ text: string }>)[0]?.text;
			const readEnv = JSON.parse(readText ?? "{}") as {
				ok: boolean;
				data: unknown;
			};
			expect(readEnv.ok).toBe(true);
			expect(readEnv.data).toEqual([{ id: "n1", title: "Hello" }]);

			const writeCall = await client.callTool({
				name: "call_operation",
				arguments: {
					specId: "notes-api",
					opId: "createNote",
					argsJson: '{"body":{"title":"x"}}',
				},
			});
			const writeText = (writeCall.content as Array<{ text: string }>)[0]?.text;
			const writeEnv = JSON.parse(writeText ?? "{}") as {
				ok: boolean;
				code: string;
			};
			expect(writeEnv.ok).toBe(false);
			expect(writeEnv.code).toBe("WRITE_NOT_ALLOWED");
		} finally {
			await Promise.all([client.close(), server.close()]);
			await new Promise<void>((r) => upstream.close(() => r()));
		}
	});

	it("serves loopback REST + OpenAPI 3.1 server with bearer auth and Host validation", async () => {
		const stateRoot = makeTempDir();
		const upstream = createServer((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ id: "n1", title: "Loopback" }));
		});
		await new Promise<void>((r) => upstream.listen(0, "127.0.0.1", r));

		const addr = upstream.address() as { port: number };
		new SpecStore(stateRoot).save(makeSpec(`http://127.0.0.1:${addr.port}`));

		const srv = await startHttpServer({
			stateRoot,
			allowLocal: true,
			bearerToken: "test-session-token-1234",
		});

		try {
			const liveRes = await fetch(`${srv.url}/healthz/live`);
			expect(liveRes.status).toBe(200);

			const unauthRes = await fetch(`${srv.url}/specs`);
			expect(unauthRes.status).toBe(401);

			const spoofStatus = await new Promise<number>((resolve, reject) => {
				const req = httpRequest(
					{
						host: "127.0.0.1",
						port: srv.port,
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

			const authHeaders = { Authorization: `Bearer ${srv.bearerToken}` };
			const openapiRes = await fetch(`${srv.url}/openapi.json`, {
				headers: authHeaders,
			});
			expect(openapiRes.status).toBe(200);
			const openapi = (await openapiRes.json()) as {
				openapi: string;
				paths: Record<string, unknown>;
			};
			expect(openapi.openapi).toBe("3.1.0");
			expect(openapi.paths["/call"]).toBeDefined();

			const callRes = await fetch(`${srv.url}/call`, {
				method: "POST",
				headers: { ...authHeaders, "content-type": "application/json" },
				body: JSON.stringify({
					specId: "notes-api",
					opId: "listNotes",
					args: {},
				}),
			});
			expect(callRes.status).toBe(200);
			const callEnv = (await callRes.json()) as { ok: boolean; data: unknown };
			expect(callEnv.ok).toBe(true);
			expect(callEnv.data).toEqual({ id: "n1", title: "Loopback" });

			const badUriRes = await fetch(`${srv.url}/specs/%ZZ`, {
				headers: authHeaders,
			});
			expect(badUriRes.status).toBe(400);

			const writeBypassRes = await fetch(`${srv.url}/call`, {
				method: "POST",
				headers: { ...authHeaders, "content-type": "application/json" },
				body: JSON.stringify({
					specId: "notes-api",
					opId: "createNote",
					args: { body: { title: "nope" } },
					allowWrites: true,
				}),
			});
			expect(writeBypassRes.status).toBe(200);
			const writeBypassEnv = (await writeBypassRes.json()) as {
				ok: boolean;
				code: string;
			};
			expect(writeBypassEnv.ok).toBe(false);
			expect(writeBypassEnv.code).toBe("WRITE_NOT_ALLOWED");
		} finally {
			await srv.close();
			await new Promise<void>((r) => upstream.close(() => r()));
		}
	});

	it("executes CLI commands (ingest, grade, diff --fail-on-breaking, call write-safety, compile, vault)", async () => {
		const workDir = makeTempDir();
		const stateRoot = join(workDir, "state");
		const openapiPath = join(workDir, "openapi.json");
		writeFileSync(
			openapiPath,
			JSON.stringify({
				openapi: "3.0.3",
				info: { title: "CLI Test API", version: "1.0.0" },
				servers: [{ url: "https://api.example.com" }],
				paths: {
					"/items": {
						get: {
							operationId: "listItems",
							summary: "List items",
							description: "List all items from the catalog endpoint.",
							responses: { "200": { description: "OK" } },
						},
						post: {
							operationId: "createItem",
							summary: "Create item",
							description: "Create a new item in the catalog endpoint.",
							responses: { "201": { description: "Created" } },
						},
					},
				},
			}),
			"utf8",
		);

		const captureIo = () => {
			let out = "";
			let err = "";
			return {
				io: {
					stdout: (s: string) => {
						out += s;
					},
					stderr: (s: string) => {
						err += s;
					},
				},
				getOut: () => out,
				getErr: () => err,
			};
		};

		const c1 = captureIo();
		const code1 = await runCli(
			[
				"node",
				"apigraft",
				"ingest",
				openapiPath,
				"--spec-id",
				"cli-items",
				"--state-root",
				stateRoot,
				"--json",
			],
			c1.io,
		);
		expect(code1).toBe(0);
		expect(JSON.parse(c1.getOut()).specId).toBe("cli-items");

		const c2 = captureIo();
		const code2 = await runCli(
			[
				"node",
				"apigraft",
				"call",
				"cli-items",
				"createItem",
				"--state-root",
				stateRoot,
				"--json",
			],
			c2.io,
		);
		expect(code2).toBe(4);
		expect(JSON.parse(c2.getErr()).code).toBe("WRITE_NOT_ALLOWED");

		const compileOut = join(workDir, "compiled-mcp");
		const c3 = captureIo();
		const code3 = await runCli(
			[
				"node",
				"apigraft",
				"compile",
				"cli-items",
				"--target",
				"mcp-ts",
				"--out",
				compileOut,
				"--state-root",
				stateRoot,
				"--json",
			],
			c3.io,
		);
		expect(code3).toBe(0);

		const c4 = captureIo();
		const code4 = await runCli(
			[
				"node",
				"apigraft",
				"grade",
				compileOut,
				"--min-score",
				"90",
				"--format",
				"json",
			],
			c4.io,
		);
		expect(code4).toBe(0);
		expect(JSON.parse(c4.getOut()).score).toBeGreaterThanOrEqual(90);

		// Save a breaking revision 2 and test diff --fail-on-breaking exit code 3
		const store = new SpecStore(stateRoot);
		const rev1 = store.load("cli-items");
		store.save({
			...rev1,
			operations: rev1.operations.slice(0, 1),
		});
		const c5 = captureIo();
		const code5 = await runCli(
			[
				"node",
				"apigraft",
				"diff",
				"cli-items",
				"--from",
				"1",
				"--to",
				"2",
				"--fail-on-breaking",
				"--state-root",
				stateRoot,
				"--json",
			],
			c5.io,
		);
		expect(code5).toBe(3);

		const c6 = captureIo();
		const code6 = await runCli(
			[
				"node",
				"apigraft",
				"vault",
				"list",
				"--state-root",
				stateRoot,
				"--json",
			],
			c6.io,
		);
		expect(code6).toBe(0);
		expect(JSON.parse(c6.getOut()).refs).toEqual([]);
	});

	it("reports version cleanly via runCli --version", async () => {
		let out = "";
		const code = await runCli(["node", "apigraft", "--version"], {
			stdout: (s) => {
				out += s;
			},
			stderr: () => {},
		});
		expect(code).toBe(0);
		expect(out.trim()).toBe("0.1.0");
	});

	it("serves manage_specs(action=search) over HTTP JSON-RPC and supports compile --mode meta CLI flag", async () => {
		const workDir = makeTempDir("apigraft-s4-cli-");
		const stateRoot = join(workDir, "state");
		const store = new SpecStore(stateRoot);
		const now = "2026-12-14T00:00:00.000Z";
		store.save({
			schemaVersion: "1.0.0",
			specId: "search-api",
			name: "search-api",
			title: "Search API",
			description: "Billing and inventory operations.",
			version: "1.0.0",
			revision: 1,
			createdAt: now,
			updatedAt: now,
			source: {
				kind: "openapi",
				locator: "https://api.example.com/openapi.json",
				contentHash: "sha256:0123456789abcdef0123456789abcdef",
			},
			baseUrl: "https://api.example.com",
			auth: { kind: "none", authRef: null },
			operations: [
				{
					opId: "refundPayment",
					resource: "payment",
					action: "refund",
					summary: "Refund payment",
					description: "Issue a full or partial refund for a settled payment.",
					method: "POST",
					pathTemplate: "/payments/{id}/refund",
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
			],
			toolGroups: [],
		});

		const srv = await startBuiltinMcpHttp({ stateRoot });
		try {
			const callSearch = async (query: string) => {
				const res = await fetch(`${srv.url}/mcp`, {
					method: "POST",
					headers: { "content-type": "application/json" },
					body: JSON.stringify({
						jsonrpc: "2.0",
						id: 1,
						method: "tools/call",
						params: {
							name: "manage_specs",
							arguments: { action: "search", query, limit: 5 },
						},
					}),
				});
				const rpc = (await res.json()) as {
					result: { isError?: boolean; content: Array<{ text: string }> };
				};
				return JSON.parse(rpc.result.content[0]?.text ?? "{}") as {
					matches: Array<{ opId: string; score: number }>;
					emptyReason?: string;
				};
			};

			const hit = await callSearch("refund payment");
			expect(hit.matches[0]?.opId).toBe("refundPayment");
			expect(hit.matches[0]?.score).toBeGreaterThan(0);

			const miss = await callSearch("nonexistentxyz");
			expect(miss.matches).toEqual([]);
			expect(miss.emptyReason).toBeTruthy();

			const scopedRes = await fetch(`${srv.url}/mcp`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 2,
					method: "tools/call",
					params: {
						name: "manage_specs",
						arguments: {
							action: "search",
							specId: "search-api",
							query: "refund",
						},
					},
				}),
			});
			const scopedRpc = (await scopedRes.json()) as {
				result: { content: Array<{ text: string }> };
			};
			const scopedBody = JSON.parse(
				scopedRpc.result.content[0]?.text ?? "{}",
			) as {
				matches: Array<{ opId: string }>;
			};
			expect(scopedBody.matches[0]?.opId).toBe("refundPayment");

			const badLimitRes = await fetch(`${srv.url}/mcp`, {
				method: "POST",
				headers: { "content-type": "application/json" },
				body: JSON.stringify({
					jsonrpc: "2.0",
					id: 3,
					method: "tools/call",
					params: {
						name: "manage_specs",
						arguments: { action: "search", query: "refund", limit: true },
					},
				}),
			});
			const badLimitRpc = (await badLimitRes.json()) as {
				result: { isError?: boolean; content: Array<{ text: string }> };
			};
			expect(badLimitRpc.result.isError).toBe(true);
			expect(JSON.parse(badLimitRpc.result.content[0]?.text ?? "{}").code).toBe(
				"VALIDATION_ERROR",
			);
		} finally {
			await srv.close();
		}

		// CLI compile --mode meta rejects sdk-ts with exit code 2
		let errSdk = "";
		const sdkCode = await runCli(
			[
				"node",
				"apigraft",
				"compile",
				"search-api",
				"--target",
				"sdk-ts",
				"--mode",
				"meta",
				"--out",
				join(workDir, "sdk-meta"),
				"--state-root",
				stateRoot,
				"--json",
			],
			{
				stdout: () => {},
				stderr: (s) => {
					errSdk += s;
				},
			},
		);
		expect(sdkCode).toBe(2);
		expect(JSON.parse(errSdk).code).toBe("VALIDATION_ERROR");

		// CLI compile --mode meta succeeds for mcp-ts with 3 tools
		let outMcp = "";
		const mcpCode = await runCli(
			[
				"node",
				"apigraft",
				"compile",
				"search-api",
				"--target",
				"mcp-ts",
				"--mode",
				"meta",
				"--out",
				join(workDir, "mcp-meta"),
				"--state-root",
				stateRoot,
				"--json",
			],
			{
				stdout: (s) => {
					outMcp += s;
				},
				stderr: () => {},
			},
		);
		expect(mcpCode).toBe(0);
		const manifest = JSON.parse(outMcp) as {
			mode: string;
			toolCount: number;
			gradeScore: number;
		};
		expect(manifest.mode).toBe("meta");
		expect(manifest.toolCount).toBe(3);
		expect(manifest.gradeScore).toBeGreaterThanOrEqual(95);
	});

	it("supports apigraft export (JSON/YAML), install codex, and ingest --format html via CLI", async () => {
		const workDir = makeTempDir("apigraft-cli-s5-");
		const stateRoot = join(workDir, "state");
		const spec: GraftSpec = {
			schemaVersion: "1.0.0",
			specId: "search-api",
			name: "search-api",
			title: "Search API",
			description: "Billing and inventory operations.",
			version: "1.0.0",
			revision: 1,
			createdAt: "2026-12-14T00:00:00.000Z",
			updatedAt: "2026-12-14T00:00:00.000Z",
			source: {
				kind: "openapi",
				locator: "https://api.example.com/openapi.json",
				contentHash: "sha256:0123456789abcdef0123456789abcdef",
			},
			baseUrl: "https://api.example.com",
			auth: { kind: "none", authRef: null },
			operations: [
				{
					opId: "refundPayment",
					resource: "payment",
					action: "refund",
					summary: "Refund payment",
					description: "Issue a full or partial refund for a settled payment.",
					method: "POST",
					pathTemplate: "/payments/{id}/refund",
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
			],
			toolGroups: [],
		};
		const store = new SpecStore(stateRoot);
		store.save(spec);

		// 1. export JSON to stdout
		let exportJsonOut = "";
		const exportJsonCode = await runCli(
			[
				"node",
				"apigraft",
				"export",
				"search-api",
				"--format",
				"json",
				"--state-root",
				stateRoot,
			],
			{
				stdout: (s) => {
					exportJsonOut += s;
				},
				stderr: () => {},
			},
		);
		expect(exportJsonCode).toBe(0);
		const exportedDoc = JSON.parse(exportJsonOut) as {
			openapi: string;
			paths: Record<string, unknown>;
		};
		expect(exportedDoc.openapi).toBe("3.1.0");
		expect(Object.keys(exportedDoc.paths).length).toBeGreaterThan(0);

		// 2. export YAML to --out with --json metadata
		const yamlPath = join(workDir, "exported.yaml");
		let exportYamlMeta = "";
		const exportYamlCode = await runCli(
			[
				"node",
				"apigraft",
				"export",
				"search-api",
				"--format",
				"yaml",
				"--out",
				yamlPath,
				"--state-root",
				stateRoot,
				"--json",
			],
			{
				stdout: (s) => {
					exportYamlMeta += s;
				},
				stderr: () => {},
			},
		);
		expect(exportYamlCode).toBe(0);
		expect(existsSync(yamlPath)).toBe(true);
		expect(readFileSync(yamlPath, "utf8")).toContain("openapi: 3.1.0");
		expect(JSON.parse(exportYamlMeta).outPath).toBe(yamlPath);

		// 3. invalid export format returns exit 2
		let exportBadErr = "";
		const exportBadCode = await runCli(
			[
				"node",
				"apigraft",
				"export",
				"search-api",
				"--format",
				"xml",
				"--state-root",
				stateRoot,
				"--json",
			],
			{
				stdout: () => {},
				stderr: (s) => {
					exportBadErr += s;
				},
			},
		);
		expect(exportBadCode).toBe(2);
		expect(JSON.parse(exportBadErr).code).toBe("VALIDATION_ERROR");

		// 4. install codex
		const codexCfg = join(workDir, "codex.toml");
		let installOut = "";
		const installCode = await runCli(
			[
				"node",
				"apigraft",
				"install",
				"codex",
				"myserver",
				"--command",
				"node",
				"--args",
				"dist/server.js",
				"--config",
				codexCfg,
				"--json",
			],
			{
				stdout: (s) => {
					installOut += s;
				},
				stderr: () => {},
			},
		);
		expect(installCode).toBe(0);
		expect(JSON.parse(installOut).changed).toBe(true);
		expect(readFileSync(codexCfg, "utf8")).toContain("[mcp_servers.myserver]");

		// 5. ingest --format html
		const htmlPath = join(workDir, "page.html");
		writeFileSync(
			htmlPath,
			'<!doctype html><html><body><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"items":[{"id":1,"name":"alpha"}]}}}</script></body></html>',
			"utf8",
		);
		let htmlOut = "";
		const htmlCode = await runCli(
			[
				"node",
				"apigraft",
				"ingest",
				htmlPath,
				"--format",
				"html",
				"--spec-id",
				"html-cli",
				"--state-root",
				stateRoot,
				"--json",
			],
			{
				stdout: (s) => {
					htmlOut += s;
				},
				stderr: () => {},
			},
		);
		expect(htmlCode).toBe(0);
		expect(JSON.parse(htmlOut).source.kind).toBe("html-extract");
	});

	it("supports CLI eval --agent with --provider-endpoint, --model, and --api-key-env", async () => {
		const workDir = makeTempDir("apigraft-cli-s6-");
		const stateRoot = join(workDir, "state");
		const store = new SpecStore(stateRoot);
		store.save({
			schemaVersion: "1.0.0",
			specId: "agent-eval-api",
			name: "agent-eval-api",
			title: "Agent Eval API",
			description: "API for agent eval CLI test.",
			version: "1.0.0",
			revision: 1,
			createdAt: "2026-12-14T00:00:00.000Z",
			updatedAt: "2026-12-14T00:00:00.000Z",
			source: {
				kind: "openapi",
				locator: "https://api.example.com/openapi.json",
				contentHash: "sha256:0123456789abcdef0123456789abcdef",
			},
			baseUrl: "https://api.example.com",
			auth: { kind: "none", authRef: null },
			operations: [
				{
					opId: "listItems",
					resource: "item",
					action: "list",
					summary: "List items",
					description: "List all items in the catalog.",
					method: "GET",
					pathTemplate: "/items",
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
			],
			toolGroups: [],
		});

		const casesPath = join(workDir, "eval_cases.json");
		writeFileSync(
			casesPath,
			JSON.stringify([
				{
					id: "neg-1",
					toolName: "__none__",
					args: {},
					expectOk: false,
					expectErrorCode: "OP_NOT_FOUND",
					shouldNotTrigger: true,
					naturalLanguagePrompt: "Write a sonnet about clouds.",
				},
			]),
			"utf8",
		);

		const llmServer = createServer((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					choices: [
						{
							message: {
								content: JSON.stringify({ toolName: "__none__", args: {} }),
							},
						},
					],
				}),
			);
		});
		await new Promise<void>((r) => llmServer.listen(0, "127.0.0.1", r));
		const prevKey = process.env.APIGRAFT_TEST_AGENT_KEY;
		process.env.APIGRAFT_TEST_AGENT_KEY = "test-agent-key-value";
		try {
			const addr = llmServer.address() as { port: number };
			let out = "";
			const code = await runCli(
				[
					"node",
					"apigraft",
					"eval",
					"agent-eval-api",
					casesPath,
					"--agent",
					"--provider-endpoint",
					`http://127.0.0.1:${addr.port}/v1/chat/completions`,
					"--model",
					"mock-model",
					"--api-key-env",
					"APIGRAFT_TEST_AGENT_KEY",
					"--allow-local",
					"--state-root",
					stateRoot,
					"--json",
				],
				{
					stdout: (s) => {
						out += s;
					},
					stderr: () => {},
				},
			);
			expect(code).toBe(0);
			const parsed = JSON.parse(out) as {
				report: { mode: string; passRate: number };
			};
			expect(parsed.report.mode).toBe("agent");
			expect(parsed.report.passRate).toBe(1);

			// Missing env var fails with VALIDATION_ERROR (exit 2)
			let errMissingEnv = "";
			const errCode = await runCli(
				[
					"node",
					"apigraft",
					"eval",
					"agent-eval-api",
					casesPath,
					"--agent",
					"--provider-endpoint",
					`http://127.0.0.1:${addr.port}/v1/chat/completions`,
					"--model",
					"mock-model",
					"--api-key-env",
					"APIGRAFT_MISSING_ENV_XYZ_999",
					"--allow-local",
					"--state-root",
					stateRoot,
					"--json",
				],
				{
					stdout: () => {},
					stderr: (s) => {
						errMissingEnv += s;
					},
				},
			);
			expect(errCode).toBe(2);
			expect(JSON.parse(errMissingEnv).code).toBe("VALIDATION_ERROR");
		} finally {
			if (prevKey === undefined) {
				delete process.env.APIGRAFT_TEST_AGENT_KEY;
			} else {
				process.env.APIGRAFT_TEST_AGENT_KEY = prevKey;
			}
			await new Promise<void>((r) => llmServer.close(() => r()));
		}
	});
});
