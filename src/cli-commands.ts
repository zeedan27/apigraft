import { existsSync, readFileSync } from "node:fs";
import { Command, CommanderError } from "commander";
import {
	ApigraftError,
	CompileModeSchema,
	CompileTargetSchema,
	type EvalCase,
	EvalCaseSchema,
	ExportOpenApiOptionsSchema,
	exitCodeForError,
	SupportedClientSchema,
} from "./contracts/envelopes.js";
import type { GraftSpec } from "./contracts/graft-spec.js";

export const APIGRAFT_VERSION = "0.1.0";

export interface CliIo {
	stdout: (text: string) => void;
	stderr: (text: string) => void;
}

const DEFAULT_IO: CliIo = {
	stdout: (text) => process.stdout.write(`${text}\n`),
	stderr: (text) => process.stderr.write(`${text}\n`),
};

function parseIntOption(
	raw: unknown,
	flagName: string,
	bounds?: { min?: number; max?: number },
): number | undefined {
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
	if (
		(bounds?.min !== undefined && n < bounds.min) ||
		(bounds?.max !== undefined && n > bounds.max)
	) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Out-of-range integer for ${flagName}: ${n}.`,
			false,
			`Pass an integer between ${bounds?.min ?? "-Infinity"} and ${bounds?.max ?? "Infinity"} for ${flagName}.`,
		);
	}
	return n;
}

function parseNonEmptyStringOption(
	raw: unknown,
	flagName: string,
): string | undefined {
	if (raw === undefined) return undefined;
	const trimmed = String(raw).trim();
	if (!trimmed) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid empty value for ${flagName}.`,
			false,
			`Pass a non-empty value for ${flagName}.`,
		);
	}
	return trimmed;
}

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
export function createCliProgram(
	io: CliIo = DEFAULT_IO,
	options: { jsonErrors?: boolean } = {},
): Command {
	const program = new Command();
	program
		.name("apigraft")
		.description(
			"Graft a self-healing API, typed SDK, and graded MCP server onto any website, spec, or codebase.",
		)
		.version(APIGRAFT_VERSION)
		.exitOverride()
		.configureOutput({
			writeOut: (str) => io.stdout(str.replace(/\n$/, "")),
			writeErr: (str) => io.stderr(str.replace(/\n$/, "")),
			...(options.jsonErrors ? { outputError: () => {} } : {}),
		})
		.addHelpText(
			"after",
			[
				"",
				"Quick Start:",
				"  $ apigraft ingest ./openapi.yaml --spec-id my-api --json",
				"  $ apigraft call my-api listItems --fields id,name --json",
				"  $ apigraft grade ./compiled-mcp --min-score 90 --format markdown",
				"  $ apigraft compile my-api --target mcp-ts --out ./compiled-mcp",
				"",
				"Exit Codes:",
				"  0  OK",
				"  1  Runtime, upstream, or internal error",
				"  2  Validation, missing spec/operation, or CLI usage error",
				"  3  Breaking contract diff detected (--fail-on-breaking)",
				"  4  Policy or security block (write safety, auth, challenge, SSRF, path, budget)",
			].join("\n"),
		);

	program
		.command("ingest <source>")
		.description(
			"Deterministically ingest OpenAPI, Swagger, GraphQL SDL, brief.yaml, HTML, or codebase routes.",
		)
		.option("--format <format>", "openapi|graphql|brief|codebase|html")
		.option("--spec-id <specId>", "Override generated specId")
		.option("--base-url <url>", "Override base URL")
		.option("--include <globs...>", "Include glob patterns for codebase scan")
		.option("--exclude <globs...>", "Exclude glob patterns for codebase scan")
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(async (source: string, opts: Record<string, unknown>) => {
			const [
				{ resolveStateRoot },
				{ SpecStore },
				{
					ingestBrief,
					ingestCodebase,
					ingestGraphql,
					ingestHtml,
					ingestOpenApi,
					ingestSource,
				},
			] = await Promise.all([
				import("./storage/paths.js"),
				import("./storage/spec-store.js"),
				import("./ingest/index.js"),
			]);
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
			} else if (
				fmt === "openapi" ||
				fmt === "graphql" ||
				fmt === "brief" ||
				fmt === "html"
			) {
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
							: fmt === "html"
								? ingestHtml(content, ingestOpts)
								: ingestBrief(content, ingestOpts);
			} else {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Unsupported ingest format '${fmt}'.`,
					false,
					"Use one of: openapi, graphql, brief, codebase, html.",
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
		.action(async (harFile: string, opts: Record<string, unknown>) => {
			if (!existsSync(harFile)) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`HAR file not found: ${harFile}`,
					false,
					"Provide an existing HAR 1.2 JSON file path.",
				);
			}
			const [{ resolveStateRoot }, { SpecStore }, { learnFromHar }] =
				await Promise.all([
					import("./storage/paths.js"),
					import("./storage/spec-store.js"),
					import("./learn/index.js"),
				]);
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
		.option("--channel <channel>", "Browser channel (e.g. msedge, chrome)")
		.option("--cdp <url>", "Attach to user Chrome CDP endpoint")
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(async (url: string, opts: Record<string, unknown>) => {
			const channel = parseNonEmptyStringOption(opts.channel, "--channel");
			const [{ resolveStateRoot }, { SpecStore }, { captureAndLearn }] =
				await Promise.all([
					import("./storage/paths.js"),
					import("./storage/spec-store.js"),
					import("./learn/index.js"),
				]);
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const spec = await captureAndLearn(url, {
				specId: typeof opts.specId === "string" ? opts.specId : undefined,
				channel,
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
		.option("--max-tier <n>", "1|2|3")
		.option("--allow-writes", "Allow non-readOnly operations")
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--max-age <ms>", "Local cache TTL in ms")
		.option("--changes", "Compute diff against previous snapshot")
		.option("--max-bytes <n>", "Maximum output bytes before cursoring")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(
			async (specId: string, opId: string, opts: Record<string, unknown>) => {
				const maxTierRaw = parseIntOption(opts.maxTier, "--max-tier");
				if (
					maxTierRaw !== undefined &&
					maxTierRaw !== 1 &&
					maxTierRaw !== 2 &&
					maxTierRaw !== 3
				) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Invalid --max-tier value '${String(opts.maxTier)}'.`,
						false,
						"Pass 1, 2, or 3 for --max-tier.",
					);
				}
				const maxAgeMs = parseIntOption(opts.maxAge, "--max-age");
				if (maxAgeMs !== undefined && maxAgeMs < 0) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Invalid --max-age value '${String(opts.maxAge)}'.`,
						false,
						"Pass a non-negative integer (>= 0) for --max-age.",
					);
				}
				const maxBytes = parseIntOption(opts.maxBytes, "--max-bytes");
				if (maxBytes !== undefined && maxBytes <= 0) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Invalid --max-bytes value '${String(opts.maxBytes)}'.`,
						false,
						"Pass a positive integer (> 0) for --max-bytes.",
					);
				}
				const [{ resolveStateRoot }, { createRuntimeContext, executeCall }] =
					await Promise.all([
						import("./storage/paths.js"),
						import("./runtime/executor.js"),
					]);
				const stateRoot =
					typeof opts.stateRoot === "string"
						? opts.stateRoot
						: resolveStateRoot();
				const ctx = createRuntimeContext({
					stateRoot,
					allowLocal: opts.allowLocal === true,
				});
				const maxTier = maxTierRaw;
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
						maxAgeMs,
						changes: opts.changes === true,
						maxBytes,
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
		.action(async (cursorId: string, opts: Record<string, unknown>) => {
			const [{ resolveStateRoot }, { createRuntimeContext }] =
				await Promise.all([
					import("./storage/paths.js"),
					import("./runtime/executor.js"),
				]);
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
		.option("--max-tier <n>", "2|3")
		.option("--allow-local", "Allow loopback/private URLs")
		.option(
			"--channel <channel>",
			"Browser channel for Tier 3 (e.g. msedge, chrome)",
		)
		.option("--cdp <url>", "Chrome CDP endpoint for Tier 3")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(
			async (specId: string, opId: string, opts: Record<string, unknown>) => {
				const maxTierRaw = parseIntOption(opts.maxTier, "--max-tier");
				if (maxTierRaw !== undefined && maxTierRaw !== 2 && maxTierRaw !== 3) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Invalid --max-tier value '${String(opts.maxTier)}'.`,
						false,
						"Pass 2 or 3 for --max-tier.",
					);
				}
				const browserChannel = parseNonEmptyStringOption(
					opts.channel,
					"--channel",
				);
				const [{ resolveStateRoot }, { SpecStore }, { healOperation }] =
					await Promise.all([
						import("./storage/paths.js"),
						import("./storage/spec-store.js"),
						import("./runtime/healer.js"),
					]);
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
				const maxTier = maxTierRaw ?? 3;
				const outcome = await healOperation(spec, op, {
					store,
					maxTier,
					allowLocal: opts.allowLocal === true,
					browserChannel,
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
		.command("grade [target]")
		.description(
			"Grade an MCP tools.json, GraftSpec, directory, URL, or stdio MCP server.",
		)
		.option("--min-score <n>", "Minimum passing score (0-100)")
		.option("--format <fmt>", "json|markdown|svg|shields", "json")
		.option(
			"--stdio <cmd>",
			"Stdio MCP server executable command (shell: false)",
		)
		.option(
			"--stdio-arg <arg>",
			"Repeatable argument for --stdio command",
			(val: string, prev: string[]) => [...prev, val],
			[] as string[],
		)
		.option("--allow-local", "Allow loopback/private URLs")
		.option("--json", "Emit JSON output")
		.action(
			async (target: string | undefined, opts: Record<string, unknown>) => {
				const minScore = parseIntOption(opts.minScore, "--min-score", {
					min: 0,
					max: 100,
				});
				const fmt = String(opts.format ?? "json");
				if (
					fmt !== "json" &&
					fmt !== "markdown" &&
					fmt !== "svg" &&
					fmt !== "shields"
				) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Unsupported grade format '${fmt}'.`,
						false,
						"Use one of: json, markdown, svg, shields.",
					);
				}
				const stdioCmd = parseNonEmptyStringOption(opts.stdio, "--stdio");
				const stdioArgs = Array.isArray(opts.stdioArg)
					? (opts.stdioArg as string[])
					: [];
				if (!stdioCmd && stdioArgs.length > 0) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						"--stdio-arg requires --stdio <cmd>.",
						false,
						"Pass --stdio <cmd> alongside --stdio-arg <arg>.",
					);
				}
				const trimmedTarget = target?.trim();
				if (!stdioCmd && !trimmedTarget) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						"Missing grade target or --stdio command.",
						false,
						"Provide <target> (file, directory, or URL) or --stdio <cmd>.",
					);
				}
				const [
					{ loadToolsFromTarget },
					{ gradeTools },
					{ formatGradeMarkdown, formatGradeShieldsJson, formatGradeSvgBadge },
				] = await Promise.all([
					import("./grade/target.js"),
					import("./grade/rules.js"),
					import("./grade/formatters.js"),
				]);
				const targetLabel = trimmedTarget || `stdio:${stdioCmd}`;
				const tools = await loadToolsFromTarget(trimmedTarget ?? "stdio", {
					allowLocal: opts.allowLocal === true,
					...(stdioCmd ? { stdioCommand: [stdioCmd, ...stdioArgs] } : {}),
				});
				const report = gradeTools(tools, { target: targetLabel, minScore });
				if (fmt === "markdown") io.stdout(formatGradeMarkdown(report));
				else if (fmt === "svg") io.stdout(formatGradeSvgBadge(report));
				else if (fmt === "shields") io.stdout(formatGradeShieldsJson(report));
				else io.stdout(JSON.stringify(report, null, 2));

				if (!report.passedMinScore) {
					process.exitCode = exitCodeForError("VALIDATION_ERROR");
				}
			},
		);

	program
		.command("diff <specId>")
		.description("Compare two revisions of a saved GraftSpec for drift.")
		.requiredOption("--from <rev>", "Source revision")
		.requiredOption("--to <rev>", "Target revision")
		.option("--fail-on-breaking", "Exit with code 3 on breaking changes")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(async (specId: string, opts: Record<string, unknown>) => {
			const fromRev = parseIntOption(opts.from, "--from");
			if (fromRev === undefined || fromRev < 1) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Invalid --from revision '${String(opts.from)}'.`,
					false,
					"Pass an integer >= 1 for --from.",
				);
			}
			const toRev = parseIntOption(opts.to, "--to");
			if (toRev === undefined || toRev < 1) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Invalid --to revision '${String(opts.to)}'.`,
					false,
					"Pass an integer >= 1 for --to.",
				);
			}
			const [
				{ resolveStateRoot },
				{ SpecStore },
				{ assertNoBreakingDiff, diffSpecs },
			] = await Promise.all([
				import("./storage/paths.js"),
				import("./storage/spec-store.js"),
				import("./diff/index.js"),
			]);
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const store = new SpecStore(stateRoot);
			const report = diffSpecs(
				store.loadRevision(specId, fromRev),
				store.loadRevision(specId, toRev),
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
		.option("--mode <mode>", "static|meta", "static")
		.option("--min-score <n>", "Minimum MCP grade score")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(async (specId: string, opts: Record<string, unknown>) => {
			const parsedTarget = CompileTargetSchema.safeParse(opts.target);
			if (!parsedTarget.success) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Unsupported compile target '${String(opts.target ?? "")}'.`,
					false,
					"Use one of: sdk-ts, sdk-py, mcp-ts, mcp-py.",
				);
			}
			const parsedMode = CompileModeSchema.safeParse(opts.mode ?? "static");
			if (!parsedMode.success) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Unsupported compile mode '${String(opts.mode ?? "")}'.`,
					false,
					"Use one of: static, meta.",
				);
			}
			if (
				opts.transport !== undefined &&
				opts.transport !== "stdio" &&
				opts.transport !== "http"
			) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Unsupported compile transport '${String(opts.transport)}'.`,
					false,
					"Use one of: stdio, http.",
				);
			}
			const minScore = parseIntOption(opts.minScore, "--min-score", {
				min: 0,
				max: 100,
			});
			const [{ resolveStateRoot }, { SpecStore }, { compileSpec }] =
				await Promise.all([
					import("./storage/paths.js"),
					import("./storage/spec-store.js"),
					import("./compile/install.js"),
				]);
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const spec = new SpecStore(stateRoot).load(specId);
			const manifest = compileSpec(spec, parsedTarget.data, {
				outputDir: String(opts.out),
				transport: opts.transport,
				mode: parsedMode.data,
				minScore,
			});
			io.stdout(JSON.stringify(manifest, null, 2));
		});

	program
		.command("export <specIdOrFile>")
		.description(
			"Export a GraftSpec as a standalone, secret-free OpenAPI 3.1.0 JSON or YAML document.",
		)
		.option("--format <format>", "json|yaml", "json")
		.option("--out <file>", "Output file path (omit to print to stdout)")
		.option("--state-root <dir>", "State root override")
		.option("--json", "Emit JSON output")
		.action(async (specIdOrFile: string, opts: Record<string, unknown>) => {
			const parsedExportOpts = ExportOpenApiOptionsSchema.safeParse({
				format: opts.format ?? "json",
				outPath: typeof opts.out === "string" ? opts.out : undefined,
			});
			if (!parsedExportOpts.success) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Unsupported export options: ${parsedExportOpts.error.issues[0]?.message ?? "invalid options"}`,
					false,
					"Use --format json|yaml and an optional non-empty --out path.",
				);
			}
			const [
				{ resolveStateRoot },
				{ SpecStore },
				{ GraftSpecSchema },
				{ exportOpenApiDocument },
			] = await Promise.all([
				import("./storage/paths.js"),
				import("./storage/spec-store.js"),
				import("./contracts/graft-spec.js"),
				import("./compile/openapi-export.js"),
			]);
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			let spec: GraftSpec;
			if (existsSync(specIdOrFile)) {
				let parsedJson: unknown;
				try {
					parsedJson = JSON.parse(readFileSync(specIdOrFile, "utf8"));
				} catch (error) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Failed to parse GraftSpec JSON file '${specIdOrFile}'.`,
						false,
						"Ensure the file contains valid GraftSpec JSON.",
						{ cause: error },
					);
				}
				const parsedSpec = GraftSpecSchema.safeParse(parsedJson);
				if (!parsedSpec.success) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Invalid GraftSpec in '${specIdOrFile}': ${parsedSpec.error.issues[0]?.message ?? "schema error"}`,
						false,
						"Provide a valid GraftSpec v1.0.0 JSON file.",
					);
				}
				spec = parsedSpec.data;
			} else {
				spec = new SpecStore(stateRoot).load(specIdOrFile);
			}
			const result = exportOpenApiDocument(spec, parsedExportOpts.data);
			if (result.outPath) {
				io.stdout(
					opts.json
						? JSON.stringify(
								{
									ok: true,
									format: result.format,
									outPath: result.outPath,
									operationCount: result.operationCount,
								},
								null,
								2,
							)
						: `Exported OpenAPI 3.1.0 (${result.format}, ${result.operationCount} ops) to ${result.outPath}`,
				);
			} else {
				io.stdout(result.content.replace(/\n$/, ""));
			}
		});

	program
		.command("install <client> <serverName>")
		.description(
			"Idempotently install an MCP server entry for claude-code, claude-desktop, cursor, vscode, gemini-cli, codex, windsurf, or cline.",
		)
		.requiredOption("--command <cmd>", "Executable command")
		.option("--args <csv>", "Comma-separated command arguments")
		.option("--config <path>", "Explicit config file path")
		.option("--json", "Emit JSON output")
		.action(
			async (
				client: string,
				serverName: string,
				opts: Record<string, unknown>,
			) => {
				const parsedClient = SupportedClientSchema.safeParse(client);
				if (!parsedClient.success) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Unsupported MCP client '${client}'.`,
						false,
						`Use one of: ${SupportedClientSchema.options.join(", ")}.`,
					);
				}
				const { installMcpClientConfig } = await import("./compile/install.js");
				const res = installMcpClientConfig({
					client: parsedClient.data,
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
		.option("--agent", "Run natural-language agent tool-selection evaluation")
		.option(
			"--provider-endpoint <url>",
			"OpenAI-compatible chat completions endpoint for --agent",
		)
		.option("--model <model>", "Model name for --agent")
		.option(
			"--api-key-env <envVar>",
			"Environment variable holding provider API key",
		)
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
				const isAgent = opts.agent === true;
				const endpoint = parseNonEmptyStringOption(
					opts.providerEndpoint,
					"--provider-endpoint",
				);
				const model = parseNonEmptyStringOption(opts.model, "--model");
				const apiKeyEnv =
					parseNonEmptyStringOption(opts.apiKeyEnv, "--api-key-env") ??
					"OPENAI_API_KEY";

				let apiKey: string | undefined;
				if (isAgent) {
					if (!endpoint || !/^https?:\/\//i.test(endpoint)) {
						throw new ApigraftError(
							"VALIDATION_ERROR",
							"eval --agent requires a valid http(s) --provider-endpoint <url>.",
							false,
							"Pass --provider-endpoint https://.../v1/chat/completions.",
						);
					}
					if (!model) {
						throw new ApigraftError(
							"VALIDATION_ERROR",
							"eval --agent requires --model <model>.",
							false,
							"Pass --model <modelName>.",
						);
					}
					apiKey = process.env[apiKeyEnv];
					if (!apiKey) {
						throw new ApigraftError(
							"VALIDATION_ERROR",
							`Environment variable '${apiKeyEnv}' is empty or missing for eval --agent.`,
							false,
							`Set ${apiKeyEnv} in your environment and retry.`,
						);
					}
				}

				const [{ resolveStateRoot }, { createRuntimeContext }, { runEval }] =
					await Promise.all([
						import("./storage/paths.js"),
						import("./runtime/executor.js"),
						import("./eval/index.js"),
					]);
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

				let agentOpts:
					| {
							mode: "agent";
							agentProvider: ReturnType<
								typeof import("./eval/agent.js").createHttpAgentProvider
							>;
							budget: InstanceType<
								typeof import("./security/logger.js").AiBudgetGuard
							>;
					  }
					| undefined;
				if (isAgent && endpoint && model && apiKey) {
					const [{ createHttpAgentProvider }, { AiBudgetGuard }] =
						await Promise.all([
							import("./eval/agent.js"),
							import("./security/logger.js"),
						]);
					agentOpts = {
						mode: "agent",
						agentProvider: createHttpAgentProvider({
							endpoint,
							apiKey,
							model,
							allowLocal: opts.allowLocal === true,
						}),
						budget: new AiBudgetGuard(stateRoot),
					};
				}

				const outcome = await runEval({
					mode: agentOpts ? "agent" : "direct",
					specId,
					ctx,
					cases,
					autoHeal: opts.autoHeal === true,
					allowWrites: opts.allowWrites === true,
					...(agentOpts
						? {
								agentProvider: agentOpts.agentProvider,
								budget: agentOpts.budget,
							}
						: {}),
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
			if (typeof opts.har === "string" && !existsSync(opts.har)) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`HAR file not found: ${opts.har}`,
					false,
					"Provide an existing HAR 1.2 JSON file path.",
				);
			}
			const [
				{ resolveStateRoot },
				{ SpecStore },
				{ GraftSpecSchema },
				{ startMockServer },
			] = await Promise.all([
				import("./storage/paths.js"),
				import("./storage/spec-store.js"),
				import("./contracts/graft-spec.js"),
				import("./mock/server.js"),
			]);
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
				port: parseIntOption(opts.port, "--port", { min: 0, max: 65535 }),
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
			const [{ resolveStateRoot }, { startHttpServer }] = await Promise.all([
				import("./storage/paths.js"),
				import("./server/http-server.js"),
			]);
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const handle = await startHttpServer({
				stateRoot,
				port: parseIntOption(opts.port, "--port", { min: 0, max: 65535 }),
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
		.option("--json", "Emit JSON output")
		.action(async (opts: Record<string, unknown>) => {
			const transport = String(opts.transport ?? "stdio");
			if (transport !== "stdio" && transport !== "http") {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Unsupported MCP transport '${transport}'.`,
					false,
					"Use one of: stdio, http.",
				);
			}
			const port = parseIntOption(opts.port, "--port", { min: 0, max: 65535 });
			const [
				{ resolveStateRoot },
				{ startBuiltinMcpHttp, startBuiltinMcpStdio },
			] = await Promise.all([
				import("./storage/paths.js"),
				import("./server/mcp-server.js"),
			]);
			const stateRoot =
				typeof opts.stateRoot === "string"
					? opts.stateRoot
					: resolveStateRoot();
			const baseOpts = {
				stateRoot,
				allowLocal: opts.allowLocal === true,
				allowWrites: opts.allowWrites === true,
			};
			if (transport === "http") {
				const handle = await startBuiltinMcpHttp({
					...baseOpts,
					port,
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
			async (
				action: string,
				authRef: string | undefined,
				opts: Record<string, unknown>,
			) => {
				const [{ resolveStateRoot }, { SealedVault }] = await Promise.all([
					import("./storage/paths.js"),
					import("./security/vault.js"),
				]);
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
	const wantsJson = argv.includes("--json");
	const program = createCliProgram(io, { jsonErrors: wantsJson });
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
			if (wantsJson) {
				io.stderr(
					JSON.stringify(
						{
							ok: false,
							code: "VALIDATION_ERROR",
							message: err.message.replace(/^error:\s*/i, ""),
							retryable: false,
							nextStep:
								"Run 'apigraft --help' or 'apigraft <command> --help' for valid syntax.",
						},
						null,
						2,
					),
				);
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
