import { ensureGroupedSpec } from "../compile/sdk-ts.js";
import {
	ApigraftError,
	type EvalCase,
	type EvalReport,
	EvalReportSchema,
	type SpecDiffReport,
} from "../contracts/envelopes.js";
import { diffSpecs } from "../diff/index.js";
import type { McpToolDefinition } from "../grade/rules.js";
import { graftSpecToMcpTools } from "../grade/target.js";
import type { RuntimeContext } from "../runtime/executor.js";
import { healOperation } from "../runtime/healer.js";
import { AiBudgetGuard } from "../security/logger.js";
import { type AgentModelProvider, runAgentEval } from "./agent.js";
import {
	createRuntimeToolInvoker,
	type DirectEvalOutcome,
	runDirectEval,
	type ToolInvoker,
} from "./direct.js";

export interface RunEvalOptions {
	mode?: "direct" | "agent";
	cases: EvalCase[];
	specId?: string;
	ctx?: RuntimeContext;
	invoker?: ToolInvoker;
	autoHeal?: boolean;
	allowWrites?: boolean;
	maxTier?: 1 | 2 | 3;
	budget?: AiBudgetGuard;
	agentProvider?: AgentModelProvider;
	tools?: McpToolDefinition[];
}

export interface RunEvalResult {
	report: EvalReport;
	diffReport: SpecDiffReport | null;
}

/**
 * Executes direct or agent evaluation, optionally triggering closed-loop auto-heal
 * on SCHEMA_DRIFT and returning both EvalReport and SpecDiffReport.
 */
export async function runEval(options: RunEvalOptions): Promise<RunEvalResult> {
	const mode = options.mode ?? "direct";
	const initialMaxTier =
		options.autoHeal && options.maxTier === undefined ? 1 : options.maxTier;
	const invoker =
		options.invoker ??
		(options.specId && options.ctx
			? createRuntimeToolInvoker(options.specId, options.ctx, {
					allowWrites: options.allowWrites,
					maxTier: initialMaxTier,
				})
			: null);

	if (!invoker) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"runEval requires either an explicit invoker or both specId and ctx.",
			false,
			"Provide specId + RuntimeContext or a custom ToolInvoker.",
		);
	}

	const executePass = async (): Promise<DirectEvalOutcome> => {
		if (mode === "agent") {
			if (!options.agentProvider) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					"Agent eval mode requires an agentProvider.",
					false,
					"Configure an LLM provider or run in direct mode.",
				);
			}
			const tools =
				options.tools ??
				(options.specId && options.ctx
					? graftSpecToMcpTools(
							ensureGroupedSpec(options.ctx.store.load(options.specId)),
						)
					: []);
			const budget = options.budget ?? new AiBudgetGuard();
			return runAgentEval(
				options.cases,
				tools,
				invoker,
				options.agentProvider,
				budget,
			);
		}
		return runDirectEval(options.cases, invoker);
	};

	const initial = await executePass();
	let autoHealTriggered = false;
	let postHealPassRate: number | null = null;
	let diffReport: SpecDiffReport | null = null;
	let finalResults = initial.results;

	if (
		options.autoHeal &&
		options.specId &&
		options.ctx &&
		initial.passRate < 1 &&
		initial.driftedOpIds.length > 0
	) {
		const beforeSpec = options.ctx.store.load(options.specId);
		let currentSpec = beforeSpec;
		let healedAny = false;

		for (const opId of initial.driftedOpIds) {
			const op = currentSpec.operations.find((o) => o.opId === opId);
			if (!op?.annotations.readOnlyHint) {
				continue;
			}
			autoHealTriggered = true;
			try {
				const healed = await healOperation(currentSpec, op, {
					store: options.ctx.store,
					maxTier: options.maxTier ?? 3,
					allowLocal: options.ctx.allowLocal,
					timeoutMs: options.ctx.timeoutMs,
					lookupFn: options.ctx.lookupFn,
					browserLoader: options.ctx.browserLoader,
					cdpUrl: options.ctx.cdpUrl,
				});
				currentSpec = healed.spec;
				healedAny = true;
			} catch (err) {
				if (
					err instanceof ApigraftError &&
					(err.code === "CHALLENGE_BLOCKED" ||
						err.code === "AUTH_REQUIRED" ||
						err.code === "SSRF_BLOCKED")
				) {
					throw err;
				}
			}
		}

		if (autoHealTriggered) {
			if (healedAny) {
				diffReport = diffSpecs(beforeSpec, currentSpec);
			}
			const rerun = await executePass();
			postHealPassRate = rerun.passRate;
			finalResults = rerun.results;
		}
	}

	const report = EvalReportSchema.parse({
		schemaVersion: 1,
		mode,
		total: initial.total,
		passed: initial.passed,
		passRate: initial.passRate,
		autoHealTriggered,
		postHealPassRate,
		results: finalResults.map((r) => ({
			caseId: r.caseId,
			passed: r.passed,
			latencyMs: r.latencyMs,
			...(r.error ? { error: r.error } : {}),
		})),
	});

	return {
		report,
		diffReport,
	};
}
