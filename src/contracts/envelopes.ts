import { z } from "zod";

export const ApigraftErrorCodeSchema = z.enum([
	"OK",
	"VALIDATION_ERROR",
	"SPEC_NOT_FOUND",
	"OP_NOT_FOUND",
	"WRITE_NOT_ALLOWED",
	"AUTH_REQUIRED",
	"CHALLENGE_BLOCKED",
	"SSRF_BLOCKED",
	"PATH_VIOLATION",
	"RATE_LIMITED",
	"UPSTREAM_TIMEOUT",
	"SCHEMA_DRIFT",
	"HEAL_FAILED",
	"BUDGET_EXCEEDED",
	"BREAKING_DIFF",
	"PLAYWRIGHT_BROWSER_MISSING",
	"INTERNAL_ERROR",
]);

export type ApigraftErrorCode = z.infer<typeof ApigraftErrorCodeSchema>;

const EXIT_CODE_MAP: Record<ApigraftErrorCode, number> = {
	OK: 0,
	RATE_LIMITED: 1,
	UPSTREAM_TIMEOUT: 1,
	SCHEMA_DRIFT: 1,
	HEAL_FAILED: 1,
	PLAYWRIGHT_BROWSER_MISSING: 1,
	INTERNAL_ERROR: 1,
	VALIDATION_ERROR: 2,
	SPEC_NOT_FOUND: 2,
	OP_NOT_FOUND: 2,
	BREAKING_DIFF: 3,
	WRITE_NOT_ALLOWED: 4,
	AUTH_REQUIRED: 4,
	CHALLENGE_BLOCKED: 4,
	SSRF_BLOCKED: 4,
	PATH_VIOLATION: 4,
	BUDGET_EXCEEDED: 4,
};

/** Maps every standardized error code to its deterministic CLI exit code. */
export function exitCodeForError(code: ApigraftErrorCode): number {
	return EXIT_CODE_MAP[code];
}

/** Structured domain error carrying error code, retryability, and actionable nextStep. */
export class ApigraftError extends Error {
	readonly code: ApigraftErrorCode;
	readonly retryable: boolean;
	readonly nextStep: string;
	readonly exitCode: number;

	constructor(
		code: ApigraftErrorCode,
		message: string,
		retryable: boolean,
		nextStep: string,
		options?: { cause?: unknown },
	) {
		super(message, options);
		this.name = "ApigraftError";
		this.code = code;
		this.retryable = retryable;
		this.nextStep = nextStep;
		this.exitCode = exitCodeForError(code);
	}
}

export const CallRequestSchema = z.object({
	specId: z.string().min(1),
	opId: z.string().min(1),
	args: z.record(z.string(), z.unknown()),
	fields: z.array(z.string()).optional(),
	maxTier: z.union([z.literal(1), z.literal(2), z.literal(3)]).optional(),
	allowWrites: z.boolean().optional(),
	maxAgeMs: z.number().int().nonnegative().optional(),
	changes: z.boolean().optional(),
	maxBytes: z.number().int().positive().optional(),
});

export const CallEnvelopeSchema = z.object({
	schemaVersion: z.literal(1),
	ok: z.boolean(),
	status: z.enum(["ok", "error"]),
	code: ApigraftErrorCodeSchema,
	tier: z.union([z.literal(1), z.literal(2), z.literal(3)]).nullable(),
	opId: z.string(),
	specRevision: z.number().int().nonnegative(),
	latencyMs: z.number().nonnegative(),
	truncated: z.boolean(),
	cursorId: z.string().nullable(),
	changes: z
		.object({
			added: z.array(z.unknown()),
			removed: z.array(z.unknown()),
			modified: z.array(
				z.object({
					key: z.string(),
					before: z.unknown(),
					after: z.unknown(),
				}),
			),
		})
		.nullable(),
	heal: z
		.object({
			attempted: z.boolean(),
			succeeded: z.boolean(),
			previousRevision: z.number().int().positive(),
			newRevision: z.number().int().positive(),
			strategy: z.enum(["tier2-rescan", "tier3-browser"]).nullable(),
		})
		.nullable(),
	data: z.unknown().nullable(),
	error: z
		.object({
			code: ApigraftErrorCodeSchema,
			message: z.string(),
			retryable: z.boolean(),
			nextStep: z.string(),
		})
		.nullable(),
});

export const OperationSearchMatchSchema = z.object({
	specId: z.string().min(1),
	opId: z.string().min(1),
	resource: z.string().min(1),
	action: z.string().min(1),
	method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
	pathTemplate: z.string().startsWith("/"),
	summary: z.string().min(1),
	readOnlyHint: z.boolean(),
	score: z.number().positive(),
});

export const OperationSearchReportSchema = z.object({
	query: z.string(),
	totalIndexedOperations: z.number().int().nonnegative(),
	matches: z.array(OperationSearchMatchSchema),
	emptyReason: z.string().min(1).optional(),
});

