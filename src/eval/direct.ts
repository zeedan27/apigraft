import { ensureGroupedSpec } from "../compile/sdk-ts.js";
import {
	ApigraftError,
	type CallEnvelope,
	type EvalCase,
	EvalCaseSchema,
} from "../contracts/envelopes.js";
import type { GraftSpec } from "../contracts/graft-spec.js";
import { executeCall, type RuntimeContext } from "../runtime/executor.js";

const FORBIDDEN_SEGMENTS = new Set(["__proto__", "constructor", "prototype"]);

export type ToolInvoker = (
	toolName: string,
	args: Record<string, unknown>,
) => Promise<CallEnvelope>;

export interface DirectEvalItemResult {
	caseId: string;
	passed: boolean;
	latencyMs: number;
	error?: string;
	driftedOpId?: string;
}

export interface DirectEvalOutcome {
	total: number;
	passed: number;
	passRate: number;
	driftedOpIds: string[];
	results: DirectEvalItemResult[];
}

function toSnakeCase(raw: string): string {
	return raw
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[^a-z0-9_]+/g, "_")
		.replace(/^_+|_+$/g, "");
}

function parsePathSegments(pathExpr: string): string[] | null {
	const trimmed = pathExpr.trim();
	if (!trimmed) return null;

	if (trimmed.startsWith("/")) {
		const raw = trimmed
			.slice(1)
			.split("/")
			.map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
		return raw.some((s) => FORBIDDEN_SEGMENTS.has(s)) ? null : raw;
	}

	const withoutDollar = trimmed.startsWith("$.")
		? trimmed.slice(2)
		: trimmed.startsWith("$")
			? trimmed.slice(1)
			: trimmed;

	const segments: string[] = [];
	for (const part of withoutDollar.split(".")) {
		if (!part) continue;
		const bracketMatches = part.match(/^([^[\]]+)(?:\[(\d+)\])*$/);
		if (bracketMatches) {
			const head = bracketMatches[1];
			if (head) segments.push(head);
			for (const idxMatch of part.matchAll(/\[(\d+)\]/g)) {
				if (idxMatch[1]) segments.push(idxMatch[1]);
			}
		} else {
			const idxOnly = part.match(/^\[(\d+)\]$/);
			if (idxOnly?.[1]) {
				segments.push(idxOnly[1]);
			} else {
				segments.push(part);
			}
		}
	}

	if (
		segments.length === 0 ||
		segments.some((s) => FORBIDDEN_SEGMENTS.has(s))
	) {
		return null;
	}
	return segments;
}

/**
 * Safely evaluates JSON Pointer (/a/0/b), JSONPath-lite ($.a[0].b), or dot notation (a.0.b).
 * Rejects prototype-pollution segments and only traverses own properties.
 */
export function evaluateJsonPath(
	data: unknown,
	pathExpr: string,
): { found: boolean; value: unknown } {
	const segments = parsePathSegments(pathExpr);
	if (!segments) {
		return { found: false, value: undefined };
	}

	let current: unknown = data;
	for (const seg of segments) {
		if (current === null || typeof current !== "object") {
			return { found: false, value: undefined };
		}
		if (Array.isArray(current)) {
			const idx = Number(seg);
			if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
				return { found: false, value: undefined };
			}
			current = current[idx];
		} else {
			const rec = current as Record<string, unknown>;
			if (!Object.hasOwn(rec, seg)) {
				return { found: false, value: undefined };
			}
			current = rec[seg];
		}
	}
	return { found: true, value: current };
}

/** Resolves a toolName + args (including grouped manage_<resource> tools) to a GraftSpec opId. */
export function resolveOpIdFromTool(
	spec: GraftSpec,
	toolName: string,
	args: Record<string, unknown>,
): string | null {
	const groupedSpec = ensureGroupedSpec(spec);
	const group = groupedSpec.toolGroups.find(
		(g) => g.grouped && g.toolName === toolName,
	);
	if (group) {
		const action = typeof args.action === "string" ? args.action : "";
		const op = groupedSpec.operations.find(
			(o) => group.operationIds.includes(o.opId) && o.action === action,
		);
		return op?.opId ?? null;
	}
	const direct = groupedSpec.operations.find(
		(o) => o.opId === toolName || toSnakeCase(o.opId) === toolName,
	);
	return direct?.opId ?? null;
}

/** Creates a ToolInvoker backed by the live Tiered Self-Healing Runtime. */
export function createRuntimeToolInvoker(
	specId: string,
	ctx: RuntimeContext,
	options: { allowWrites?: boolean; maxTier?: 1 | 2 | 3 } = {},
): ToolInvoker {
	return async (toolName: string, args: Record<string, unknown>) => {
		const spec = ctx.store.load(specId);
		const opId = resolveOpIdFromTool(spec, toolName, args);
		if (!opId) {
			throw new ApigraftError(
				"OP_NOT_FOUND",
				`Tool '${toolName}' does not map to any operation in '${specId}'.`,
				false,
				"Check toolName and action arguments.",
			);
		}
		return executeCall(
			{
				specId,
				opId,
				args,
				allowWrites: options.allowWrites ?? false,
				maxTier: options.maxTier ?? 3,
			},
			ctx,
		);
	};
}

