import { appendFileSync, existsSync, mkdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { z } from "zod";
import { ApigraftError } from "../contracts/envelopes.js";
import { resolveStateRoot } from "../storage/paths.js";
import { redactValue } from "./redaction.js";

export interface RuntimeLogEntry {
	event: string;
	opId?: string;
	specId?: string;
	code?: string;
	latencyMs?: number;
	message: string;
	meta?: Record<string, unknown>;
}

/** Structured pre-redacted JSONL logger with bounded-cardinality latency stats. */
export class RuntimeLogger {
	readonly logPath: string;
	private readonly latenciesByOp = new Map<string, number[]>();

	constructor(stateRoot: string = resolveStateRoot()) {
		this.logPath = join(stateRoot, "logs", "runtime.jsonl");
	}

	log(entry: RuntimeLogEntry): void {
		mkdirSync(dirname(this.logPath), { recursive: true, mode: 0o700 });
		const sanitized = redactValue({
			ts: new Date().toISOString(),
			...entry,
		});
		appendFileSync(this.logPath, `${JSON.stringify(sanitized)}\n`, {
			encoding: "utf8",
			mode: 0o600,
		});
		if (entry.opId && typeof entry.latencyMs === "number") {
			const list = this.latenciesByOp.get(entry.opId) ?? [];
			list.push(entry.latencyMs);
			if (list.length > 500) {
				list.shift();
			}
			this.latenciesByOp.set(entry.opId, list);
		}
	}

	getLatencyPercentiles(opId: string): { p50: number; p99: number } | null {
		const samples = this.latenciesByOp.get(opId);
		if (!samples || samples.length === 0) {
			return null;
		}
		const sorted = [...samples].sort((a, b) => a - b);
		const p50 = sorted[Math.floor((sorted.length - 1) * 0.5)] ?? 0;
		const p99 = sorted[Math.floor((sorted.length - 1) * 0.99)] ?? 0;
		return { p50, p99 };
	}
}

export interface AiBudgetOptions {
	perRunMaxSteps?: number;
	perRunMaxDurationMs?: number;
	perRunMaxCostUsd?: number;
	dailyMaxCostUsd?: number;
	nowFn?: () => number;
}

export interface AiRunState {
	runId: string;
	startedAtMs: number;
	steps: number;
	costUsd: number;
}

const SpendLedgerRowSchema = z.object({
	schemaVersion: z.literal(1),
	ts: z.iso.datetime(),
	runId: z.string().min(1),
	provider: z.string().min(1),
	model: z.string().min(1),
	costUsd: z.number().nonnegative().finite(),
	steps: z.number().int().positive(),
});

type SpendLedgerRow = z.infer<typeof SpendLedgerRowSchema>;

const SOFT_CEILING_RATIO = 0.85;
const ONE_DAY_MS = 24 * 60 * 60 * 1000;

/** Two-tier AI spend & step cap guard backed by an append-only 24h JSONL ledger. */
export class AiBudgetGuard {
	readonly ledgerPath: string;
	private readonly perRunMaxSteps: number;
	private readonly perRunMaxDurationMs: number;
	private readonly perRunMaxCostUsd: number;
	private readonly dailyMaxCostUsd: number;
	private readonly nowFn: () => number;

	constructor(
		stateRoot: string = resolveStateRoot(),
		options: AiBudgetOptions = {},
	) {
		this.ledgerPath = join(stateRoot, "ledger", "ai-spend.jsonl");
		this.perRunMaxSteps = options.perRunMaxSteps ?? 8;
		this.perRunMaxDurationMs = options.perRunMaxDurationMs ?? 60_000;
		this.perRunMaxCostUsd = options.perRunMaxCostUsd ?? 0.5;
		const envDaily = Number(process.env.APIGRAFT_DAILY_BUDGET_USD);
		this.dailyMaxCostUsd =
			options.dailyMaxCostUsd ??
			(Number.isFinite(envDaily) && envDaily > 0 ? envDaily : 5.0);
		this.nowFn = options.nowFn ?? (() => Date.now());
	}

	startRun(runId: string): AiRunState {
		return {
			runId,
			startedAtMs: this.nowFn(),
			steps: 0,
			costUsd: 0,
		};
	}

	getRolling24hSpend(): number {
		if (!existsSync(this.ledgerPath)) {
			return 0;
		}
		const cutoff = this.nowFn() - ONE_DAY_MS;
		const lines = readFileSync(this.ledgerPath, "utf8")
			.split(/\r?\n/)
			.filter((line) => line.trim().length > 0);
		let total = 0;
		for (const line of lines) {
			let raw: unknown;
			try {
				raw = JSON.parse(line);
			} catch (error) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					"Corrupted AI spend ledger entry.",
					false,
					`Inspect or archive '${this.ledgerPath}'.`,
					{ cause: error },
				);
			}
			const parsed = SpendLedgerRowSchema.safeParse(raw);
			if (!parsed.success) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Invalid AI spend ledger entry: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
					false,
					`Inspect or archive '${this.ledgerPath}'.`,
				);
			}
			const tsMs = Date.parse(parsed.data.ts);
			if (tsMs >= cutoff) {
				total += parsed.data.costUsd;
			}
		}
		return total;
	}

	assertCanContinue(run: AiRunState): void {
		if (run.steps >= this.perRunMaxSteps) {
			throw new ApigraftError(
				"BUDGET_EXCEEDED",
				`AI run '${run.runId}' reached maxSteps (${this.perRunMaxSteps}).`,
				false,
				"Re-run with --no-llm or narrow the target scope.",
			);
		}
		if (this.nowFn() - run.startedAtMs >= this.perRunMaxDurationMs) {
			throw new ApigraftError(
				"BUDGET_EXCEEDED",
				`AI run '${run.runId}' exceeded maxDurationMs (${this.perRunMaxDurationMs}).`,
				false,
				"Re-run with --no-llm or narrow the target scope.",
			);
		}
		if (run.costUsd >= this.perRunMaxCostUsd * SOFT_CEILING_RATIO) {
			throw new ApigraftError(
				"BUDGET_EXCEEDED",
				`AI run '${run.runId}' reached 85% per-run cost ceiling ($${this.perRunMaxCostUsd}).`,
				false,
				"Re-run with --no-llm or use deterministic mode.",
			);
		}
		const dailySpend = this.getRolling24hSpend();
		if (dailySpend >= this.dailyMaxCostUsd) {
			throw new ApigraftError(
				"BUDGET_EXCEEDED",
				`24h rolling AI spend ($${dailySpend.toFixed(4)}) reached daily cap ($${this.dailyMaxCostUsd}).`,
				false,
				"Wait for the 24h window to roll or raise APIGRAFT_DAILY_BUDGET_USD.",
			);
		}
	}

	recordStep(
		run: AiRunState,
		step: { provider: string; model: string; costUsd: number },
	): void {
		if (!Number.isFinite(step.costUsd) || step.costUsd < 0) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Invalid AI step costUsd: ${step.costUsd}`,
				false,
				"Report a non-negative finite USD cost.",
			);
		}
		run.steps += 1;
		run.costUsd += step.costUsd;
		mkdirSync(dirname(this.ledgerPath), { recursive: true, mode: 0o700 });
		const row: SpendLedgerRow = {
			schemaVersion: 1,
			ts: new Date(this.nowFn()).toISOString(),
			runId: run.runId,
			provider: step.provider,
			model: step.model,
			costUsd: step.costUsd,
			steps: run.steps,
		};
		appendFileSync(this.ledgerPath, `${JSON.stringify(row)}\n`, {
			encoding: "utf8",
			mode: 0o600,
		});
	}
}
