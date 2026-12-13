import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { runCli } from "../src/cli-commands.js";
import {
	ApigraftError,
	GradeReportSchema,
	SpecDiffReportSchema,
} from "../src/contracts/envelopes.js";
import type { GraftSpec } from "../src/contracts/graft-spec.js";
import { assertNoBreakingDiff, diffSpecs } from "../src/diff/index.js";
import {
	formatGradeJson,
	formatGradeMarkdown,
	formatGradeShieldsJson,
	formatGradeSvgBadge,
} from "../src/grade/formatters.js";
import { gradeTools, type McpToolDefinition } from "../src/grade/rules.js";
import { loadToolsFromTarget } from "../src/grade/target.js";

const tempDirs: string[] = [];
const servers: Server[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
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

function goodTool(
	overrides: Partial<McpToolDefinition> = {},
): McpToolDefinition {
	return {
		name: "list_items",
		description:
			"List paginated items from the catalog with optional status filter.",
		inputSchema: {
			type: "object",
			properties: {
				status: {
					type: "string",
					description: "Filter items by lifecycle status.",
					enum: ["open", "closed"],
				},
			},
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: true,
		},
		...overrides,
	};
}

function makeSpec(rev: number, ops: GraftSpec["operations"]): GraftSpec {
	const now = new Date().toISOString();
	return {
		schemaVersion: "1.0.0",
		specId: "diff-api",
		name: "Diff API",
		title: "Diff API",
		description: "API for contract diffing tests.",
		version: "1.0.0",
		revision: rev,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "brief",
			locator: "brief.yaml",
			contentHash: "sha256:0123456789abcdef0123456789abcdef",
		},
		baseUrl: "https://api.example.com",
		auth: { kind: "none", authRef: null },
		operations: ops,
		toolGroups: [],
	};
}

