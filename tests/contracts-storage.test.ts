import {
	mkdirSync,
	mkdtempSync,
	rmSync,
	symlinkSync,
	writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { z } from "zod";
import {
	ApigraftError,
	CallEnvelopeSchema,
	CompileManifestSchema,
	EvalCaseSchema,
	EvalReportSchema,
	exitCodeForError,
	GradeReportSchema,
	OperationSearchReportSchema,
	SpecDiffReportSchema,
	VaultEnvelopeSchema,
} from "../src/contracts/envelopes.js";
import {
	type GraftSpec,
	GraftSpecSchema,
} from "../src/contracts/graft-spec.js";
import { assertSafePath, resolveStateRoot } from "../src/storage/paths.js";
import { SpecStore } from "../src/storage/spec-store.js";

function makeValidSpec(overrides: Partial<GraftSpec> = {}): GraftSpec {
	return {
		schemaVersion: "1.0.0",
		specId: "pet-store",
		name: "pet-store",
		title: "Pet Store API",
		description: "Manage pets and inventory items safely.",
		version: "1.0.0",
		revision: 1,
		createdAt: "2026-12-10T00:00:00.000Z",
		updatedAt: "2026-12-10T00:00:00.000Z",
		source: {
			kind: "openapi",
			locator: "./openapi.yaml",
			contentHash: "sha256:0123456789abcdef",
		},
		baseUrl: "https://api.example.com",
		auth: {
			kind: "none",
			authRef: null,
		},
		operations: [
			{
				opId: "listPets",
				resource: "pet",
				action: "list",
				summary: "List all pets",
				description: "Fetch a paginated list of pets from the store.",
				method: "GET",
				pathTemplate: "/pets",
				params: [
					{
						name: "limit",
						location: "query",
						required: false,
						description: "Maximum items to return",
						schema: { type: "integer" },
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
						expectedShapeHash: "sha256:abcdef0123456789",
					},
				],
			},
		],
		toolGroups: [
			{
				toolName: "list_pets",
				resource: "pet",
				grouped: false,
				operationIds: ["listPets"],
			},
		],
		...overrides,
	};
}

describe("Slice 1: Canonical Contracts, Envelopes & Atomic SpecStore", () => {
	const tempDirs: string[] = [];

	function makeTempDir(): string {
		const dir = mkdtempSync(join(tmpdir(), "apigraft-s1-"));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) {
				rmSync(dir, { recursive: true, force: true });
			}
		}
	});

	it("validates GraftSpec v1.0.0 and derives JSON Schema from single Zod artifact", () => {
		const spec = makeValidSpec();
		const parsed = GraftSpecSchema.parse(spec);
		expect(parsed.specId).toBe("pet-store");
		expect(parsed.operations[0]?.opId).toBe("listPets");

		const jsonSchema = z.toJSONSchema(GraftSpecSchema);
		expect(jsonSchema).toMatchObject({
			type: "object",
			properties: expect.objectContaining({
				schemaVersion: expect.anything(),
				specId: expect.anything(),
				operations: expect.anything(),
			}),
		});
	});

	it("rejects invalid specId slugs, unknown schemaVersion, non-http baseUrl, invalid timestamps, and out-of-bounds descriptions", () => {
		expect(
			GraftSpecSchema.safeParse(makeValidSpec({ specId: "../bad" })).success,
		).toBe(false);
		expect(
			GraftSpecSchema.safeParse(
				makeValidSpec({ baseUrl: "file:///etc/passwd" }),
			).success,
		).toBe(false);
		expect(
			GraftSpecSchema.safeParse(makeValidSpec({ createdAt: "not-a-date" }))
				.success,
		).toBe(false);
		expect(
			GraftSpecSchema.safeParse({
				...makeValidSpec(),
				schemaVersion: "2.0.0",
			}).success,
		).toBe(false);

		const shortDesc = makeValidSpec();
		const firstOp = shortDesc.operations[0];
		if (firstOp) {
			firstOp.description = "Too short";
		}
		expect(GraftSpecSchema.safeParse(shortDesc).success).toBe(false);
	});

	it("validates runtime/grader/eval/diff/vault envelopes and deterministic exit codes", () => {
		expect(
			CallEnvelopeSchema.parse({
				schemaVersion: 1,
				ok: true,
				status: "ok",
				code: "OK",
				tier: 1,
				opId: "listPets",
				specRevision: 1,
				latencyMs: 12,
				truncated: false,
				cursorId: null,
				changes: null,
				heal: null,
				data: [{ id: 1 }],
				error: null,
			}).ok,
		).toBe(true);

		expect(
			GradeReportSchema.parse({
				schemaVersion: 1,
				target: "./server",
				score: 95,
				letterGrade: "A+",
				toolCount: 4,
				estimatedTokens: 600,
				passedMinScore: true,
				findings: [],
			}).letterGrade,
		).toBe("A+");

		expect(
			EvalReportSchema.parse({
				schemaVersion: 1,
				mode: "direct",
				total: 2,
				passed: 2,
				passRate: 1,
				autoHealTriggered: false,
				postHealPassRate: null,
				results: [{ caseId: "c1", passed: true, latencyMs: 10 }],
			}).passRate,
		).toBe(1);

		expect(
			SpecDiffReportSchema.parse({
				schemaVersion: 1,
				fromRevision: 1,
				toRevision: 2,
				breaking: [],
				nonBreaking: [
					{ opId: "listPets", change: "param_added", detail: "optional tag" },
				],
				unchangedCount: 0,
			}).toRevision,
		).toBe(2);

		expect(
			VaultEnvelopeSchema.parse({
				schemaVersion: 1,
				kdf: "scrypt",
				cipher: "aes-256-gcm",
				salt: "AAAA",
				iv: "BBBB",
				authTag: "CCCC",
				ciphertext: "DDDD",
			}).cipher,
		).toBe("aes-256-gcm");

		expect(exitCodeForError("OK")).toBe(0);
		expect(exitCodeForError("RATE_LIMITED")).toBe(1);
		expect(exitCodeForError("PLAYWRIGHT_BROWSER_MISSING")).toBe(1);
		expect(exitCodeForError("VALIDATION_ERROR")).toBe(2);
		expect(exitCodeForError("BREAKING_DIFF")).toBe(3);
		expect(exitCodeForError("CHALLENGE_BLOCKED")).toBe(4);
		expect(exitCodeForError("SSRF_BLOCKED")).toBe(4);
		expect(exitCodeForError("PATH_VIOLATION")).toBe(4);

		const err = new ApigraftError(
			"SPEC_NOT_FOUND",
			"No spec",
			false,
			"Run ingest first",
		);
		expect(err.exitCode).toBe(2);
		expect(err.code).toBe("SPEC_NOT_FOUND");

		const browserErr = new ApigraftError(
			"PLAYWRIGHT_BROWSER_MISSING",
			"Browser missing",
			false,
			"Run npx playwright install chromium",
		);
		expect(browserErr.code).toBe("PLAYWRIGHT_BROWSER_MISSING");
		expect(browserErr.exitCode).toBe(1);
		expect(browserErr.retryable).toBe(false);

		expect(
			CallEnvelopeSchema.parse({
				schemaVersion: 1,
				ok: false,
				status: "error",
				code: "PLAYWRIGHT_BROWSER_MISSING",
				tier: null,
				opId: "listPets",
				specRevision: 1,
				latencyMs: 5,
				truncated: false,
				cursorId: null,
				changes: null,
				heal: null,
				data: null,
				error: {
					code: "PLAYWRIGHT_BROWSER_MISSING",
					message: "Browser missing",
					retryable: false,
					nextStep: "Run npx playwright install chromium",
				},
			}).code,
		).toBe("PLAYWRIGHT_BROWSER_MISSING");
	});

	it("enforces portable path containment against traversal, sibling prefix, symlinks, and Windows reserved names", () => {
		const baseDir = makeTempDir();
		const siblingDir = `${baseDir}-sibling`;
		mkdirSync(siblingDir, { recursive: true });
		tempDirs.push(siblingDir);

		const safe = assertSafePath(baseDir, "nested/client.ts");
		expect(safe).toBe(join(baseDir, "nested", "client.ts"));

		expect(() => assertSafePath(baseDir, "../escape.ts")).toThrowError(
			ApigraftError,
		);
		expect(() => assertSafePath(baseDir, "a/../../escape.ts")).toThrowError(
			ApigraftError,
		);
		expect(() => assertSafePath(baseDir, "/etc/passwd")).toThrowError(
			ApigraftError,
		);
		expect(() => assertSafePath(baseDir, "C:\\Windows\\system32")).toThrowError(
			ApigraftError,
		);
		expect(() => assertSafePath(baseDir, "CON")).toThrowError(ApigraftError);
		expect(() => assertSafePath(baseDir, "sub/nul.txt")).toThrowError(
			ApigraftError,
		);
		expect(() => assertSafePath(baseDir, "sub/com1.json")).toThrowError(
			ApigraftError,
		);
		expect(() => assertSafePath(baseDir, "file.txt:ads")).toThrowError(
			ApigraftError,
		);
		expect(() => assertSafePath(baseDir, "trailing.")).toThrowError(
			ApigraftError,
		);
		expect(() => assertSafePath(baseDir, "trailing ")).toThrowError(
			ApigraftError,
		);

		// Sibling prefix check directly
		expect(() =>
			assertSafePath(baseDir, `../${baseDir.split(/[/\\]/).pop()}-sibling/x`),
		).toThrow();

		// Symlink escape check (skip gracefully only if OS denies symlink creation)
		const linkPath = join(baseDir, "escape-link");
		let linkCreated = false;
		try {
			symlinkSync(siblingDir, linkPath, "junction");
			linkCreated = true;
		} catch {
			linkCreated = false;
		}
		if (linkCreated) {
			expect(() =>
				assertSafePath(baseDir, "escape-link/secret.txt"),
			).toThrowError(ApigraftError);
		}

		// Dangling symlink escape check
		const danglingLink = join(baseDir, "dangling-link");
		let danglingCreated = false;
		try {
			symlinkSync(
				join(siblingDir, "nonexistent-target"),
				danglingLink,
				"junction",
			);
			danglingCreated = true;
		} catch {
			danglingCreated = false;
		}
		if (danglingCreated) {
			expect(() =>
				assertSafePath(baseDir, "dangling-link/secret.txt"),
			).toThrowError(ApigraftError);
		}

		expect(resolveStateRoot({ APIGRAFT_HOME: baseDir })).toBe(baseDir);
	});

	it("persists specs atomically with immutable revisions, rollback, and strict read validation", () => {
		const stateRoot = makeTempDir();
		const store = new SpecStore(stateRoot);

		const saved1 = store.save(makeValidSpec());
		expect(saved1.revision).toBe(1);
		expect(store.load("pet-store").revision).toBe(1);

		const saved2 = store.save(makeValidSpec({ title: "Pet Store v2" }));
		expect(saved2.revision).toBe(2);
		expect(store.loadRevision("pet-store", 1).title).toBe("Pet Store API");
		expect(store.loadRevision("pet-store", 2).title).toBe("Pet Store v2");
		expect(store.list()).toEqual(["pet-store"]);

		const rolledBack = store.rollback("pet-store", 1);
		expect(rolledBack.revision).toBe(3);
		expect(rolledBack.title).toBe("Pet Store API");
		expect(store.loadRevision("pet-store", 2).title).toBe("Pet Store v2");

		expect(() => store.load("missing-spec")).toThrowError(ApigraftError);
		expect(() => store.loadRevision("pet-store", 0)).toThrowError(
			ApigraftError,
		);
		expect(() => store.loadRevision("pet-store", -1)).toThrowError(
			ApigraftError,
		);
		expect(() => store.loadRevision("pet-store", 1.5)).toThrowError(
			ApigraftError,
		);

		// Corrupted / unknown schemaVersion on disk fails loudly
		writeFileSync(
			join(stateRoot, "specs", "pet-store", "spec.json"),
			JSON.stringify({ ...saved2, schemaVersion: "9.9.9" }),
			"utf8",
		);
		expect(() => store.load("pet-store")).toThrowError(ApigraftError);

		// Non-JSON corrupted spec.json fails loudly
		writeFileSync(
			join(stateRoot, "specs", "pet-store", "spec.json"),
			"{broken json",
			"utf8",
		);
		expect(() => store.load("pet-store")).toThrowError(ApigraftError);
	});

	it("validates additive Cycle 3 html-extract, warnings, CompileManifest.mode, shouldNotTrigger, and OperationSearchReport schemas", () => {
		const htmlSpec = makeValidSpec({
			source: {
				kind: "html-extract",
				locator: "https://example.com/pricing",
				contentHash: "sha256:0123456789abcdef",
			},
		});
		const htmlOp = htmlSpec.operations[0];
		if (htmlOp) {
			htmlOp.extraction = {
				rootPointer: "/props/pageProps/items",
				compactFields: ["id", "name"],
				htmlSource: {
					kind: "next-data",
					selectorIndex: 0,
				},
			};
			htmlOp.warnings = [
				"Observed signing header 'x-signature' (value omitted).",
			];
		}
		expect(GraftSpecSchema.safeParse(htmlSpec).success).toBe(true);

		for (const kind of [
			"next-data",
			"nuxt-data",
			"json-ld",
			"html-table",
		] as const) {
			const variant = makeValidSpec();
			const op = variant.operations[0];
			if (op) {
				op.extraction.htmlSource = { kind };
			}
			expect(GraftSpecSchema.safeParse(variant).success).toBe(true);
		}

		// Reject negative/non-integer selectorIndex
		const negIndex = makeValidSpec();
		if (negIndex.operations[0]) {
			negIndex.operations[0].extraction.htmlSource = {
				kind: "html-table",
				selectorIndex: -1,
			};
		}
		expect(GraftSpecSchema.safeParse(negIndex).success).toBe(false);

		const floatIndex = makeValidSpec();
		if (floatIndex.operations[0]) {
			floatIndex.operations[0].extraction.htmlSource = {
				kind: "json-ld",
				selectorIndex: 1.5,
			};
		}
		expect(GraftSpecSchema.safeParse(floatIndex).success).toBe(false);

		// Reject > 10 warnings, empty warning, > 240-char warning
		const tooManyWarnings = makeValidSpec();
		if (tooManyWarnings.operations[0]) {
			tooManyWarnings.operations[0].warnings = Array.from(
				{ length: 11 },
				(_, i) => `warning ${i}`,
			);
		}
		expect(GraftSpecSchema.safeParse(tooManyWarnings).success).toBe(false);

		const emptyWarning = makeValidSpec();
		if (emptyWarning.operations[0]) {
			emptyWarning.operations[0].warnings = [""];
		}
		expect(GraftSpecSchema.safeParse(emptyWarning).success).toBe(false);

		const longWarning = makeValidSpec();
		if (longWarning.operations[0]) {
			longWarning.operations[0].warnings = ["x".repeat(241)];
		}
		expect(GraftSpecSchema.safeParse(longWarning).success).toBe(false);

		// CompileManifest.mode
		const baseManifest = {
			schemaVersion: 1 as const,
			specId: "pet-store",
			specRevision: 1,
			target: "mcp-ts" as const,
			outputDir: "./out",
			generatedFiles: ["index.ts"],
			toolCount: 3,
			gradeScore: 100,
		};
		expect(
			CompileManifestSchema.safeParse({ ...baseManifest, mode: "static" })
				.success,
		).toBe(true);
		expect(
			CompileManifestSchema.safeParse({ ...baseManifest, mode: "meta" })
				.success,
		).toBe(true);
		expect(
			CompileManifestSchema.safeParse({ ...baseManifest, mode: "dynamic" })
				.success,
		).toBe(false);

		// EvalCase.shouldNotTrigger
		expect(
			EvalCaseSchema.parse({
				id: "neg-1",
				toolName: "__none__",
				args: {},
				expectOk: false,
				expectErrorCode: "OP_NOT_FOUND",
				naturalLanguagePrompt: "Order a pizza from Mars",
				shouldNotTrigger: true,
			}).shouldNotTrigger,
		).toBe(true);

		// OperationSearchReport
		expect(
			OperationSearchReportSchema.parse({
				query: "pets",
				totalIndexedOperations: 10,
				matches: [
					{
						specId: "pet-store",
						opId: "listPets",
						resource: "pet",
						action: "list",
						method: "GET",
						pathTemplate: "/pets",
						summary: "List all pets",
						readOnlyHint: true,
						score: 2.34,
					},
				],
			}).matches,
		).toHaveLength(1);

		expect(
			OperationSearchReportSchema.parse({
				query: "zzz",
				totalIndexedOperations: 10,
				matches: [],
				emptyReason: "No indexed operations matched query 'zzz'.",
			}).emptyReason,
		).toBe("No indexed operations matched query 'zzz'.");

		expect(
			OperationSearchReportSchema.safeParse({
				query: "pets",
				totalIndexedOperations: 10,
				matches: [
					{
						specId: "pet-store",
						opId: "listPets",
						resource: "pet",
						action: "list",
						method: "GET",
						pathTemplate: "/pets",
						summary: "List all pets",
						readOnlyHint: true,
						score: 0,
					},
				],
			}).success,
		).toBe(false);

		expect(
			OperationSearchReportSchema.safeParse({
				query: "pets",
				totalIndexedOperations: 10,
				matches: [
					{
						specId: "pet-store",
						opId: "listPets",
						resource: "pet",
						action: "list",
						method: "GET",
						pathTemplate: "/pets",
						summary: "List all pets",
						readOnlyHint: true,
						score: -1.5,
					},
				],
			}).success,
		).toBe(false);

		expect(
			OperationSearchReportSchema.safeParse({
				query: "zzz",
				totalIndexedOperations: 10,
				matches: [],
				emptyReason: "",
			}).success,
		).toBe(false);
	});
});