export const CompileTargetSchema = z.enum([
	"sdk-ts",
	"sdk-py",
	"mcp-ts",
	"mcp-py",
]);

export const CompileModeSchema = z.enum(["static", "meta"]);

export const SupportedClientSchema = z.enum([
	"claude-code",
	"claude-desktop",
	"cursor",
	"vscode",
	"gemini-cli",
	"codex",
	"windsurf",
	"cline",
]);

export const ExportOpenApiOptionsSchema = z.object({
	format: z.enum(["json", "yaml"]),
	outPath: z.string().min(1).optional(),
});

export const CompileManifestSchema = z.object({
	schemaVersion: z.literal(1),
	specId: z.string().min(1),
	specRevision: z.number().int().positive(),
	target: CompileTargetSchema,
	mode: CompileModeSchema.optional(),
	transport: z.enum(["stdio", "http"]).optional(),
	outputDir: z.string().min(1),
	generatedFiles: z.array(z.string()),
	toolCount: z.number().int().nonnegative(),
	gradeScore: z.number().min(0).max(100).nullable(),
});

export const GradeRuleIdSchema = z.enum([
	"G01",
	"G02",
	"G03",
	"G04",
	"G05",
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
]);

export const GradeReportSchema = z.object({
	schemaVersion: z.literal(1),
	target: z.string().min(1),
	score: z.number().min(0).max(100),
	letterGrade: z.enum(["A+", "A", "B", "C", "D", "F"]),
	toolCount: z.number().int().nonnegative(),
	estimatedTokens: z.number().int().nonnegative(),
	passedMinScore: z.boolean(),
	findings: z.array(
		z.object({
			ruleId: GradeRuleIdSchema,
			severity: z.enum(["critical", "warning", "info"]),
			deduction: z.number().nonnegative(),
			toolName: z.string().optional(),
			message: z.string().min(1),
			remediation: z.string().min(1),
		}),
	),
});

export const EvalCaseSchema = z.object({
	id: z.string().min(1),
	toolName: z.string().min(1),
	args: z.record(z.string(), z.unknown()),
	expectOk: z.boolean(),
	expectJsonPaths: z.array(z.string()).optional(),
	expectErrorCode: ApigraftErrorCodeSchema.optional(),
	naturalLanguagePrompt: z.string().optional(),
	shouldNotTrigger: z.boolean().optional(),
});

export const EvalReportSchema = z.object({
	schemaVersion: z.literal(1),
	mode: z.enum(["direct", "agent"]),
	total: z.number().int().nonnegative(),
	passed: z.number().int().nonnegative(),
	passRate: z.number().min(0).max(1),
	autoHealTriggered: z.boolean(),
	postHealPassRate: z.number().min(0).max(1).nullable(),
	results: z.array(
		z.object({
			caseId: z.string(),
			passed: z.boolean(),
			latencyMs: z.number().nonnegative(),
			error: z.string().optional(),
		}),
	),
});

export const SpecDiffReportSchema = z.object({
	schemaVersion: z.literal(1),
	fromRevision: z.number().int().positive(),
	toRevision: z.number().int().positive(),
	breaking: z.array(
		z.object({
			opId: z.string(),
			change: z.string(),
			detail: z.string(),
		}),
	),
	nonBreaking: z.array(
		z.object({
			opId: z.string(),
			change: z.string(),
			detail: z.string(),
		}),
	),
	unchangedCount: z.number().int().nonnegative(),
});

export const VaultEnvelopeSchema = z.object({
	schemaVersion: z.literal(1),
	kdf: z.literal("scrypt"),
	cipher: z.literal("aes-256-gcm"),
	salt: z.string().min(1),
	iv: z.string().min(1),
	authTag: z.string().min(1),
	ciphertext: z.string().min(1),
});

export type CallRequest = z.infer<typeof CallRequestSchema>;
export type CallEnvelope = z.infer<typeof CallEnvelopeSchema>;
export type OperationSearchMatch = z.infer<typeof OperationSearchMatchSchema>;
export type OperationSearchReport = z.infer<typeof OperationSearchReportSchema>;
export type CompileTarget = z.infer<typeof CompileTargetSchema>;
export type CompileMode = z.infer<typeof CompileModeSchema>;
export type SupportedClient = z.infer<typeof SupportedClientSchema>;
export type ExportOpenApiOptions = z.infer<typeof ExportOpenApiOptionsSchema>;
export type CompileManifest = z.infer<typeof CompileManifestSchema>;
export type GradeRuleId = z.infer<typeof GradeRuleIdSchema>;
export type GradeReport = z.infer<typeof GradeReportSchema>;
export type EvalCase = z.infer<typeof EvalCaseSchema>;
export type EvalReport = z.infer<typeof EvalReportSchema>;
export type SpecDiffReport = z.infer<typeof SpecDiffReportSchema>;
export type VaultEnvelope = z.infer<typeof VaultEnvelopeSchema>;
