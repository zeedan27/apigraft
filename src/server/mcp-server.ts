import { createServer } from "node:http";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
	CallToolRequestSchema,
	ListToolsRequestSchema,
} from "@modelcontextprotocol/sdk/types.js";
import { compileSpec } from "../compile/install.js";
import {
	ApigraftError,
	CompileModeSchema,
	CompileTargetSchema,
	type EvalCase,
	EvalCaseSchema,
} from "../contracts/envelopes.js";
import { diffSpecs } from "../diff/index.js";
import { runEval } from "../eval/index.js";
import { gradeTools, type McpToolDefinition } from "../grade/rules.js";
import { loadToolsFromTarget } from "../grade/target.js";
import { searchOperationsBm25 } from "../runtime/bm25.js";
import { createRuntimeContext, executeCall } from "../runtime/executor.js";
import { healOperation } from "../runtime/healer.js";
import { InboundRateLimiter } from "../runtime/rate-limit.js";
import { resolveStateRoot } from "../storage/paths.js";

export interface BuiltinMcpOptions {
	stateRoot?: string;
	allowLocal?: boolean;
	allowWrites?: boolean;
}

export const BUILTIN_MCP_TOOLS: McpToolDefinition[] = [
	{
		name: "manage_specs",
		description:
			"List, search, inspect, diff, or self-heal saved GraftSpec definitions in the local spec store.",
		inputSchema: {
			type: "object",
			properties: {
				action: {
					type: "string",
					description: "Spec management action to execute.",
					enum: ["list", "search", "get", "diff", "heal"],
				},
				specId: {
					type: "string",
					description: "Target GraftSpec slug identifier.",
				},
				query: {
					type: "string",
					description: "BM25 keyword query for the search action.",
				},
				limit: {
					type: "integer",
					description: "Maximum number of search matches to return.",
				},
				opId: {
					type: "string",
					description: "Operation identifier for the heal action.",
				},
				fromRevision: {
					type: "integer",
					description: "Starting revision number for diff.",
				},
				toRevision: {
					type: "integer",
					description: "Ending revision number for diff.",
				},
			},
			required: ["action"],
		},
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: true,
		},
	},
	{
		name: "call_operation",
		description:
			"Execute an operation from a saved GraftSpec using the tiered self-healing runtime.",
		inputSchema: {
			type: "object",
			properties: {
				specId: {
					type: "string",
					description: "Saved GraftSpec slug identifier.",
				},
				opId: {
					type: "string",
					description: "Operation identifier to invoke.",
				},
				argsJson: {
					type: "string",
					description: "JSON-encoded object of operation arguments.",
				},
				fieldsCsv: {
					type: "string",
					description: "Comma-separated list of fields to project.",
				},
				changes: {
					type: "boolean",
					description: "Compare response against previous snapshot.",
				},
				maxAgeMs: {
					type: "integer",
					description: "Maximum local cache age in milliseconds.",
				},
				maxTier: {
					type: "integer",
					description: "Maximum execution tier allowed for fallback.",
					enum: [1, 2, 3],
				},
				maxBytes: {
					type: "integer",
					description: "Maximum response payload size before cursoring.",
				},
			},
			required: ["specId", "opId"],
		},
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: true,
		},
	},
	{
		name: "read_cursor_result",
		description:
			"Read a previously truncated response payload from the local continuation cursor store.",
		inputSchema: {
			type: "object",
			properties: {
				cursorId: {
					type: "string",
					description:
						"Continuation cursor identifier returned by a prior call.",
				},
			},
			required: ["cursorId"],
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	{
		name: "grade_mcp_target",
		description:
			"Grade an MCP tools file, directory, or GraftSpec against the 16 deterministic rules.",
		inputSchema: {
			type: "object",
			properties: {
				target: {
					type: "string",
					description:
						"Path to tools.json, GraftSpec JSON, or compiled folder.",
				},
				minScore: {
					type: "integer",
					description: "Optional minimum passing score threshold.",
				},
			},
			required: ["target"],
		},
		annotations: {
			readOnlyHint: true,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: true,
		},
	},
	{
		name: "compile_graft_spec",
		description:
			"Compile a saved GraftSpec into a standalone TypeScript or Python SDK or MCP package.",
		inputSchema: {
			type: "object",
			properties: {
				specId: {
					type: "string",
					description: "Saved GraftSpec slug identifier to compile.",
				},
				target: {
					type: "string",
					description: "Compilation target format.",
					enum: ["sdk-ts", "sdk-py", "mcp-ts", "mcp-py"],
				},
				outputDir: {
					type: "string",
					description: "Destination directory for generated package files.",
				},
				transport: {
					type: "string",
					description: "MCP server transport mode.",
					enum: ["stdio", "http"],
				},
				mode: {
					type: "string",
					description: "MCP tool layout mode for compilation.",
					enum: ["static", "meta"],
				},
			},
			required: ["specId", "target", "outputDir"],
		},
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: true,
			openWorldHint: false,
		},
	},
	{
		name: "run_spec_eval",
		description:
			"Run deterministic eval assertions against a saved GraftSpec with optional auto-heal.",
		inputSchema: {
			type: "object",
			properties: {
				specId: {
					type: "string",
					description: "Saved GraftSpec slug identifier to evaluate.",
				},
				casesJson: {
					type: "string",
					description: "JSON-encoded array of EvalCase objects.",
				},
				autoHeal: {
					type: "boolean",
					description: "Trigger closed-loop self-healing on schema drift.",
				},
			},
			required: ["specId", "casesJson"],
		},
		annotations: {
			readOnlyHint: false,
			destructiveHint: false,
			idempotentHint: false,
			openWorldHint: true,
		},
	},
];

