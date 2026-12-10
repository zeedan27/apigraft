import { existsSync, readFileSync } from "node:fs";
import { Command, CommanderError } from "commander";
import {
	compileSpec,
	installMcpClientConfig,
	type SupportedClient,
} from "./compile/install.js";
import {
	ApigraftError,
	type CompileTarget,
	type EvalCase,
	EvalCaseSchema,
	exitCodeForError,
} from "./contracts/envelopes.js";
import { type GraftSpec, GraftSpecSchema } from "./contracts/graft-spec.js";
import { assertNoBreakingDiff, diffSpecs } from "./diff/index.js";
import { runEval } from "./eval/index.js";
import {
	formatGradeMarkdown,
	formatGradeShieldsJson,
	formatGradeSvgBadge,
} from "./grade/formatters.js";
import { gradeTools } from "./grade/rules.js";
import { loadToolsFromTarget } from "./grade/target.js";
import {
	ingestBrief,
	ingestCodebase,
	ingestGraphql,
	ingestOpenApi,
	ingestSource,
} from "./ingest/index.js";
import { captureAndLearn, learnFromHar } from "./learn/index.js";
import { startMockServer } from "./mock/server.js";
import { createRuntimeContext, executeCall } from "./runtime/executor.js";
import { healOperation } from "./runtime/healer.js";
import { SealedVault } from "./security/vault.js";
import { startHttpServer } from "./server/http-server.js";
import {
	startBuiltinMcpHttp,
	startBuiltinMcpStdio,
} from "./server/mcp-server.js";
import { resolveStateRoot } from "./storage/paths.js";
import { SpecStore } from "./storage/spec-store.js";

export const APIGRAFT_VERSION = "0.1.0";

export interface CliIo {
	stdout: (text: string) => void;
	stderr: (text: string) => void;
}

const DEFAULT_IO: CliIo = {
	stdout: (text) => process.stdout.write(`${text}\n`),
	stderr: (text) => process.stderr.write(`${text}\n`),
};

function parseIntOption(raw: unknown, flagName: string): number | undefined {
	if (raw === undefined) return undefined;
	const n = Number(raw);
	if (!Number.isInteger(n)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid integer for ${flagName}: '${String(raw)}'.`,
			false,
			`Pass a valid integer for ${flagName}.`,
		);
	}
	return n;
}

const SUPPORTED_CLIENTS = new Set<SupportedClient>([
	"claude-code",
	"claude-desktop",
	"cursor",
	"vscode",
]);

function parseJsonArg(
	raw: string | undefined,
	label: string,
): Record<string, unknown> {
	if (!raw?.trim()) return {};
	let parsed: unknown;
	try {
		parsed = JSON.parse(raw);
	} catch (error) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid JSON in ${label}.`,
			false,
			`Provide a valid JSON object for ${label}.`,
			{ cause: error },
		);
	}
	if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`${label} must be a JSON object.`,
			false,
			`Provide a JSON object for ${label}.`,
		);
	}
	return parsed as Record<string, unknown>;
}