/** Evaluates a single case against an invocation envelope. */
export function evaluateCallEnvelope(
	evalCase: EvalCase,
	envelope: CallEnvelope,
	latencyMs: number,
): DirectEvalItemResult {
	if (evalCase.shouldNotTrigger) {
		const expectedCode = evalCase.expectErrorCode ?? "OP_NOT_FOUND";
		if (envelope.ok) {
			return {
				caseId: evalCase.id,
				passed: false,
				latencyMs,
				error:
					"Expected shouldNotTrigger case not to succeed, but call succeeded.",
			};
		}
		if (envelope.code !== expectedCode) {
			return {
				caseId: evalCase.id,
				passed: false,
				latencyMs,
				error: `Expected error code '${expectedCode}' for shouldNotTrigger case, got '${envelope.code}'.`,
			};
		}
		return {
			caseId: evalCase.id,
			passed: true,
			latencyMs,
		};
	}

	if (evalCase.expectOk) {
		if (!envelope.ok) {
			return {
				caseId: evalCase.id,
				passed: false,
				latencyMs,
				error: `Expected ok=true, got ${envelope.code}: ${envelope.error?.message ?? "error"}`,
				...(envelope.code === "SCHEMA_DRIFT"
					? { driftedOpId: envelope.opId }
					: {}),
			};
		}
		if (evalCase.expectJsonPaths) {
			for (const pathExpr of evalCase.expectJsonPaths) {
				const hit = evaluateJsonPath(envelope.data, pathExpr);
				if (!hit.found) {
					return {
						caseId: evalCase.id,
						passed: false,
						latencyMs,
						error: `Expected JSON path '${pathExpr}' was not found in response data.`,
					};
				}
			}
		}
		return {
			caseId: evalCase.id,
			passed: true,
			latencyMs,
		};
	}

	if (envelope.ok) {
		return {
			caseId: evalCase.id,
			passed: false,
			latencyMs,
			error: "Expected ok=false, but call succeeded.",
		};
	}
	if (evalCase.expectErrorCode && envelope.code !== evalCase.expectErrorCode) {
		return {
			caseId: evalCase.id,
			passed: false,
			latencyMs,
			error: `Expected error code '${evalCase.expectErrorCode}', got '${envelope.code}'.`,
		};
	}
	return {
		caseId: evalCase.id,
		passed: true,
		latencyMs,
	};
}

/** Runs deterministic direct EvalCase assertions against a ToolInvoker. */
export async function runDirectEval(
	rawCases: EvalCase[],
	invoke: ToolInvoker,
): Promise<DirectEvalOutcome> {
	const results: DirectEvalItemResult[] = [];
	const driftedSet = new Set<string>();

	for (const rawCase of rawCases) {
		const evalCase = EvalCaseSchema.parse(rawCase);
		const startedAt = Date.now();
		try {
			const envelope = await invoke(evalCase.toolName, evalCase.args);
			const item = evaluateCallEnvelope(
				evalCase,
				envelope,
				Date.now() - startedAt,
			);
			if (item.driftedOpId) {
				driftedSet.add(item.driftedOpId);
			}
			results.push(item);
		} catch (err) {
			const latencyMs = Date.now() - startedAt;
			if (evalCase.shouldNotTrigger) {
				const expectedCode = evalCase.expectErrorCode ?? "OP_NOT_FOUND";
				if (err instanceof ApigraftError && err.code === expectedCode) {
					results.push({
						caseId: evalCase.id,
						passed: true,
						latencyMs,
					});
				} else {
					results.push({
						caseId: evalCase.id,
						passed: false,
						latencyMs,
						error:
							err instanceof ApigraftError
								? `Expected error code '${expectedCode}' for shouldNotTrigger case, got '${err.code}'.`
								: err instanceof Error
									? err.message
									: String(err),
					});
				}
			} else if (
				!evalCase.expectOk &&
				err instanceof ApigraftError &&
				(!evalCase.expectErrorCode || err.code === evalCase.expectErrorCode)
			) {
				results.push({
					caseId: evalCase.id,
					passed: true,
					latencyMs,
				});
			} else {
				results.push({
					caseId: evalCase.id,
					passed: false,
					latencyMs,
					error: err instanceof Error ? err.message : String(err),
				});
			}
		}
	}

	const passed = results.filter((r) => r.passed).length;
	const total = results.length;
	return {
		total,
		passed,
		passRate: total === 0 ? 1 : passed / total,
		driftedOpIds: Array.from(driftedSet),
		results,
	};
}