function parseJsonObject(raw: unknown, label: string): Record<string, unknown> {
	if (raw === undefined || raw === null || raw === "") {
		return {};
	}
	if (typeof raw === "object" && !Array.isArray(raw)) {
		return raw as Record<string, unknown>;
	}
	if (typeof raw === "string") {
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Invalid JSON in ${label}.`,
				false,
				`Provide valid JSON object syntax for ${label}.`,
				{ cause: error },
			);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`${label} must decode to a JSON object.`,
				false,
				`Pass a JSON object for ${label}.`,
			);
		}
		return parsed as Record<string, unknown>;
	}
	throw new ApigraftError(
		"VALIDATION_ERROR",
		`Invalid ${label} argument.`,
		false,
		`Provide a JSON object string for ${label}.`,
	);
}

async function dispatchBuiltinTool(
	toolName: string,
	args: Record<string, unknown>,
	options: BuiltinMcpOptions,
): Promise<{
	isError?: boolean;
	content: Array<{ type: "text"; text: string }>;
}> {
	const stateRoot = options.stateRoot ?? resolveStateRoot();
	const ctx = createRuntimeContext({
		stateRoot,
		allowLocal: options.allowLocal ?? false,
	});

	try {
		if (toolName === "manage_specs") {
			const action = String(args.action ?? "");
			if (action === "list") {
				return {
					content: [
						{ type: "text", text: JSON.stringify({ specs: ctx.store.list() }) },
					],
				};
			}
			const specId = typeof args.specId === "string" ? args.specId.trim() : "";
			if (action === "search") {
				const query = typeof args.query === "string" ? args.query : "";
				if (args.limit !== undefined && typeof args.limit !== "number") {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Invalid BM25 search limit '${String(args.limit)}'.`,
						false,
						"Pass a positive integer (>= 1) for limit.",
					);
				}
				const limit = args.limit === undefined ? 10 : args.limit;
				const specs = specId
					? [ctx.store.load(specId)]
					: ctx.store.list().map((id) => ctx.store.load(id));
				const report = searchOperationsBm25(specs, query, limit);
				return { content: [{ type: "text", text: JSON.stringify(report) }] };
			}
			if (!specId) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					"specId is required for this manage_specs action.",
					false,
					"Provide specId.",
				);
			}
			if (action === "get") {
				const spec = ctx.store.load(specId);
				return { content: [{ type: "text", text: JSON.stringify(spec) }] };
			}
			if (action === "diff") {
				const fromRev = Number(args.fromRevision ?? 1);
				const toRev = Number(
					args.toRevision ?? ctx.store.load(specId).revision,
				);
				const report = diffSpecs(
					ctx.store.loadRevision(specId, fromRev),
					ctx.store.loadRevision(specId, toRev),
				);
				return { content: [{ type: "text", text: JSON.stringify(report) }] };
			}
			if (action === "heal") {
				const spec = ctx.store.load(specId);
				const opId = String(args.opId ?? "");
				const op = spec.operations.find((o) => o.opId === opId);
				if (!op) {
					throw new ApigraftError(
						"OP_NOT_FOUND",
						`Operation '${opId}' not found in '${specId}'.`,
						false,
						"Check available operations with manage_specs(action='get').",
					);
				}
				const healed = await healOperation(spec, op, {
					store: ctx.store,
					allowLocal: ctx.allowLocal,
					timeoutMs: ctx.timeoutMs,
				});
				return {
					content: [
						{
							type: "text",
							text: JSON.stringify({
								strategy: healed.strategy,
								previousRevision: healed.previousRevision,
								newRevision: healed.newRevision,
								pathTemplate: healed.operation.pathTemplate,
							}),
						},
					],
				};
			}
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Unsupported manage_specs action '${action}'.`,
				false,
				"Use one of: list, search, get, diff, heal.",
			);
		}

		if (toolName === "call_operation") {
			const parsedArgs = parseJsonObject(args.argsJson, "argsJson");
			const fields =
				typeof args.fieldsCsv === "string" && args.fieldsCsv.trim()
					? args.fieldsCsv
							.split(",")
							.map((s) => s.trim())
							.filter(Boolean)
					: undefined;
			const maxTierRaw = args.maxTier;
			const maxTier =
				maxTierRaw === 1 || maxTierRaw === 2 || maxTierRaw === 3
					? maxTierRaw
					: undefined;
			const envelope = await executeCall(
				{
					specId: String(args.specId ?? ""),
					opId: String(args.opId ?? ""),
					args: parsedArgs,
					fields,
					changes: args.changes === true,
					maxAgeMs:
						typeof args.maxAgeMs === "number" ? args.maxAgeMs : undefined,
					maxTier,
					maxBytes:
						typeof args.maxBytes === "number" ? args.maxBytes : undefined,
					allowWrites: options.allowWrites ?? false,
				},
				ctx,
			);
			return {
				isError: !envelope.ok,
				content: [{ type: "text", text: JSON.stringify(envelope) }],
			};
		}

		if (toolName === "read_cursor_result") {
			const data = ctx.cursors.readCursor(String(args.cursorId ?? ""));
			return {
				content: [{ type: "text", text: JSON.stringify({ ok: true, data }) }],
			};
		}

		if (toolName === "grade_mcp_target") {
			const target = String(args.target ?? "");
			const minScore =
				typeof args.minScore === "number" ? args.minScore : undefined;
			const tools = await loadToolsFromTarget(target, {
				allowLocal: ctx.allowLocal,
			});
			const report = gradeTools(tools, { target, minScore });
			return { content: [{ type: "text", text: JSON.stringify(report) }] };
		}

		if (toolName === "compile_graft_spec") {
			const spec = ctx.store.load(String(args.specId ?? ""));
			const targetCheck = CompileTargetSchema.safeParse(args.target);
			if (!targetCheck.success) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Invalid compile target '${String(args.target ?? "")}'.`,
					false,
					"Use one of: sdk-ts, sdk-py, mcp-ts, mcp-py.",
				);
			}
			const outputDir = String(args.outputDir ?? "");
			const transport =
				args.transport === "http" || args.transport === "stdio"
					? args.transport
					: undefined;
			let mode: "static" | "meta" | undefined;
			if (args.mode !== undefined) {
				const modeCheck = CompileModeSchema.safeParse(args.mode);
				if (!modeCheck.success) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Invalid compile mode '${String(args.mode)}'.`,
						false,
						"Use one of: static, meta.",
					);
				}
				mode = modeCheck.data;
			}
			const manifest = compileSpec(spec, targetCheck.data, {
				outputDir,
				transport,
				mode,
			});
			return { content: [{ type: "text", text: JSON.stringify(manifest) }] };
		}

		if (toolName === "run_spec_eval") {
			const specId = String(args.specId ?? "");
			let parsedRaw: unknown;
			try {
				parsedRaw = JSON.parse(String(args.casesJson ?? "[]"));
			} catch (error) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					"Invalid JSON in casesJson.",
					false,
					"Provide a JSON array of EvalCase objects.",
					{ cause: error },
				);
			}
			if (!Array.isArray(parsedRaw)) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					"casesJson must be a JSON array.",
					false,
					"Provide an array of EvalCase objects.",
				);
			}
			const cases: EvalCase[] = parsedRaw.map((item, idx) => {
				const parsed = EvalCaseSchema.safeParse(item);
				if (!parsed.success) {
					throw new ApigraftError(
						"VALIDATION_ERROR",
						`Invalid EvalCase at index ${idx}: ${parsed.error.issues[0]?.message ?? "schema error"}`,
						false,
						"Ensure each EvalCase has id, toolName, args, and expectOk.",
					);
				}
				return parsed.data;
			});
			const result = await runEval({
				mode: "direct",
				specId,
				ctx,
				cases,
				autoHeal: args.autoHeal === true,
				allowWrites: options.allowWrites ?? false,
			});
			return { content: [{ type: "text", text: JSON.stringify(result) }] };
		}

		throw new ApigraftError(
			"OP_NOT_FOUND",
			`Unknown built-in MCP tool '${toolName}'.`,
			false,
			"Call tools/list to inspect available tools.",
		);
	} catch (err) {
		const apiErr =
			err instanceof ApigraftError
				? err
				: new ApigraftError(
						"INTERNAL_ERROR",
						err instanceof Error ? err.message : "Unexpected MCP tool error",
						false,
						"Inspect input parameters and runtime logs.",
						{ cause: err },
					);
		return {
			isError: true,
			content: [
				{
					type: "text",
					text: JSON.stringify({
						ok: false,
						code: apiErr.code,
						message: apiErr.message,
						retryable: apiErr.retryable,
						nextStep: apiErr.nextStep,
					}),
				},
			],
		};
	}
}

/** Creates the built-in apigraft MCP Server instance. */
export function createBuiltinMcpServer(
	options: BuiltinMcpOptions = {},
): Server {
	const server = new Server(
		{ name: "apigraft", version: "0.1.0" },
		{ capabilities: { tools: {} } },
	);

	server.setRequestHandler(ListToolsRequestSchema, async () => ({
		tools: BUILTIN_MCP_TOOLS,
	}));

	server.setRequestHandler(CallToolRequestSchema, async (req) => {
		const args = (req.params.arguments ?? {}) as Record<string, unknown>;
		return dispatchBuiltinTool(req.params.name, args, options);
	});

	return server;
}

/** Connects the built-in MCP server over stdio. */
export async function startBuiltinMcpStdio(
	options: BuiltinMcpOptions = {},
): Promise<Server> {
	const server = createBuiltinMcpServer(options);
	const transport = new StdioServerTransport();
	await server.connect(transport);
	return server;
}

/** Starts the built-in MCP server over hardened 127.0.0.1 HTTP JSON-RPC. */
export async function startBuiltinMcpHttp(
	options: BuiltinMcpOptions & { port?: number } = {},
): Promise<{
	host: "127.0.0.1";
	port: number;
	url: string;
	close: () => Promise<void>;
}> {
	const rateLimiter = new InboundRateLimiter({
		maxRequests: 240,
		windowMs: 60_000,
	});
	const hostRegex = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;

	const httpServer = createServer(async (req, res) => {
		try {
			const host = req.headers.host ?? "";
			if (!hostRegex.test(host)) {
				res.writeHead(403, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "Forbidden host header" }));
				return;
			}
			try {
				rateLimiter.consume(req.socket.remoteAddress ?? "127.0.0.1");
			} catch {
				res.writeHead(429, { "content-type": "application/json" });
				res.end(JSON.stringify({ error: "Rate limit exceeded" }));
				return;
			}

			const pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
			if (req.method === "GET" && pathname === "/healthz/live") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true, status: "ready" }));
				return;
			}
			if (req.method === "GET" && pathname === "/.well-known/mcp.json") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						schemaVersion: 1,
						name: "apigraft",
						version: "0.1.0",
						tools: BUILTIN_MCP_TOOLS,
					}),
				);
				return;
			}
			if (req.method === "POST" && pathname === "/mcp") {
				const chunks: Buffer[] = [];
				let total = 0;
				for await (const chunk of req) {
					const buf = Buffer.isBuffer(chunk)
						? chunk
						: Buffer.from(String(chunk));
					total += buf.length;
					if (total > 1024 * 1024) {
						res.writeHead(413, { "content-type": "application/json" });
						res.end(JSON.stringify({ error: "Payload too large" }));
						return;
					}
					chunks.push(buf);
				}
				let parsed: unknown;
				try {
					parsed = JSON.parse(Buffer.concat(chunks).toString("utf8"));
				} catch {
					res.writeHead(400, { "content-type": "application/json" });
					res.end(
						JSON.stringify({
							jsonrpc: "2.0",
							id: null,
							error: { code: -32700, message: "Parse error" },
						}),
					);
					return;
				}
				if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
					res.writeHead(400, { "content-type": "application/json" });
					res.end(
						JSON.stringify({
							jsonrpc: "2.0",
							id: null,
							error: { code: -32600, message: "Invalid Request" },
						}),
					);
					return;
				}
				const rpc = parsed as {
					id?: unknown;
					method?: unknown;
					params?: Record<string, unknown>;
				};
				if (rpc.id === undefined) {
					res.writeHead(204);
					res.end();
					return;
				}
				let result: unknown;
				if (rpc.method === "initialize") {
					result = {
						protocolVersion: "2024-11-05",
						capabilities: { tools: {} },
						serverInfo: { name: "apigraft", version: "0.1.0" },
					};
				} else if (rpc.method === "tools/list") {
					result = { tools: BUILTIN_MCP_TOOLS };
				} else if (rpc.method === "tools/call") {
					const p = rpc.params ?? {};
					result = await dispatchBuiltinTool(
						String(p.name ?? ""),
						(p.arguments ?? {}) as Record<string, unknown>,
						options,
					);
				} else {
					res.writeHead(200, { "content-type": "application/json" });
					res.end(
						JSON.stringify({
							jsonrpc: "2.0",
							id: rpc.id,
							error: {
								code: -32601,
								message: `Method not found: ${String(rpc.method)}`,
							},
						}),
					);
					return;
				}
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ jsonrpc: "2.0", id: rpc.id, result }));
				return;
			}

			res.writeHead(404, { "content-type": "application/json" });
			res.end(JSON.stringify({ error: "Not found" }));
		} catch (err) {
			if (!res.headersSent) {
				res.writeHead(500, { "content-type": "application/json" });
				res.end(
					JSON.stringify({
						error: err instanceof Error ? err.message : "Internal MCP error",
					}),
				);
			}
		}
	});

	await new Promise<void>((resolve, reject) => {
		httpServer.once("error", reject);
		httpServer.listen(options.port ?? 0, "127.0.0.1", () => resolve());
	});
	const addr = httpServer.address();
	const port =
		addr && typeof addr === "object" ? addr.port : (options.port ?? 0);

	return {
		host: "127.0.0.1",
		port,
		url: `http://127.0.0.1:${port}`,
		close: () =>
			new Promise<void>((resolve, reject) => {
				httpServer.close((err) => (err ? reject(err) : resolve()));
			}),
	};
}