describe("Slice 6: 16-Rule MCP Grader & Contract Drift Differ", () => {
	it("scores a clean toolset 100 (A+) and enforces minScore", () => {
		const report = gradeTools([goodTool()], {
			target: "clean.json",
			minScore: 90,
		});
		expect(() => GradeReportSchema.parse(report)).not.toThrow();
		expect(report.score).toBe(100);
		expect(report.letterGrade).toBe("A+");
		expect(report.passedMinScore).toBe(true);
		expect(report.findings).toEqual([]);
	});

	it("triggers all 16 deterministic grader rules G01-G16 accurately", () => {
		// G01 (>20 tools), G02 (>4000 tokens)
		const manyTools: McpToolDefinition[] = Array.from({ length: 22 }, (_, i) =>
			goodTool({
				name: `get_record_${i}`,
				description: `${"Detailed documentation ".repeat(35)} ${i}`, // >400 chars triggers G05 too, and large total tokens G02
			}),
		);
		const bigReport = gradeTools(manyTools, { target: "many" });
		const bigRules = bigReport.findings.map((f) => f.ruleId);
		expect(bigRules).toContain("G01");
		expect(bigRules).toContain("G02");
		expect(bigRules).toContain("G05");

		// G03, G04, G06, G07, G08, G09, G10, G11, G12, G13, G14, G15, G16
		const badTools: McpToolDefinition[] = [
			{
				name: "Bad-Name",
				description: "", // G03
				inputSchema: { type: "string" } as unknown as Record<string, unknown>, // G15
			},
			{
				name: "get_user",
				description: "Too short", // G04
				inputSchema: {
					type: "object",
					properties: {
						filter: { type: "object" }, // G06 (no desc), G08 (opaque object)
						mode: { description: "Select mode: one of fast|slow" }, // G07 (no type), G14 (prose enum)
					},
				},
				annotations: { readOnlyHint: false }, // G12
			},
			{
				name: "delete_user",
				description:
					"Delete a user using Bearer sk-1234567890abcdef1234567890.", // G16
				inputSchema: {
					type: "object",
					properties: {
						id: { type: "string", description: "User ID" },
					},
				},
				annotations: { destructiveHint: false }, // G11
			},
			goodTool({ name: "create_user" }), // 3rd *_user tool -> G10 CRUD sprawl
			goodTool({
				name: "list_items_copy",
				description:
					"List paginated items from the catalog with optional status filter.",
			}),
			goodTool({
				name: "list_items_dup",
				description:
					"List paginated items from the catalog with optional status filter.",
			}), // G13 near-duplicate
		];

		const badReport = gradeTools(badTools, {
			target: "bad.json",
			minScore: 90,
		});
		const rules = new Set(badReport.findings.map((f) => f.ruleId));
		for (const expected of [
			"G03",
			"G04",
			"G06",
			"G07",
			"G08",
			"G09",
			"G10",
			"G11",
			"G12",
			"G13",
			"G14",
			"G15",
			"G16",
		] as const) {
			expect(rules.has(expected)).toBe(true);
		}
		expect(badReport.passedMinScore).toBe(false);
	});

	it("formats grade reports as JSON, Markdown, XML-escaped SVG badge, and Shields JSON", () => {
		const report = gradeTools([goodTool()], { target: "<unsafe>&target" });
		const jsonOut = JSON.parse(formatGradeJson(report));
		expect(jsonOut.score).toBe(100);

		const mdOut = formatGradeMarkdown(report);
		expect(mdOut).toContain("100/100");
		expect(mdOut).toContain("A+");

		const svgOut = formatGradeSvgBadge(report);
		expect(svgOut).toContain("<svg");
		expect(svgOut).toContain("100/100 (A+)");

		const shieldsOut = JSON.parse(formatGradeShieldsJson(report));
		expect(shieldsOut).toEqual({
			schemaVersion: 1,
			label: "MCP Grade",
			message: "100/100 (A+)",
			color: "brightgreen",
		});
	});

	it("loads tools from tools.json, GraftSpec JSON (with CRUD grouping), directory, and SSRF-guarded HTTP", async () => {
		const dir = makeTempDir("apigraft-grade-target-");
		const toolsFile = join(dir, "tools.json");
		writeFileSync(toolsFile, JSON.stringify({ tools: [goodTool()] }));

		const loadedFromFile = await loadToolsFromTarget(toolsFile);
		expect(loadedFromFile).toHaveLength(1);
		expect(loadedFromFile[0]?.name).toBe("list_items");

		const loadedFromDir = await loadToolsFromTarget(dir);
		expect(loadedFromDir).toHaveLength(1);

		const specFile = join(dir, "spec.json");
		const spec = makeSpec(1, [
			{
				opId: "listPets",
				resource: "pet",
				action: "list",
				summary: "List pets",
				description: "List all pets in the store catalog.",
				method: "GET",
				pathTemplate: "/pets",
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
				opId: "createPet",
				resource: "pet",
				action: "create",
				summary: "Create pet",
				description: "Create a new pet record in the store.",
				method: "POST",
				pathTemplate: "/pets",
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
			{
				opId: "deletePet",
				resource: "pet",
				action: "delete",
				summary: "Delete pet",
				description: "Delete an existing pet record by ID.",
				method: "DELETE",
				pathTemplate: "/pets/{id}",
				params: [
					{
						name: "id",
						location: "path",
						required: true,
						description: "Pet identifier",
						schema: { type: "string" },
					},
				],
				extraction: { rootPointer: "", compactFields: [] },
				annotations: {
					readOnlyHint: false,
					destructiveHint: true,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
		]);
		spec.toolGroups = [
			{
				toolName: "manage_pet",
				resource: "pet",
				grouped: true,
				operationIds: ["listPets", "createPet", "deletePet"],
			},
		];
		writeFileSync(specFile, JSON.stringify(spec));
		const loadedFromSpec = await loadToolsFromTarget(specFile);
		expect(loadedFromSpec).toHaveLength(1);
		expect(loadedFromSpec[0]?.name).toBe("manage_pet");

		const server = createServer((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ tools: [goodTool()] }));
		});
		servers.push(server);
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", () => resolve()),
		);
		const address = server.address();
		const port = typeof address === "object" && address ? address.port : 0;
		const url = `http://127.0.0.1:${port}/tools.json`;

		await expect(loadToolsFromTarget(url)).rejects.toMatchObject({
			code: "SSRF_BLOCKED",
		});
		const loadedFromHttp = await loadToolsFromTarget(url, { allowLocal: true });
		expect(loadedFromHttp).toHaveLength(1);
	});

	it("diffs GraftSpec revisions into breaking/nonBreaking changes and enforces BREAKING_DIFF", () => {
		const v1 = makeSpec(1, [
			{
				opId: "getItem",
				resource: "item",
				action: "get",
				summary: "Get item",
				description: "Fetch an item by identifier.",
				method: "GET",
				pathTemplate: "/items/{id}",
				params: [
					{
						name: "id",
						location: "path",
						required: true,
						description: "Item ID",
						schema: { type: "string" },
					},
				],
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
				opId: "unchangedOp",
				resource: "health",
				action: "get",
				summary: "Health",
				description: "Check API health status.",
				method: "GET",
				pathTemplate: "/health",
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
		]);

		const v2 = makeSpec(2, [
			{
				opId: "getItem",
				resource: "item",
				action: "get",
				summary: "Get item",
				description: "Fetch an item by identifier.",
				method: "GET",
				pathTemplate: "/v2/items/{id}", // breaking path change
				params: [
					{
						name: "id",
						location: "path",
						required: true,
						description: "Item ID",
						schema: { type: "integer" }, // breaking type change
					},
					{
						name: "tenantId",
						location: "query",
						required: true, // breaking new required param
						description: "Tenant ID",
						schema: { type: "string" },
					},
				],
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
				opId: "unchangedOp",
				resource: "health",
				action: "get",
				summary: "Health",
				description: "Check API health status.",
				method: "GET",
				pathTemplate: "/health",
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
				opId: "addItem",
				resource: "item",
				action: "create",
				summary: "Add item",
				description: "Create a new item in catalog.",
				method: "POST",
				pathTemplate: "/v2/items",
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
		]);

		const report = diffSpecs(v1, v2);
		expect(() => SpecDiffReportSchema.parse(report)).not.toThrow();
		expect(report.fromRevision).toBe(1);
		expect(report.toRevision).toBe(2);
		expect(report.unchangedCount).toBe(1);
		expect(report.breaking.length).toBeGreaterThanOrEqual(3);
		expect(report.nonBreaking).toEqual([
			{
				opId: "addItem",
				change: "op_added",
				detail: "Added POST /v2/items",
			},
		]);

		expect(() => assertNoBreakingDiff(report)).toThrowError(ApigraftError);
		try {
			assertNoBreakingDiff(report);
		} catch (err) {
			expect((err as ApigraftError).code).toBe("BREAKING_DIFF");
			expect((err as ApigraftError).exitCode).toBe(3);
		}
	});

	it("catches nested G16 secrets, param location/summary diffs, and stdio/non-JSON target errors", async () => {
		const nestedSecretTool: McpToolDefinition = goodTool({
			name: "create_token",
			inputSchema: {
				type: "object",
				properties: {
					body: {
						type: "object",
						description: "Payload",
						properties: {
							apiKey: {
								type: "string",
								description: "API key",
								default: "sk-1234567890abcdef1234567890",
							},
						},
					},
				},
			},
			annotations: { readOnlyHint: false },
		});
		const nestedGrade = gradeTools([nestedSecretTool], { target: "nested" });
		expect(nestedGrade.findings.some((f) => f.ruleId === "G16")).toBe(true);

		const a = makeSpec(1, [
			{
				opId: "checkOp",
				resource: "item",
				action: "get",
				summary: "Old summary",
				description: "Old description text here.",
				method: "GET",
				pathTemplate: "/items",
				params: [
					{
						name: "trace",
						location: "query",
						required: false,
						description: "Trace ID",
						schema: { type: "string" },
					},
				],
				extraction: { rootPointer: "", compactFields: [] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [],
			},
		]);
		const firstOpA = a.operations[0];
		const firstParamA = firstOpA?.params[0];
		if (!firstOpA || !firstParamA) {
			throw new Error("Expected operation and param in test fixture");
		}
		const b = makeSpec(2, [
			{
				...firstOpA,
				summary: "New summary",
				description: "New description text here.",
				params: [
					{
						...firstParamA,
						location: "header",
					},
				],
			},
		]);
		const locDiff = diffSpecs(a, b);
		expect(locDiff.breaking.map((x) => x.change)).toContain(
			"param_location_changed",
		);
		expect(locDiff.nonBreaking.map((x) => x.change)).toEqual([
			"summary_updated",
			"description_updated",
		]);

		const validStdioScript = `
process.stdin.setEncoding("utf8");
let buf = "";
process.stdin.on("data", (c) => {
  buf += c;
  for (const line of buf.split("\\n")) {
    if (!line.trim()) continue;
    const msg = JSON.parse(line);
    if (msg.id === 2) {
      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "ping_api", description: "Ping the remote API health endpoint." }] } }) + "\\n");
    }
  }
});
`;
		const stdioTools = await loadToolsFromTarget("stdio", {
			stdioCommand: [process.execPath, "-e", validStdioScript],
			timeoutMs: 3_000,
		});
		expect(stdioTools[0]?.name).toBe("ping_api");

		const badStdioScript = `
process.stdin.on("data", () => {
  process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 2, result: {} }) + "\\n");
});
`;
		await expect(
			loadToolsFromTarget("stdio", {
				stdioCommand: [process.execPath, "-e", badStdioScript],
				timeoutMs: 3_000,
			}),
		).rejects.toMatchObject({ code: "VALIDATION_ERROR" });
	});

	it("grades a live stdio MCP server via CLI grade --stdio and rejects missing target+stdio", async () => {
		const dir = makeTempDir("apigraft-stdio-");
		const scriptPath = join(dir, "stdio-mcp.cjs");
		writeFileSync(
			scriptPath,
			[
				'process.stdin.setEncoding("utf8");',
				'let buf = "";',
				'process.stdin.on("data", (c) => {',
				"  buf += c;",
				'  for (const line of buf.split("\\n")) {',
				"    if (!line.trim()) continue;",
				"    const msg = JSON.parse(line);",
				"    if (msg.id === 2) {",
				'      process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id: 2, result: { tools: [{ name: "ping_api", description: "Ping the remote API health endpoint.", inputSchema: { type: "object", properties: {} }, annotations: { readOnlyHint: true } }] } }) + "\\n");',
				"      process.exit(0);",
				"    }",
				"  }",
				"});",
			].join("\n"),
			"utf8",
		);

		let out = "";
		const code = await runCli(
			[
				"node",
				"apigraft",
				"grade",
				"--stdio",
				process.execPath,
				"--stdio-arg",
				scriptPath,
				"--format",
				"json",
			],
			{
				stdout: (s) => {
					out += s;
				},
				stderr: () => {},
			},
		);
		expect(code).toBe(0);
		const report = JSON.parse(out) as { toolCount: number; score: number };
		expect(report.toolCount).toBe(1);
		expect(report.score).toBeGreaterThanOrEqual(90);

		let missingErr = "";
		const missingCode = await runCli(["node", "apigraft", "grade", "--json"], {
			stdout: () => {},
			stderr: (s) => {
				missingErr += s;
			},
		});
		expect(missingCode).toBe(2);
		expect(JSON.parse(missingErr).code).toBe("VALIDATION_ERROR");

		let orphanArgErr = "";
		const orphanArgCode = await runCli(
			["node", "apigraft", "grade", "--stdio-arg", "foo", "--json"],
			{
				stdout: () => {},
				stderr: (s) => {
					orphanArgErr += s;
				},
			},
		);
		expect(orphanArgCode).toBe(2);
		expect(JSON.parse(orphanArgErr).code).toBe("VALIDATION_ERROR");
	});
});