/** Builds the full Commander CLI program for apigraft. */
export function createCliProgram(io: CliIo = DEFAULT_IO): Command {
	const program = new Command();
	program
		.name("apigraft")
		.description(
			"Graft a self-healing API, typed SDK, and graded MCP server onto any website, spec, or codebase.",
		)
		.version(APIGRAFT_VERSION)
		.configureOutput({
			writeOut: (str) => io.stdout(str.replace(/\n$/, "")),
			writeErr: (str) => io.stderr(str.replace(/\n$/, "")),
		});

	program
		.command("ingest <source>")
		.description(
			"Deterministically ingest OpenAPI, Swagger, GraphQL SDL, brief.yaml, or codebase routes.",
		)
		.option("--format <format>", "openapi|graphql|brief|codebase")
		.option("--spec-id <specId>", "Override generated specId")
		.option("--base-url <url>", "Override base URL")
		.option("--include <globs...>", "Include glob patterns for codebase scan")
		.option("--exclude <globs...>", "Exclude glob patterns for codebase scan")
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(async (source: string, opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const store = new SpecStore(stateRoot);
			const ingestOpts = {
				specId: typeof opts.specId === "string" ? opts.specId : undefined,
				baseUrl: typeof opts.baseUrl === "string" ? opts.baseUrl : undefined,
				include: Array.isArray(opts.include)
					? (opts.include as string[])
					: undefined,
				exclude: Array.isArray(opts.exclude)
					? (opts.exclude as string[])
					: undefined,
				allowLocal: opts.allowLocal === true,
				store,
				persist: true,
			};
			let spec: GraftSpec;
			const fmt = typeof opts.format === "string" ? opts.format : undefined;
			if (!fmt) {
				spec = await ingestSource(source, ingestOpts);
			} else if (fmt === "codebase") {
				spec = ingestCodebase(source, ingestOpts);
			} else if (fmt === "openapi" || fmt === "graphql" || fmt === "brief") {
				if (!existsSync(source)) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Ingest source does not exist: ${source}`,
						false,
						"Provide an existing file path.",
					);
				}
				const content = readFileSync(source, "utf8");
				spec =
					fmt === "openapi"
						? ingestOpenApi(content, ingestOpts)
						: fmt === "graphql"
							? ingestGraphql(content, ingestOpts)
							: ingestBrief(content, ingestOpts);
			} else {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Unsupported ingest format '${fmt}'.`,
					false,
					"Use one of: openapi, graphql, brief, codebase.",
				);
			}
			io.stdout(
				opts.json
					? JSON.stringify(spec, null, 2)
					: `Ingested '${spec.specId}' rev ${spec.revision} (${spec.operations.length} ops)`,
			);
		});

	program
		.command("learn <harFile>")
		.description("Learn a GraftSpec from a HAR 1.2 archive.")
		.option("--spec-id <specId>", "Target specId")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action((harFile: string, opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const raw = readFileSync(harFile, "utf8");
			const spec = learnFromHar(raw, {
				specId: typeof opts.specId === "string" ? opts.specId : undefined,
				store: new SpecStore(stateRoot),
				persist: true,
			});
			io.stdout(
				opts.json
					? JSON.stringify(spec, null, 2)
					: `Learned '${spec.specId}' rev ${spec.revision} (${spec.operations.length} ops)`,
			);
		});

	program
		.command("capture <url>")
		.description("Capture live browser traffic via Playwright or Chrome CDP.")
		.option("--spec-id <specId>", "Target specId")
		.option("--cdp <url>", "Attach to user Chrome CDP endpoint")
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(async (url: string, opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const spec = await captureAndLearn(url, {
				specId: typeof opts.specId === "string" ? opts.specId : undefined,
				cdpUrl: typeof opts.cdp === "string" ? opts.cdp : undefined,
				allowLocal: opts.allowLocal === true,
				store: new SpecStore(stateRoot),
				persist: true,
			});
			io.stdout(
				opts.json
					? JSON.stringify(spec, null, 2)
					: `Captured '${spec.specId}' rev ${spec.revision} (${spec.operations.length} ops)`,
			);
		});

	program
		.command("call <specId> <opId>")
		.description("Execute an operation via the tiered self-healing runtime.")
		.option("--args <json>", "JSON object of call arguments")
		.option("--fields <csv>", "Comma-separated field projection")
		.option("--max-tier <n>", "1|2|3", Number)
		.option("--allow-writes", "Allow non-readOnly operations")
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--max-age <ms>", "Local cache TTL in ms", Number)
		.option("--changes", "Compute diff against previous snapshot")
		.option("--max-bytes <n>", "Maximum output bytes before cursoring", Number)
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(
			async (specId: string, opId: string, opts: Record<string, unknown>) => {
				const stateRoot =
					typeof opts.stateRoot === "string"
						? opts.stateRoot
						: resolveStateRoot();
				const ctx = createRuntimeContext({
					stateRoot,
					allowLocal: opts.allowLocal === true,
				});
				const maxTier =
					opts.maxTier === 1 || opts.maxTier === 2 || opts.maxTier === 3
						? opts.maxTier
						: undefined;
				const envelope = await executeCall(
					{
						specId,
						opId,
						args: parseJsonArg(
							typeof opts.args === "string" ? opts.args : undefined,
							"--args",
						),
						fields:
							typeof opts.fields === "string"
								? opts.fields
										.split(",")
										.map((s) => s.trim())
										.filter(Boolean)
								: undefined,
						maxTier,
						allowWrites: opts.allowWrites === true,
						maxAgeMs: typeof opts.maxAge === "number" ? opts.maxAge : undefined,
						changes: opts.changes === true,
						maxBytes:
							typeof opts.maxBytes === "number" ? opts.maxBytes : undefined,
					},
					ctx,
				);
				if (!envelope.ok) {
					if (opts.json) {
						io.stderr(JSON.stringify(envelope, null, 2));
					} else {
						io.stderr(
							`[${envelope.code}] ${envelope.error?.message ?? "Call failed"}\nNext step: ${envelope.error?.nextStep ?? ""}`,
						);
					}
					process.exitCode = exitCodeForError(envelope.code);
					return;
				}
				io.stdout(JSON.stringify(envelope, null, 2));
			},
		);

	program
		.command("result <cursorId>")
		.description("Read a truncated response from the local cursor store.")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action((cursorId: string, opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const ctx = createRuntimeContext({ stateRoot });
			const data = ctx.cursors.readCursor(cursorId);
			io.stdout(JSON.stringify(data, null, 2));
		});

	program
		.command("heal <specId> <opId>")
		.description("Self-heal a drifted read-only operation.")
		.option("--max-tier <n>", "2|3", Number)
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--cdp <url>", "Chrome CDP endpoint for Tier 3")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(
			async (specId: string, opId: string, opts: Record<string, unknown>) => {
				const stateRoot =
					typeof opts.stateRoot === "string"
						? opts.stateRoot
						: resolveStateRoot();
				const store = new SpecStore(stateRoot);
				const spec = store.load(specId);
				const op = spec.operations.find((o) => o.opId === opId);
				if (!op) {
					throw new ApigraftError(
						"OP_NOT_FOUND",
						`Operation '${opId}' not found in '${specId}'.`,
						false,
						`Inspect operations in '${specId}'.`,
					);
				}
				const maxTier =
					opts.maxTier === 2 || opts.maxTier === 3 ? opts.maxTier : 3;
				const outcome = await healOperation(spec, op, {
					store,
					maxTier,
					allowLocal: opts.allowLocal === true,
					cdpUrl: typeof opts.cdp === "string" ? opts.cdp : undefined,
				});
				io.stdout(
					JSON.stringify(
						{
							strategy: outcome.strategy,
							previousRevision: outcome.previousRevision,
							newRevision: outcome.newRevision,
							pathTemplate: outcome.operation.pathTemplate,
						},
						null,
						2,
					),
				);
			},
		);

	program
		.command("grade <target>")
		.description("Grade an MCP tools.json, GraftSpec, directory, or URL.")
		.option("--min-score <n>", "Minimum passing score (0-100)")
		.option("--format <fmt>", "json|markdown|svg|shields", "json")
		.option("--allow-local", "Allow loopback/private URLs")
		.action(async (target: string, opts: Record<string, unknown>) => {
			const minScore = parseIntOption(opts.minScore, "--min-score");
			const tools = await loadToolsFromTarget(target, {
				allowLocal: opts.allowLocal === true,
			});
			const report = gradeTools(tools, { target, minScore });
			const fmt = String(opts.format ?? "json");
			if (fmt === "markdown") io.stdout(formatGradeMarkdown(report));
			else if (fmt === "svg") io.stdout(formatGradeSvgBadge(report));
			else if (fmt === "shields") io.stdout(formatGradeShieldsJson(report));
			else io.stdout(JSON.stringify(report, null, 2));

			if (!report.passedMinScore) {
				process.exitCode = exitCodeForError("VALIDATION_ERROR");
			}
		});

	program
		.command("diff <specId>")
		.description("Compare two revisions of a saved GraftSpec for drift.")
		.requiredOption("--from <rev>", "Source revision", Number)
		.requiredOption("--to <rev>", "Target revision", Number)
		.option("--fail-on-breaking", "Exit with code 3 on breaking changes")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action((specId: string, opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const store = new SpecStore(stateRoot);
			const report = diffSpecs(
				store.loadRevision(specId, Number(opts.from)),
				store.loadRevision(specId, Number(opts.to)),
			);
			io.stdout(JSON.stringify(report, null, 2));
			if (opts.failOnBreaking) {
				assertNoBreakingDiff(report);
			}
		});

	program
		.command("compile <specId>")
		.description("Compile a GraftSpec into sdk-ts, sdk-py, mcp-ts, or mcp-py.")
		.requiredOption("--target <target>", "sdk-ts|sdk-py|mcp-ts|mcp-py")
		.requiredOption("--out <dir>", "Output directory")
		.option("--transport <transport>", "stdio|http")
		.option("--min-score <n>", "Minimum MCP grade score")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action((specId: string, opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const spec = new SpecStore(stateRoot).load(specId);
			const manifest = compileSpec(spec, opts.target as CompileTarget, {
				outputDir: String(opts.out),
				transport:
					opts.transport === "http" || opts.transport === "stdio"
						? opts.transport
						: undefined,
				minScore: parseIntOption(opts.minScore, "--min-score"),
			});
			io.stdout(JSON.stringify(manifest, null, 2));
		});

	program
		.command("install <client> <serverName>")
		.description(
			"Idempotently install an MCP server entry for claude-code, claude-desktop, cursor, or vscode.",
		)
		.requiredOption("--command <cmd>", "Executable command")
		.option("--args <csv>", "Comma-separated command arguments")
		.option("--config <path>", "Explicit config file path")
		.option("--json", "Emit JSON output")
		.action(
			(client: string, serverName: string, opts: Record<string, unknown>) => {
				if (!SUPPORTED_CLIENTS.has(client as SupportedClient)) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Unsupported MCP client '${client}'.`,
						false,
						"Use one of: claude-code, claude-desktop, cursor, vscode.",
					);
				}
				const res = installMcpClientConfig({
					client: client as SupportedClient,
					serverName,
					command: String(opts.command),
					args:
						typeof opts.args === "string"
							? opts.args
									.split(",")
									.map((s) => s.trim())
									.filter(Boolean)
							: [],
					configPath: typeof opts.config === "string" ? opts.config : undefined,
				});
				io.stdout(JSON.stringify(res, null, 2));
			},
		);

	program
		.command("eval <specId> <casesFile>")
		.description("Run EvalCase assertions with optional closed-loop auto-heal.")
		.option("--auto-heal", "Trigger heal + diff on SCHEMA_DRIFT")
		.option("--allow-writes", "Allow mutating operations")
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(
			async (
				specId: string,
				casesFile: string,
				opts: Record<string, unknown>,
			) => {
				const stateRoot =
					typeof opts.stateRoot === "string"
						? opts.stateRoot
						: resolveStateRoot();
				if (!existsSync(casesFile)) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Eval cases file not found: ${casesFile}`,
						false,
						"Provide an existing eval_cases.json file.",
					);
				}
				let raw: unknown;
				try {
					raw = JSON.parse(readFileSync(casesFile, "utf8"));
				} catch (error) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Eval cases file '${casesFile}' is not valid JSON.`,
						false,
						"Ensure the file contains a valid JSON array of EvalCase objects.",
						{ cause: error },
					);
				}
				if (!Array.isArray(raw)) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Eval cases file '${casesFile}' must contain a JSON array.`,
						false,
						"Wrap eval cases in a JSON array.",
					);
				}
				const cases: EvalCase[] = raw.map((c, idx) => {
					const parsed = EvalCaseSchema.safeParse(c);
					if (!parsed.success) {
						throw new ApigraftError(
							"VALIDATION_ERROR",
							`Invalid EvalCase at index ${idx}: ${parsed.error.issues[0]?.message ?? "schema error"}`,
							false,
							"Ensure every EvalCase has id, toolName, args, and expectOk.",
						);
					}
					return parsed.data;
				});
				const ctx = createRuntimeContext({
					stateRoot,
					allowLocal: opts.allowLocal === true,
				});
				const outcome = await runEval({
					mode: "direct",
					specId,
					ctx,
					cases,
					autoHeal: opts.autoHeal === true,
					allowWrites: opts.allowWrites === true,
				});
				io.stdout(JSON.stringify(outcome, null, 2));
				const effectiveRate =
					outcome.report.postHealPassRate ?? outcome.report.passRate;
				if (effectiveRate < 1) {
					process.exitCode = exitCodeForError("VALIDATION_ERROR");
				}
			},
		);

	program
		.command("mock")
		.description("Start deterministic 127.0.0.1 HTTP + MCP mock server.")
		.option("--spec <specIdOrFile>", "Saved specId or GraftSpec JSON file")
		.option("--har <file>", "HAR 1.2 JSON file")
		.option("--port <n>", "Loopback port")
		.option("--state-root <dir>", "State root override")
		.action(async (opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			let spec: GraftSpec | undefined;
			if (typeof opts.spec === "string") {
				spec = existsSync(opts.spec)
					? GraftSpecSchema.parse(JSON.parse(readFileSync(opts.spec, "utf8")))
					: new SpecStore(stateRoot).load(opts.spec);
			}
			const harJson =
				typeof opts.har === "string"
					? readFileSync(opts.har, "utf8")
					: undefined;
			const handle = await startMockServer({
				spec,
				harJson,
				port: parseIntOption(opts.port, "--port"),
			});
			io.stdout(JSON.stringify({ url: handle.url, port: handle.port }));
		});

	program
		.command("serve")
		.description("Start hardened 127.0.0.1 REST + OpenAPI 3.1 server.")
		.option("--port <n>", "Loopback port")
		.option("--token <token>", "Explicit bearer token")
		.option("--allow-local", "Allow loopback/private upstream URLs")
		.option("--allow-writes", "Allow mutating operations via POST /call")
		.option("--state-root <dir>", "State root override")
		.action(async (opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const handle = await startHttpServer({
				stateRoot,
				port: parseIntOption(opts.port, "--port"),
				bearerToken: typeof opts.token === "string" ? opts.token : undefined,
				allowLocal: opts.allowLocal === true,
				allowWrites: opts.allowWrites === true,
			});
			io.stdout(
				JSON.stringify({
					url: handle.url,
					port: handle.port,
					bearerToken: handle.bearerToken,
				}),
			);
		});

	program
		.command("mcp")
		.description("Start built-in apigraft MCP server (stdio or loopback http).")
		.option("--transport <transport>", "stdio|http", "stdio")
		.option("--port <n>", "Loopback port for http transport")
		.option("--allow-local", "Allow loopback/private upstream URLs")
		.option("--allow-writes", "Allow mutating operations")
		.option("--state-root <dir>", "State root override")
		.action(async (opts: Record<string, unknown>) => {
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const baseOpts = {
				stateRoot,
				allowLocal: opts.allowLocal === true,
				allowWrites: opts.allowWrites === true,
			};
			if (opts.transport === "http") {
				const handle = await startBuiltinMcpHttp({
					...baseOpts,
					port: parseIntOption(opts.port, "--port"),
				});
				io.stdout(JSON.stringify({ url: handle.url, port: handle.port }));
			} else {
				await startBuiltinMcpStdio(baseOpts);
			}
		});

	program
		.command("vault <action> [authRef]")
		.description("Manage sealed local credentials (list|set|delete).")
		.option(
			"--value-env <envName>",
			"Environment variable holding secret value",
		)
		.option("--key <fieldName>", "Vault field name (default: token)", "token")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(
			(
				action: string,
				authRef: string | undefined,
				opts: Record<string, unknown>,
			) => {
				const stateRoot =
					typeof opts.stateRoot === "string"
						? opts.stateRoot
						: resolveStateRoot();
				const vault = new SealedVault(stateRoot);
				if (action === "list") {
					io.stdout(JSON.stringify({ refs: vault.list() }, null, 2));
					return;
				}
				if (!authRef) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						"authRef is required for vault set/delete.",
						false,
						"Pass <authRef> after the vault action.",
					);
				}
				if (action === "set") {
					const envName =
						typeof opts.valueEnv === "string" ? opts.valueEnv : "";
					const secret = envName ? process.env[envName] : undefined;
					if (!secret) {
						throw new ApigraftError(
							"VALIDATION_ERROR",
							`Environment variable '${envName || "<unset>"}' is empty or missing.`,
							false,
							"Set the secret in an env var and pass --value-env <ENV_NAME>.",
						);
					}
					const fieldKey = String(opts.key ?? "token");
					vault.set(authRef, { [fieldKey]: secret });
					io.stdout(JSON.stringify({ ok: true, authRef, stored: true }));
					return;
				}
				if (action === "delete") {
					vault.delete(authRef);
					io.stdout(JSON.stringify({ ok: true, authRef, deleted: true }));
					return;
				}
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Unsupported vault action '${action}'.`,
					false,
					"Use one of: list, set, delete.",
				);
			},
		);

	return program;
}

/** Runs the apigraft CLI with argv and returns a deterministic process exit code. */
export async function runCli(
	argv: string[] = process.argv,
	io: CliIo = DEFAULT_IO,
): Promise<number> {
	process.exitCode = undefined;
	const program = createCliProgram(io);
	program.exitOverride();
	try {
		await program.parseAsync(argv);
		return typeof process.exitCode === "number" ? process.exitCode : 0;
	} catch (err) {
		if (err instanceof CommanderError) {
			if (
				err.code === "commander.helpDisplayed" ||
				err.code === "commander.version"
			) {
				return 0;
			}
			return exitCodeForError("VALIDATION_ERROR");
		}
		const apiErr =
			err instanceof ApigraftError
				? err
				: new ApigraftError(
						"INTERNAL_ERROR",
						err instanceof Error ? err.message : "Unexpected CLI error",
						false,
						"Run with --help or inspect runtime logs.",
						{ cause: err },
					);
		if (argv.includes("--json")) {
			io.stderr(
				JSON.stringify(
					{
						ok: false,
						code: apiErr.code,
						message: apiErr.message,
						retryable: apiErr.retryable,
						nextStep: apiErr.nextStep,
					},
					null,
					2,
				),
			);
		} else {
			io.stderr(
				`[${apiErr.code}] ${apiErr.message}\nNext step: ${apiErr.nextStep}`,
			);
		}
		return apiErr.exitCode;
	}
}
