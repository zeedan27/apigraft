import { describe, expect, it } from "vitest";
import { runCli } from "../src/cli-commands.js";
import { generateSkillMd } from "../src/compile/sdk-ts.js";
import type { GraftSpec } from "../src/contracts/graft-spec.js";
import { gradeTools } from "../src/grade/rules.js";
import { graftSpecToMcpTools } from "../src/grade/target.js";
import { BUILTIN_MCP_TOOLS } from "../src/server/mcp-server.js";

function captureIo() {
	let out = "";
	let err = "";
	return {
		io: {
			stdout: (s: string) => {
				out += `${s}\n`;
			},
			stderr: (s: string) => {
				err += `${s}\n`;
			},
		},
		getOut: () => out,
		getErr: () => err,
	};
}

function makeSampleSpec(): GraftSpec {
	const now = "2026-12-10T00:00:00.000Z";
	return {
		schemaVersion: "1.0.0",
		specId: "billing-api",
		name: "billing-api",
		title: "Billing API",
		description: "Manage invoices and customer balances.",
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
		auth: { kind: "bearer", authRef: "billing-token" },
		operations: [
			{
				opId: "listInvoices",
				resource: "invoice",
				action: "list",
				summary: "List invoices",
				description: "List all invoices for the workspace.",
				method: "GET",
				pathTemplate: "/invoices",
				params: [],
				extraction: { rootPointer: "", compactFields: ["id", "total"] },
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

describe("Phase 4 Polish: CLI Ergonomics, SKILL.md & MCP Self-Grade", () => {
	it("rejects invalid CLI flags with exit code 2, VALIDATION_ERROR, and actionable nextStep in plain and --json modes", async () => {
		const cases: string[][] = [
			["diff", "missing", "--from", "abc", "--to", "2"],
			["call", "missing", "op", "--max-tier", "9"],
			["grade", "missing.json", "--format", "xml"],
			["mcp", "--transport", "ws"],
			["learn", "/nonexistent-phase4-capture.har"],
			["compile", "missing", "--target", "rust", "--out", "./tmp-out"],
			[
				"compile",
				"missing",
				"--target",
				"mcp-ts",
				"--mode",
				"bogus",
				"--out",
				"./tmp-out",
			],
		];

		for (const args of cases) {
			const plain = captureIo();
			const plainCode = await runCli(["node", "apigraft", ...args], plain.io);
			expect(plainCode).toBe(2);
			expect(plain.getErr()).toContain("[VALIDATION_ERROR]");
			expect(plain.getErr()).toContain("Next step:");

			const json = captureIo();
			const jsonCode = await runCli(
				["node", "apigraft", ...args, "--json"],
				json.io,
			);
			expect(jsonCode).toBe(2);
			const parsed = JSON.parse(json.getErr()) as {
				ok: boolean;
				code: string;
				nextStep: string;
			};
			expect(parsed.ok).toBe(false);
			expect(parsed.code).toBe("VALIDATION_ERROR");
			expect(parsed.nextStep.length).toBeGreaterThan(0);
		}
	});

	it("emits structured JSON VALIDATION_ERROR on CommanderError when --json is passed", async () => {
		const cap = captureIo();
		const code = await runCli(
			["node", "apigraft", "diff", "notes-api", "--json"],
			cap.io,
		);
		expect(code).toBe(2);
		const parsed = JSON.parse(cap.getErr()) as {
			ok: boolean;
			code: string;
			message: string;
			retryable: boolean;
			nextStep: string;
		};
		expect(parsed.ok).toBe(false);
		expect(parsed.code).toBe("VALIDATION_ERROR");
		expect(parsed.retryable).toBe(false);
		expect(parsed.message.length).toBeGreaterThan(0);
		expect(parsed.nextStep).toContain("--help");
	});

	it("includes quick-start examples and exit-code legend in root --help", async () => {
		const cap = captureIo();
		const code = await runCli(["node", "apigraft", "--help"], cap.io);
		expect(code).toBe(0);
		const help = cap.getOut();
		expect(help).toContain("Quick Start:");
		expect(help).toContain("apigraft ingest");
		expect(help).toContain("Exit Codes:");
		expect(help).toContain("Breaking contract diff detected");
	});

	it("generates SKILL.md with clean YAML frontmatter and target-specific quick-start guidance", () => {
		const spec = makeSampleSpec();
		const tools = graftSpecToMcpTools(spec);

		const tsSdk = generateSkillMd(spec, "sdk-ts", []);
		expect(tsSdk.startsWith("---\nname: billing-api\n")).toBe(true);
		expect(tsSdk).toContain("## Quick Start");
		expect(tsSdk).toContain("BillingApiClient");

		const pySdk = generateSkillMd(spec, "sdk-py", []);
		expect(pySdk.startsWith("---\nname: billing-api\n")).toBe(true);
		expect(pySdk).toContain("from client import BillingApiClient");

		const tsMcp = generateSkillMd(spec, "mcp-ts", tools);
		expect(tsMcp.startsWith("---\nname: billing-api\n")).toBe(true);
		expect(tsMcp).toContain("node dist/server.js");

		const pyMcp = generateSkillMd(spec, "mcp-py", tools);
		expect(pyMcp.startsWith("---\nname: billing-api\n")).toBe(true);
		expect(pyMcp).toContain("uv run python server.py");
	});

	it("achieves 100/100 (A+) with zero findings on built-in MCP self-grade", () => {
		const report = gradeTools(BUILTIN_MCP_TOOLS, {
			target: "apigraft-mcp",
			minScore: 90,
		});
		expect(report.score).toBe(100);
		expect(report.letterGrade).toBe("A+");
		expect(report.findings).toHaveLength(0);
	});

	it("documents --channel on capture and heal --help and rejects empty --channel with VALIDATION_ERROR", async () => {
		const captureHelp = captureIo();
		const captureCode = await runCli(
			["node", "apigraft", "capture", "--help"],
			captureHelp.io,
		);
		expect(captureCode).toBe(0);
		expect(captureHelp.getOut()).toContain("--channel <channel>");

		const healHelp = captureIo();
		const healCode = await runCli(
			["node", "apigraft", "heal", "--help"],
			healHelp.io,
		);
		expect(healCode).toBe(0);
		expect(healHelp.getOut()).toContain("--channel <channel>");

		const plain = captureIo();
		const plainCode = await runCli(
			[
				"node",
				"apigraft",
				"capture",
				"https://example.com",
				"--channel",
				"   ",
			],
			plain.io,
		);
		expect(plainCode).toBe(2);
		expect(plain.getErr()).toContain("[VALIDATION_ERROR]");

		const json = captureIo();
		const jsonCode = await runCli(
			[
				"node",
				"apigraft",
				"capture",
				"https://example.com",
				"--channel",
				"   ",
				"--json",
			],
			json.io,
		);
		expect(jsonCode).toBe(2);
		const parsed = JSON.parse(json.getErr()) as {
			ok: boolean;
			code: string;
		};
		expect(parsed.ok).toBe(false);
		expect(parsed.code).toBe("VALIDATION_ERROR");

		const healEmpty = captureIo();
		const healEmptyCode = await runCli(
			["node", "apigraft", "heal", "missing", "op", "--channel", "   "],
			healEmpty.io,
		);
		expect(healEmptyCode).toBe(2);
		expect(healEmpty.getErr()).toContain("[VALIDATION_ERROR]");
	});
});
