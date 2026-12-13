import { execFileSync } from "node:child_process";
import {
	existsSync,
	mkdirSync,
	mkdtempSync,
	readFileSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { runInNewContext } from "node:vm";
import { afterEach, describe, expect, it } from "vitest";
import { compileSpec, installMcpClientConfig } from "../src/compile/install.js";
import { exportOpenApiDocument } from "../src/compile/openapi-export.js";
import { ensureGroupedSpec, writeCompiledFile } from "../src/compile/sdk-ts.js";
import {
	CompileManifestSchema,
	EvalCaseSchema,
	SupportedClientSchema,
} from "../src/contracts/envelopes.js";
import type { GraftSpec } from "../src/contracts/graft-spec.js";
import { gradeTools } from "../src/grade/rules.js";
import { loadToolsFromTarget } from "../src/grade/target.js";
import { ingestOpenApi } from "../src/ingest/openapi.js";

const tempDirs: string[] = [];

function makeTempDir(prefix = "apigraft-compile-"): string {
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

function makePetStoreSpec(): GraftSpec {
	const now = "2026-12-10T00:00:00.000Z";
	return {
		schemaVersion: "1.0.0",
		specId: "petstore-api",
		name: "petstore-api",
		title: "Petstore API",
		description: "Manage pets in the store",
		version: "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "openapi",
			locator: "https://petstore.example.com/openapi.json",
			contentHash: "sha256:0123456789abcdef0123456789abcdef",
		},
		baseUrl: "https://petstore.example.com",
		auth: {
			kind: "bearer",
			authRef: "petstore_token",
			headerName: "Authorization",
		},
		operations: [
			{
				opId: "listPets",
				resource: "pet",
				action: "list",
				summary: "List pets",
				description: "List all pets available in the store catalog.",
				method: "GET",
				pathTemplate: "/pets",
				params: [
					{
						name: "limit",
						location: "query",
						required: false,
						description: "Maximum number of pets to return.",
						schema: { type: "integer" },
					},
					{
						name: "session_id",
						location: "cookie",
						required: false,
						description: "Optional session cookie.",
						schema: { type: "string" },
					},
				],
				extraction: {
					rootPointer: "/items",
					compactFields: ["id", "name"],
				},
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [
					{
						args: { limit: 10 },
						expectedStatus: 200,
						expectedShapeHash: "sha256:aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa",
					},
				],
			},
			{
				opId: "getPet",
				resource: "pet",
				action: "get",
				summary: "Get a pet",
				description: "Retrieve a single pet record by its unique identifier.",
				method: "GET",
				pathTemplate: "/pets/{petId}",
				params: [
					{
						name: "petId",
						location: "path",
						required: true,
						description: "Unique identifier of the pet.",
						schema: { type: "string" },
					},
				],
				extraction: {
					rootPointer: "",
					compactFields: ["id", "name", "status"],
				},
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [
					{
						args: { petId: "pet-1" },
						expectedStatus: 200,
						expectedShapeHash: "sha256:bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb",
					},
				],
			},
			{
				opId: "deletePet",
				resource: "pet",
				action: "delete",
				summary: "Delete a pet",
				description: "Permanently remove a pet record from the store catalog.",
				method: "DELETE",
				pathTemplate: "/pets/{petId}",
				params: [
					{
						name: "petId",
						location: "path",
						required: true,
						description: "Unique identifier of the pet to remove.",
						schema: { type: "string" },
					},
				],
				extraction: {
					rootPointer: "",
					compactFields: ["deleted"],
				},
				annotations: {
					readOnlyHint: false,
					destructiveHint: true,
					idempotentHint: false,
					openWorldHint: true,
				},
				examples: [],
			},
			{
				opId: "searchCatalog",
				resource: "catalog",
				action: "search",
				summary: "Search catalog",
				description: "Search across store categories by keyword query.",
				method: "GET",
				pathTemplate: "/catalog/search",
				params: [
					{
						name: "q",
						location: "query",
						required: true,
						description: "Search query string.",
						schema: { type: "string" },
					},
				],
				extraction: {
					rootPointer: "/results",
					compactFields: ["id", "title"],
				},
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

describe("Slice 7: Multi-Target SDK/MCP Compiler & Client Installer", () => {
	it("compiles sdk-ts and executes generated client against a live HTTP server", async () => {
		const outDir = join(makeTempDir(), "sdk-ts");
		const spec = makePetStoreSpec();
		const manifest = compileSpec(spec, "sdk-ts", { outputDir: outDir });

		expect(CompileManifestSchema.parse(manifest)).toEqual(manifest);
		expect(manifest.target).toBe("sdk-ts");
		expect(manifest.gradeScore).toBeNull();
		expect(manifest.generatedFiles).toEqual([
			"package.json",
			"tsconfig.json",
			"src/client.ts",
			"src/index.ts",
			"SKILL.md",
			"eval_cases.json",
		]);

		const rawCases = JSON.parse(
			readFileSync(join(outDir, "eval_cases.json"), "utf8"),
		) as Array<{
			id: string;
			toolName: string;
			expectOk: boolean;
			expectErrorCode?: string;
			shouldNotTrigger?: boolean;
			naturalLanguagePrompt?: string;
		}>;
		expect(rawCases.length).toBe(5);
		const positiveCases = rawCases.filter((c) => !c.shouldNotTrigger);
		const negativeCases = rawCases.filter((c) => c.shouldNotTrigger === true);
		expect(positiveCases.length).toBe(4);
		expect(negativeCases.length).toBe(1);
		for (const c of positiveCases) {
			expect(EvalCaseSchema.safeParse(c).success).toBe(true);
			expect(c.expectOk).toBe(true);
			expect(c.expectErrorCode).toBeUndefined();
		}
		const neg = negativeCases[0];
		expect(EvalCaseSchema.safeParse(neg).success).toBe(true);
		expect(neg?.toolName).toBe("__none__");
		expect(neg?.expectOk).toBe(false);
		expect(neg?.expectErrorCode).toBe("OP_NOT_FOUND");
		expect(neg?.naturalLanguagePrompt?.trim().length).toBeGreaterThan(0);

		// Execute the generated TypeScript module via tsx/vitest dynamic import
		let capturedCookie = "";
		let capturedAuth = "";
		const server = createServer((req, res) => {
			capturedCookie = String(req.headers.cookie ?? "");
			capturedAuth = String(req.headers.authorization ?? "");
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify([{ id: "1", name: "Bolt", secret: "ignored" }]));
		});
		await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
		try {
			const addr = server.address() as { port: number };
			const mod = (await import(
				pathToFileURL(join(outDir, "src/client.ts")).href
			)) as {
				PetstoreApiClient: new (opts: {
					baseUrl: string;
					authToken: string;
				}) => {
					listPets: (
						params: { limit?: number; session_id?: string },
						opts?: { compact?: boolean },
					) => Promise<unknown>;
				};
			};
			const client = new mod.PetstoreApiClient({
				baseUrl: `http://127.0.0.1:${addr.port}`,
				authToken: "tok_test_123",
			});
			const result = await client.listPets(
				{ limit: 5, session_id: "sess_abc" },
				{ compact: true },
			);
			expect(capturedAuth).toBe("Bearer tok_test_123");
			expect(capturedCookie).toBe("session_id=sess_abc");
			expect(result).toEqual([{ id: "1", name: "Bolt" }]);
		} finally {
			await new Promise<void>((r) => server.close(() => r()));
		}
	});

	it("compiles sdk-py into a standalone Python httpx/pydantic package with safe param names", () => {
		const outDir = join(makeTempDir(), "sdk-py");
		const spec = makePetStoreSpec();
		spec.operations[0]?.params.push({
			name: "from",
			location: "query",
			required: false,
			description: "Reserved Python keyword param.",
			schema: { type: "string" },
		});
		const manifest = compileSpec(spec, "sdk-py", { outputDir: outDir });

		expect(CompileManifestSchema.parse(manifest)).toEqual(manifest);
		expect(manifest.target).toBe("sdk-py");
		expect(manifest.gradeScore).toBeNull();
		expect(existsSync(join(outDir, "pyproject.toml"))).toBe(true);
		expect(existsSync(join(outDir, "petstore_api/__init__.py"))).toBe(true);

		const pyClient = readFileSync(
			join(outDir, "petstore_api/client.py"),
			"utf8",
		);
		expect(pyClient).toContain("from_param: Optional[str] = None");
	});

	it("compiles mcp-ts with auto-grouped CRUD tools scoring >= 90 and enforces minScore", async () => {
		const outDir = join(makeTempDir(), "mcp-ts");
		const spec = makePetStoreSpec();
		const manifest = compileSpec(spec, "mcp-ts", {
			outputDir: outDir,
			transport: "http",
			minScore: 90,
		});

		expect(CompileManifestSchema.parse(manifest)).toEqual(manifest);
		expect(manifest.target).toBe("mcp-ts");
		expect(manifest.transport).toBe("http");
		expect(manifest.toolCount).toBe(2);
		expect(manifest.gradeScore).toBeGreaterThanOrEqual(90);

		const loadedTools = await loadToolsFromTarget(outDir);
		const report = gradeTools(loadedTools, { target: outDir, minScore: 90 });
		expect(report.score).toBeGreaterThanOrEqual(90);
		expect(report.passedMinScore).toBe(true);

		expect(() =>
			compileSpec(spec, "mcp-ts", {
				outputDir: join(makeTempDir(), "mcp-ts-strict"),
				minScore: 101,
			}),
		).toThrow(/below required minScore/i);
	});

	it("compiles mcp-py with FastMCP server scoring >= 90 and caps long grouped toolNames at 64 chars", async () => {
		const outDir = join(makeTempDir(), "mcp-py");
		const spec = makePetStoreSpec();
		const manifest = compileSpec(spec, "mcp-py", {
			outputDir: outDir,
			transport: "stdio",
			minScore: 90,
		});

		expect(CompileManifestSchema.parse(manifest)).toEqual(manifest);
		expect(manifest.target).toBe("mcp-py");
		expect(manifest.gradeScore).toBeGreaterThanOrEqual(90);

		const loadedTools = await loadToolsFromTarget(outDir);
		const report = gradeTools(loadedTools, { target: outDir, minScore: 90 });
		expect(report.score).toBeGreaterThanOrEqual(90);

		const longResource = "a".repeat(64);
		const longSpec: GraftSpec = {
			...spec,
			operations: spec.operations.slice(0, 3).map((o) => ({
				...o,
				resource: longResource,
			})),
		};
		const grouped = ensureGroupedSpec(longSpec);
		expect(grouped.toolGroups[0]?.toolName.length).toBeLessThanOrEqual(64);
	});

	it("rejects path traversal and reserved Windows filenames in writeCompiledFile", () => {
		const outDir = makeTempDir();
		expect(() => writeCompiledFile(outDir, "../escape.txt", "bad")).toThrow(
			/traversal/i,
		);
		expect(() => writeCompiledFile(outDir, "CON.ts", "bad")).toThrow(
			/reserved/i,
		);
	});

	it("installs MCP client config idempotently regardless of JSON key order", () => {
		const dir = makeTempDir();
		const claudePath = join(dir, "claude.json");
		writeFileSync(
			claudePath,
			JSON.stringify({
				mcpServers: {
					existing: { command: "node", args: ["other.js"] },
					petstore: {
						env: { B: "2", A: "1" },
						args: ["dist/server.js"],
						command: "node",
					},
				},
			}),
			"utf8",
		);

		const sameOrderDiff = installMcpClientConfig({
			client: "claude-code",
			serverName: "petstore",
			command: "node",
			args: ["dist/server.js"],
			env: { A: "1", B: "2" },
			configPath: claudePath,
		});
		expect(sameOrderDiff.changed).toBe(false);
		expect(sameOrderDiff.backupPath).toBeNull();

		const updatedInstall = installMcpClientConfig({
			client: "claude-code",
			serverName: "petstore",
			command: "node",
			args: ["dist/server-v2.js"],
			env: { A: "1", B: "2" },
			configPath: claudePath,
		});
		expect(updatedInstall.changed).toBe(true);
		expect(updatedInstall.backupPath).toBe(`${claudePath}.bak`);
		expect(existsSync(`${claudePath}.bak`)).toBe(true);

		const vscodePath = join(dir, "vscode-mcp.json");
		const vsResult = installMcpClientConfig({
			client: "vscode",
			serverName: "petstore",
			command: "node",
			args: ["dist/server.js"],
			configPath: vscodePath,
		});
		expect(vsResult.changed).toBe(true);
		const vsConfig = JSON.parse(readFileSync(vscodePath, "utf8")) as {
			servers: Record<string, unknown>;
		};
		expect(vsConfig.servers.petstore).toBeDefined();

		expect(() =>
			installMcpClientConfig({
				client: "cursor",
				serverName: "__proto__",
				command: "node",
				configPath: join(dir, "cursor.json"),
			}),
		).toThrow(/Invalid serverName/i);
	});

	it("emits browser/MV3-safe sdk-ts that avoids Illegal invocation on globalThis.fetch and guards process.env", async () => {
		const spec = makePetStoreSpec();
		const outAuthDir = join(makeTempDir(), "sdk-ts-browser-auth");
		compileSpec(spec, "sdk-ts", { outputDir: outAuthDir });

		const clientSource = readFileSync(
			join(outAuthDir, "src/client.ts"),
			"utf8",
		);
		expect(clientSource).toContain(
			'typeof process !== "undefined" && process.env',
		);
		expect(clientSource).toContain(
			"options.fetchImpl ?? ((input, init) => globalThis.fetch(input, init))",
		);
		execFileSync(
			process.execPath,
			[
				join(process.cwd(), "node_modules/@biomejs/biome/bin/biome"),
				"check",
				join(outAuthDir, "src/client.ts"),
			],
			{ encoding: "utf8" },
		);

		// Verify constructor does not throw ReferenceError when `process` is absent (browser/MV3 WorkerGlobalScope).
		const compiledJs = execFileSync(
			process.execPath,
			[
				join(process.cwd(), "node_modules/typescript/bin/tsc"),
				join(outAuthDir, "src/client.ts"),
				"--strict",
				"--noUnusedLocals",
				"--noUnusedParameters",
				"--target",
				"ES2023",
				"--module",
				"CommonJS",
				"--moduleResolution",
				"Node",
				"--skipLibCheck",
				"--outDir",
				join(outAuthDir, "cjs"),
			],
			{ encoding: "utf8" },
		);
		expect(compiledJs).toBe("");
		const cjsCode = readFileSync(join(outAuthDir, "cjs/client.js"), "utf8");
		const sandbox: Record<string, unknown> = {
			exports: {} as Record<string, unknown>,
			URL,
			fetch: function (this: unknown) {
				if (this !== sandbox.globalThis) {
					throw new TypeError(
						"Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation",
					);
				}
				return Promise.resolve(
					new Response(JSON.stringify([{ id: "1", name: "Bolt" }]), {
						status: 200,
						headers: { "content-type": "application/json" },
					}),
				);
			},
		};
		runInNewContext("globalThis.fetch = fetch;", sandbox);
		sandbox.globalThis = runInNewContext("globalThis", sandbox);
		runInNewContext(cjsCode, sandbox);
		const ClientCtor = (sandbox.exports as Record<string, unknown>)
			.PetstoreApiClient as new (
			opts?: Record<string, unknown>,
		) => {
			listPets: (params?: Record<string, unknown>) => Promise<unknown>;
		};
		const sandboxClient = new ClientCtor();
		const sandboxRes = await sandboxClient.listPets();
		expect(sandboxRes).toEqual([{ id: "1", name: "Bolt" }]);

		// Also verify direct ESM import against a strict `this === globalThis` fetch wrapper.
		const origFetch = globalThis.fetch;
		globalThis.fetch = function (
			this: unknown,
			_input: unknown,
			_init?: unknown,
		) {
			if (this !== globalThis) {
				throw new TypeError(
					"Failed to execute 'fetch' on 'WorkerGlobalScope': Illegal invocation",
				);
			}
			return Promise.resolve(
				new Response(JSON.stringify([{ id: "2", name: "Nova" }]), {
					status: 200,
					headers: { "content-type": "application/json" },
				}),
			);
		} as typeof fetch;
		try {
			const mod = (await import(
				`${pathToFileURL(join(outAuthDir, "src/client.ts")).href}?t=${Date.now()}`
			)) as {
				PetstoreApiClient: new (
					opts?: Record<string, unknown>,
				) => {
					listPets: (params?: Record<string, unknown>) => Promise<unknown>;
				};
			};
			const client = new mod.PetstoreApiClient();
			expect(await client.listPets()).toEqual([{ id: "2", name: "Nova" }]);
		} finally {
			globalThis.fetch = origFetch;
		}
	});

	it("emits lint-clean, dead-code-free sdk-ts passing biome check and strict tsc with observational web SKILL.md note", () => {
		const now = "2026-12-13T00:00:00.000Z";
		const webSpec: GraftSpec = {
			schemaVersion: "1.0.0",
			specId: "web-mail-api",
			name: "web-mail-api",
			title: "Web Mail API",
			description: "Create temporary addresses and read messages.",
			version: "1.0.0",
			revision: 1,
			createdAt: now,
			updatedAt: now,
			source: {
				kind: "web-learn",
				locator: "https://mail.example.com",
				contentHash: "sha256:0123456789abcdef0123456789abcdef",
			},
			baseUrl: "https://mail.example.com",
			auth: {
				kind: "none",
				authRef: null,
			},
			operations: [
				{
					opId: "generateEmail",
					resource: "email",
					action: "generate",
					summary: "Generate email",
					description: "Generate a new temporary email address.",
					method: "POST",
					pathTemplate: "/api/generate-email",
					params: [],
					extraction: {
						rootPointer: "",
						compactFields: ["email"],
					},
					annotations: {
						readOnlyHint: false,
						destructiveHint: false,
						idempotentHint: false,
						openWorldHint: true,
					},
					examples: [],
				},
				{
					opId: "getMessage",
					resource: "message",
					action: "get",
					summary: "Get message",
					description: "Fetch a single message by its identifier.",
					method: "GET",
					pathTemplate: "/api/message/{id}",
					params: [
						{
							name: "id",
							location: "path",
							required: true,
							description: "Message identifier.",
							schema: { type: "string" },
						},
					],
					extraction: {
						rootPointer: "",
						compactFields: ["id", "subject"],
					},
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

		const outDir = join(makeTempDir(), "sdk-ts-clean");
		compileSpec(webSpec, "sdk-ts", { outputDir: outDir });

		const clientFile = join(outDir, "src/client.ts");
		const clientSource = readFileSync(clientFile, "utf8");
		expect(clientSource).toContain('const path = "/api/generate-email";');
		expect(clientSource).not.toContain("authToken");
		expect(clientSource).not.toContain("cookies");
		expect(clientSource).toContain(
			`\`HTTP \${res.status} calling \${method} \${path}\``,
		);

		const skillMd = readFileSync(join(outDir, "SKILL.md"), "utf8");
		expect(skillMd).toContain("Origin");
		expect(skillMd).toContain("Referer");
		expect(skillMd).toContain("CORS");
		expect(skillMd).not.toContain("declarativeNetRequest");

		const harDir = join(makeTempDir(), "sdk-ts-har-note");
		compileSpec(
			{
				...webSpec,
				source: { ...webSpec.source, kind: "har-capture" },
			},
			"sdk-ts",
			{ outputDir: harDir },
		);
		const harSkillMd = readFileSync(join(harDir, "SKILL.md"), "utf8");
		expect(harSkillMd).toContain("Origin");
		expect(harSkillMd).toContain("Referer");
		expect(harSkillMd).toContain("CORS");
		expect(harSkillMd).not.toContain("declarativeNetRequest");

		execFileSync(
			process.execPath,
			[
				join(process.cwd(), "node_modules/@biomejs/biome/bin/biome"),
				"check",
				clientFile,
			],
			{ encoding: "utf8" },
		);

		execFileSync(
			process.execPath,
			[
				join(process.cwd(), "node_modules/typescript/bin/tsc"),
				"--noEmit",
				"--strict",
				"--noUnusedLocals",
				"--noUnusedParameters",
				"--target",
				"ES2023",
				"--module",
				"NodeNext",
				"--moduleResolution",
				"NodeNext",
				"--skipLibCheck",
				clientFile,
			],
			{ encoding: "utf8" },
		);
	});

	it("serializes compactFields safely (B-009), sets mode static, and rejects mode meta on sdk-ts/sdk-py", () => {
		const spec = makePetStoreSpec();
		const firstOp = spec.operations[0];
		if (firstOp) {
			firstOp.extraction.compactFields = ['a","b', "id"];
		}
		const tsOut = join(makeTempDir(), "sdk-ts-b009");
		const tsManifest = compileSpec(spec, "sdk-ts", { outputDir: tsOut });
		expect(tsManifest.mode).toBe("static");

		const pyOut = join(makeTempDir(), "sdk-py-mode");
		const pyManifest = compileSpec(spec, "sdk-py", { outputDir: pyOut });
		expect(pyManifest.mode).toBe("static");

		const clientFile = join(tsOut, "src/client.ts");
		const clientSource = readFileSync(clientFile, "utf8");
		expect(clientSource).toContain('[\'a","b\', "id"]');
		expect(clientSource).not.toContain("extractHtmlBlock");
		expect(clientSource).not.toContain("text/html");

		execFileSync(
			process.execPath,
			[
				join(process.cwd(), "node_modules/@biomejs/biome/bin/biome"),
				"check",
				clientFile,
			],
			{ encoding: "utf8" },
		);
		execFileSync(
			process.execPath,
			[
				join(process.cwd(), "node_modules/typescript/bin/tsc"),
				"--noEmit",
				"--strict",
				"--noUnusedLocals",
				"--noUnusedParameters",
				"--target",
				"ES2023",
				"--module",
				"NodeNext",
				"--moduleResolution",
				"NodeNext",
				"--skipLibCheck",
				clientFile,
			],
			{ encoding: "utf8" },
		);

		expect(() =>
			compileSpec(spec, "sdk-ts", {
				outputDir: join(makeTempDir(), "sdk-ts-meta-fail"),
				mode: "meta",
			}),
		).toThrow(/meta/i);
		expect(() =>
			compileSpec(spec, "sdk-py", {
				outputDir: join(makeTempDir(), "sdk-py-meta-fail"),
				mode: "meta",
			}),
		).toThrow(/meta/i);
	});

	it("emits conditional HTML extraction in sdk-ts passing biome/tsc and executing against stubbed fetchImpl", async () => {
		const now = "2026-12-14T00:00:00.000Z";
		const htmlSpec: GraftSpec = {
			schemaVersion: "1.0.0",
			specId: "catalog-html",
			name: "catalog-html",
			title: "Catalog HTML",
			description: "Extract product catalog data from SSR HTML pages.",
			version: "1.0.0",
			revision: 1,
			createdAt: now,
			updatedAt: now,
			source: {
				kind: "html-extract",
				locator: "https://shop.example.com/catalog",
				contentHash: "sha256:0123456789abcdef0123456789abcdef",
			},
			baseUrl: "https://shop.example.com",
			auth: { kind: "none", authRef: null },
			operations: [
				{
					opId: "getNextProducts",
					resource: "product",
					action: "get",
					summary: "Get Next.js products",
					description: "Extract embedded __NEXT_DATA__ products from /catalog.",
					method: "GET",
					pathTemplate: "/catalog",
					params: [],
					extraction: {
						rootPointer: "/props/pageProps/items",
						compactFields: ["id", "title"],
						htmlSource: { kind: "next-data", selectorIndex: 0 },
					},
					annotations: {
						readOnlyHint: true,
						destructiveHint: false,
						idempotentHint: true,
						openWorldHint: true,
					},
					examples: [],
				},
				{
					opId: "getPriceTable",
					resource: "price",
					action: "get",
					summary: "Get price table",
					description: "Extract structured pricing rows from HTML table.",
					method: "GET",
					pathTemplate: "/pricing",
					params: [],
					extraction: {
						rootPointer: "",
						compactFields: ["Plan", "Price"],
						htmlSource: { kind: "html-table", selectorIndex: 0 },
					},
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

		const outDir = join(makeTempDir(), "sdk-ts-html");
		compileSpec(htmlSpec, "sdk-ts", { outputDir: outDir });
		const clientFile = join(outDir, "src/client.ts");
		const clientSource = readFileSync(clientFile, "utf8");
		expect(clientSource).toContain("extractHtmlBlock");
		expect(clientSource).toContain("text/html,application/xhtml+xml");

		execFileSync(
			process.execPath,
			[
				join(process.cwd(), "node_modules/@biomejs/biome/bin/biome"),
				"check",
				clientFile,
			],
			{ encoding: "utf8" },
		);
		execFileSync(
			process.execPath,
			[
				join(process.cwd(), "node_modules/typescript/bin/tsc"),
				"--noEmit",
				"--strict",
				"--noUnusedLocals",
				"--noUnusedParameters",
				"--target",
				"ES2023",
				"--module",
				"NodeNext",
				"--moduleResolution",
				"NodeNext",
				"--skipLibCheck",
				clientFile,
			],
			{ encoding: "utf8" },
		);

		const seenAccept: string[] = [];
		let responseBody =
			'<html><body><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"items":[{"id":"p1","title":"Widget","extra":true}]}}}</script></body></html>';
		const stubFetch: typeof fetch = async (_input, init) => {
			const hdrs = (init?.headers ?? {}) as Record<string, string>;
			seenAccept.push(hdrs.accept ?? "");
			return new Response(responseBody, {
				status: 200,
				headers: { "content-type": "text/html" },
			});
		};

		const mod = (await import(
			`${pathToFileURL(clientFile).href}?t=${Date.now()}`
		)) as {
			CatalogHtmlClient: new (opts: {
				fetchImpl: typeof fetch;
			}) => {
				getNextProducts: (
					params?: Record<string, never>,
					opts?: { compact?: boolean },
				) => Promise<unknown>;
				getPriceTable: () => Promise<unknown>;
			};
		};
		const client = new mod.CatalogHtmlClient({ fetchImpl: stubFetch });
		const products = await client.getNextProducts({}, { compact: true });
		expect(products).toEqual([{ id: "p1", title: "Widget" }]);
		expect(seenAccept[0]).toBe("text/html,application/xhtml+xml");

		responseBody =
			'<html><body><script data-note=\'x id="__NEXT_DATA__"\' type="text/javascript">not json</script><table><tr><th>Plan</th><th>Price</th></tr><tr><td>Pro</td><td>$19</td></tr></table></body></html>';
		const rows = await client.getPriceTable();
		expect(rows).toEqual([{ Plan: "Pro", Price: "$19" }]);

		responseBody = "<html><body><p>No structured data</p></body></html>";
		await expect(client.getPriceTable()).rejects.toThrow(/html-table/i);
	});

	it("emits conditional HTML extraction only for htmlSource specs in sdk-py, mcp-ts, and mcp-py", () => {
		const jsonSpec = makePetStoreSpec();
		const jsonPyDir = join(makeTempDir(), "json-sdk-py");
		const jsonMcpTsDir = join(makeTempDir(), "json-mcp-ts");
		const jsonMcpPyDir = join(makeTempDir(), "json-mcp-py");
		compileSpec(jsonSpec, "sdk-py", { outputDir: jsonPyDir });
		compileSpec(jsonSpec, "mcp-ts", { outputDir: jsonMcpTsDir });
		compileSpec(jsonSpec, "mcp-py", { outputDir: jsonMcpPyDir });

		expect(
			readFileSync(join(jsonPyDir, "petstore_api/client.py"), "utf8"),
		).not.toContain("_extract_html_block");
		expect(
			readFileSync(join(jsonMcpTsDir, "src/server.ts"), "utf8"),
		).not.toContain("extractHtmlBlock");
		expect(readFileSync(join(jsonMcpPyDir, "server.py"), "utf8")).not.toContain(
			"_extract_html_block",
		);

		const htmlSpec: GraftSpec = {
			...jsonSpec,
			specId: "html-api",
			name: "html-api",
			source: {
				kind: "html-extract",
				locator: "https://shop.example.com/list",
				contentHash: "sha256:0123456789abcdef0123456789abcdef",
			},
			operations: [
				{
					opId: "getJsonLd",
					resource: "item",
					action: "get",
					summary: "Get JSON-LD items",
					description: "Extract JSON-LD structured items from the HTML page.",
					method: "GET",
					pathTemplate: "/list",
					params: [],
					extraction: {
						rootPointer: "/itemListElement",
						compactFields: ["name"],
						htmlSource: { kind: "json-ld", selectorIndex: 0 },
					},
					annotations: {
						readOnlyHint: true,
						destructiveHint: false,
						idempotentHint: true,
						openWorldHint: true,
					},
					examples: [],
				},
			],
		};

		const htmlPyDir = join(makeTempDir(), "html-sdk-py");
		const htmlMcpTsDir = join(makeTempDir(), "html-mcp-ts");
		const htmlMcpPyDir = join(makeTempDir(), "html-mcp-py");
		compileSpec(htmlSpec, "sdk-py", { outputDir: htmlPyDir });
		compileSpec(htmlSpec, "mcp-ts", { outputDir: htmlMcpTsDir });
		compileSpec(htmlSpec, "mcp-py", { outputDir: htmlMcpPyDir });

		const pyClient = readFileSync(
			join(htmlPyDir, "html_api/client.py"),
			"utf8",
		);
		expect(pyClient).toContain("_extract_html_block");
		expect(pyClient).toContain("text/html,application/xhtml+xml");
		expect(pyClient).toContain("/itemListElement");

		const mcpTsServer = readFileSync(
			join(htmlMcpTsDir, "src/server.ts"),
			"utf8",
		);
		expect(mcpTsServer).toContain("extractHtmlBlock");
		expect(mcpTsServer).toContain("text/html,application/xhtml+xml");
		expect(mcpTsServer).toContain("/itemListElement");

		const mcpPyServer = readFileSync(join(htmlMcpPyDir, "server.py"), "utf8");
		expect(mcpPyServer).toContain("_extract_html_block");
		expect(mcpPyServer).toContain("text/html,application/xhtml+xml");
		expect(mcpPyServer).toContain("/itemListElement");
	});

	it("emits routing-aware SKILL.md with USE FOR, DO NOT USE FOR, and OperationSpec warnings", () => {
		const spec = makePetStoreSpec();
		const warningMsg =
			"Header 'x-signature' appears to be a dynamic signing/nonce field; omitted from static defaults.";
		const firstOp = spec.operations[0];
		if (firstOp) {
			firstOp.warnings = [warningMsg, "Line one\n## Injected Heading"];
		}

		const outDir = join(makeTempDir(), "sdk-ts-skill");
		compileSpec(spec, "sdk-ts", { outputDir: outDir });
		const skillMd = readFileSync(join(outDir, "SKILL.md"), "utf8");
		expect(skillMd).toContain("USE FOR:");
		expect(skillMd).toContain("DO NOT USE FOR:");
		expect(skillMd).toContain("## Warnings");
		expect(skillMd).toContain(`\`listPets\`: ${warningMsg}`);
		expect(skillMd).toContain("`listPets`: Line one ## Injected Heading");
	});

	it("compiles 50-operation spec in meta mode for mcp-ts and mcp-py with 3 BM25 tools scoring >= 95", async () => {
		const now = "2026-12-14T00:00:00.000Z";
		const largeSpec: GraftSpec = {
			schemaVersion: "1.0.0",
			specId: "large-enterprise-api",
			name: "large-enterprise-api",
			title: "Large Enterprise API",
			description: "Fifty enterprise operations across resources.",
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
			operations: Array.from({ length: 50 }, (_, idx) => ({
				opId: `getResource${idx}`,
				resource: `resource_${idx}`,
				action: "get",
				summary: `Get resource ${idx}`,
				description: `Fetch enterprise record for resource ${idx} by identifier.`,
				method: "GET" as const,
				pathTemplate: `/resources/${idx}/{id}`,
				params: [
					{
						name: "id",
						location: "path" as const,
						required: true,
						description: "Unique resource identifier.",
						schema: { type: "string" },
					},
				],
				extraction: { rootPointer: "", compactFields: ["id"] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			})),
			toolGroups: [],
		};

		const tsOut = join(makeTempDir(), "mcp-ts-meta-50");
		const tsManifest = compileSpec(largeSpec, "mcp-ts", {
			outputDir: tsOut,
			mode: "meta",
			minScore: 95,
		});
		expect(tsManifest.mode).toBe("meta");
		expect(tsManifest.toolCount).toBe(3);
		expect(tsManifest.gradeScore).toBeGreaterThanOrEqual(95);

		const tsTools = await loadToolsFromTarget(tsOut);
		expect(tsTools.map((t) => t.name)).toEqual([
			"search_operations",
			"inspect_operation",
			"call_operation",
		]);
		const tsGrade = gradeTools(tsTools, { target: tsOut, minScore: 95 });
		expect(tsGrade.letterGrade).toBe("A+");
		const tsServerSrc = readFileSync(join(tsOut, "src/server.ts"), "utf8");
		expect(tsServerSrc).toContain("1.5");
		expect(tsServerSrc).toContain("0.75");
		expect(tsServerSrc).toContain("emptyReason");

		const pyOut = join(makeTempDir(), "mcp-py-meta-50");
		const pyManifest = compileSpec(largeSpec, "mcp-py", {
			outputDir: pyOut,
			mode: "meta",
			minScore: 95,
		});
		expect(pyManifest.mode).toBe("meta");
		expect(pyManifest.toolCount).toBe(3);
		expect(pyManifest.gradeScore).toBeGreaterThanOrEqual(95);

		const pyTools = await loadToolsFromTarget(pyOut);
		expect(pyTools.map((t) => t.name)).toEqual([
			"search_operations",
			"inspect_operation",
			"call_operation",
		]);
		const pyServerSrc = readFileSync(join(pyOut, "server.py"), "utf8");
		expect(pyServerSrc).toContain("1.5");
		expect(pyServerSrc).toContain("0.75");
		expect(pyServerSrc).toContain("emptyReason");

		// Static mode default explicitly recorded on mcp-ts / mcp-py
		const staticTs = compileSpec(makePetStoreSpec(), "mcp-ts", {
			outputDir: join(makeTempDir(), "mcp-ts-static-mode"),
		});
		expect(staticTs.mode).toBe("static");
		const staticPy = compileSpec(makePetStoreSpec(), "mcp-py", {
			outputDir: join(makeTempDir(), "mcp-py-static-mode"),
		});
		expect(staticPy.mode).toBe("static");
	});

	it("installs MCP config idempotently across all 8 clients including TOML-safe codex", () => {
		expect(SupportedClientSchema.options).toEqual([
			"claude-code",
			"claude-desktop",
			"cursor",
			"vscode",
			"gemini-cli",
			"codex",
			"windsurf",
			"cline",
		]);

		const home = makeTempDir("apigraft-8clients-");
		// JSON clients: gemini-cli, windsurf, cline (default paths via homeDir)
		for (const client of ["gemini-cli", "windsurf", "cline"] as const) {
			const first = installMcpClientConfig({
				client,
				serverName: "petstore",
				command: "node",
				args: ["dist/server.js"],
				env: { API_REF: "pet_ref" },
				homeDir: home,
				platform: "linux",
			});
			expect(first.changed).toBe(true);
			expect(first.backupPath).toBeNull();
			expect(existsSync(first.configPath)).toBe(true);

			// Inject unrelated top-level key and verify preservation + .bak + idempotency
			const existing = JSON.parse(
				readFileSync(first.configPath, "utf8"),
			) as Record<string, unknown>;
			existing.theme = "dark";
			writeFileSync(
				first.configPath,
				JSON.stringify(existing, null, 2),
				"utf8",
			);

			const repeat = installMcpClientConfig({
				client,
				serverName: "petstore",
				command: "node",
				args: ["dist/server.js"],
				env: { API_REF: "pet_ref" },
				homeDir: home,
				platform: "linux",
			});
			expect(repeat.changed).toBe(false);
			expect(repeat.backupPath).toBeNull();

			const updated = installMcpClientConfig({
				client,
				serverName: "petstore",
				command: "node",
				args: ["dist/server-v2.js"],
				env: { API_REF: "pet_ref" },
				homeDir: home,
				platform: "linux",
			});
			expect(updated.changed).toBe(true);
			expect(updated.backupPath).toBe(`${first.configPath}.bak`);
			expect(existsSync(`${first.configPath}.bak`)).toBe(true);
			const parsedUpdated = JSON.parse(
				readFileSync(first.configPath, "utf8"),
			) as Record<string, unknown>;
			expect(parsedUpdated.theme).toBe("dark");
		}

		// Codex TOML client
		const codexPath = join(home, ".codex", "config.toml");
		const initialToml = [
			"# User global codex config",
			'model = "gpt-5"',
			"",
			"[mcp_servers.other]",
			'command = "python"',
			'args = ["other.py"]',
			"",
		].join("\n");
		installMcpClientConfig({
			client: "codex",
			serverName: "other",
			command: "python",
			args: ["other.py"],
			homeDir: home,
		});
		writeFileSync(codexPath, initialToml, "utf8");

		const codexCreate = installMcpClientConfig({
			client: "codex",
			serverName: "petstore",
			command: "node",
			args: ["dist/server.js"],
			env: { API_TOKEN: "env_ref", EXTRA_FLAG: "1" },
			homeDir: home,
		});
		expect(codexCreate.changed).toBe(true);
		expect(codexCreate.configPath).toBe(codexPath);
		expect(codexCreate.backupPath).toBe(`${codexPath}.bak`);
		expect(existsSync(`${codexPath}.bak`)).toBe(true);

		const afterCreate = readFileSync(codexPath, "utf8");
		expect(afterCreate).toContain("# User global codex config");
		expect(afterCreate).toContain('model = "gpt-5"');
		expect(afterCreate).toContain("[mcp_servers.other]");
		expect(afterCreate).toContain("[mcp_servers.petstore]");
		expect(afterCreate).toContain('command = "node"');
		expect(afterCreate).toContain('args = ["dist/server.js"]');
		expect(afterCreate).toContain("[mcp_servers.petstore.env]");
		expect(afterCreate).toContain('API_TOKEN = "env_ref"');

		// Idempotent repeat with reversed env key order
		const codexRepeat = installMcpClientConfig({
			client: "codex",
			serverName: "petstore",
			command: "node",
			args: ["dist/server.js"],
			env: { EXTRA_FLAG: "1", API_TOKEN: "env_ref" },
			homeDir: home,
		});
		expect(codexRepeat.changed).toBe(false);
		expect(codexRepeat.backupPath).toBeNull();

		// Update args replaces section cleanly without duplicating table header
		// and preserves trailing [[array_of_tables]] sections
		writeFileSync(
			codexPath,
			`${afterCreate.trimEnd()}\n\n[[projects]]\npath = "/workspace/demo"\n`,
			"utf8",
		);
		const codexUpdate = installMcpClientConfig({
			client: "codex",
			serverName: "petstore",
			command: "node",
			args: ["dist/server-v2.js"],
			env: { API_TOKEN: "env_ref", EXTRA_FLAG: "1" },
			homeDir: home,
		});
		expect(codexUpdate.changed).toBe(true);
		const afterUpdate = readFileSync(codexPath, "utf8");
		expect(afterUpdate.match(/\[mcp_servers\.petstore\]/g)?.length).toBe(1);
		expect(afterUpdate).toContain('args = ["dist/server-v2.js"]');
		expect(afterUpdate).toContain("[mcp_servers.other]");
		expect(afterUpdate).toContain("[[projects]]");
		expect(afterUpdate).toContain('path = "/workspace/demo"');

		// Injection & invalid key rejections
		expect(() =>
			installMcpClientConfig({
				client: "codex",
				serverName: "bad]\n[evil",
				command: "node",
				configPath: codexPath,
			}),
		).toThrow(/Invalid serverName/i);
		expect(() =>
			installMcpClientConfig({
				client: "codex",
				serverName: "petstore",
				command: "node",
				env: { "BAD-KEY": "1" },
				configPath: codexPath,
			}),
		).toThrow(/Invalid env key/i);
		expect(() =>
			installMcpClientConfig({
				client: "codex",
				serverName: "petstore",
				command: "node\n[evil]",
				configPath: codexPath,
			}),
		).toThrow(/control character/i);
	});

	it("exports secret-free OpenAPI 3.1.0 JSON/YAML and round-trips cleanly through ingestOpenApi", () => {
		const spec = makePetStoreSpec();
		const outDir = makeTempDir("apigraft-export-");
		const jsonOut = join(outDir, "openapi.json");
		const yamlOut = join(outDir, "openapi.yaml");

		const jsonRes = exportOpenApiDocument(spec, {
			format: "json",
			outPath: jsonOut,
		});
		expect(jsonRes.outPath).toBe(jsonOut);
		expect(existsSync(jsonOut)).toBe(true);
		const parsedDoc = JSON.parse(jsonRes.content) as {
			openapi: string;
			servers: Array<{ url: string }>;
			paths: Record<string, Record<string, unknown>>;
			components?: { securitySchemes?: Record<string, unknown> };
		};
		expect(parsedDoc.openapi).toBe("3.1.0");
		expect(parsedDoc.servers[0]?.url).toBe("https://petstore.example.com");
		expect(parsedDoc.paths["/pets"]?.get).toBeDefined();
		expect(parsedDoc.paths["/pets/{petId}"]?.get).toBeDefined();
		expect(parsedDoc.paths["/pets/{petId}"]?.delete).toBeDefined();
		expect(parsedDoc.paths["/catalog/search"]?.get).toBeDefined();
		expect(parsedDoc.components?.securitySchemes?.petstore_token).toBeDefined();

		const yamlRes = exportOpenApiDocument(spec, {
			format: "yaml",
			outPath: yamlOut,
		});
		expect(existsSync(yamlOut)).toBe(true);
		expect(yamlRes.content).toContain("openapi: 3.1.0");

		// Round-trip both JSON and YAML through ingestOpenApi
		const reingestedJson = ingestOpenApi(jsonRes.content, {
			specId: "roundtrip-json",
		});
		const reingestedYaml = ingestOpenApi(yamlRes.content, {
			specId: "roundtrip-yaml",
		});
		expect(reingestedJson.operations.length).toBe(spec.operations.length);
		expect(reingestedYaml.operations.length).toBe(spec.operations.length);
		expect(
			reingestedJson.operations
				.map((o) => `${o.method}:${o.pathTemplate}`)
				.sort(),
		).toEqual(
			spec.operations.map((o) => `${o.method}:${o.pathTemplate}`).sort(),
		);
		expect(
			reingestedYaml.operations
				.map((o) => `${o.method}:${o.pathTemplate}`)
				.sort(),
		).toEqual(
			spec.operations.map((o) => `${o.method}:${o.pathTemplate}`).sort(),
		);

		// Reject raw secrets
		const leakySpec: GraftSpec = {
			...spec,
			description: "Leaky sk-1234567890abcdef1234567890abcdef",
		};
		expect(() => exportOpenApiDocument(leakySpec, { format: "json" })).toThrow(
			/secret/i,
		);
	});

	it("emits strict tsc-clean mcp-ts src/server.ts across static, htmlSource, and meta modes without bare catch {}", () => {
		const tmpRoot = join(process.cwd(), ".tmp");
		mkdirSync(tmpRoot, { recursive: true });
		const workRoot = mkdtempSync(join(tmpRoot, "mcp-ts-tsc-"));
		tempDirs.push(workRoot);

		const jsonSpec = makePetStoreSpec();
		const baseOp = jsonSpec.operations[0];
		if (!baseOp)
			throw new Error("Expected base operation in makePetStoreSpec()");
		const htmlSpec: GraftSpec = {
			...jsonSpec,
			specId: "html-mcp-check",
			source: {
				kind: "html-extract",
				locator: "https://petstore.example.com/pets",
				contentHash: "sha256:0123456789abcdef",
			},
			operations: [
				{
					...baseOp,
					extraction: {
						rootPointer: "/pets",
						compactFields: ["id", "name"],
						htmlSource: { kind: "next-data", selectorIndex: 0 },
					},
				},
			],
		};

		const variants: Array<{
			name: string;
			spec: GraftSpec;
			mode: "static" | "meta";
		}> = [
			{ name: "static-json", spec: jsonSpec, mode: "static" },
			{ name: "static-html", spec: htmlSpec, mode: "static" },
			{ name: "meta-json", spec: jsonSpec, mode: "meta" },
		];

		for (const variant of variants) {
			const outDir = join(workRoot, variant.name);
			compileSpec(variant.spec, "mcp-ts", {
				outputDir: outDir,
				mode: variant.mode,
			});
			const serverPath = join(outDir, "src/server.ts");
			const serverSource = readFileSync(serverPath, "utf8");
			expect(serverSource).not.toMatch(/catch\s*\{\s*\}/);

			execFileSync(
				process.execPath,
				[
					join(process.cwd(), "node_modules/typescript/bin/tsc"),
					"--noEmit",
					"--strict",
					"--target",
					"ES2023",
					"--module",
					"NodeNext",
					"--moduleResolution",
					"NodeNext",
					"--skipLibCheck",
					serverPath,
				],
				{ encoding: "utf8" },
			);
		}
	}, 15_000);
});
