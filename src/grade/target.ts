import { spawn } from "node:child_process";
import { existsSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { ApigraftError } from "../contracts/envelopes.js";
import {
	type GraftSpec,
	GraftSpecSchema,
	type OperationSpec,
} from "../contracts/graft-spec.js";
import { type DnsLookupFn, safeFetch } from "../security/ssrf.js";
import type { McpToolDefinition } from "./rules.js";

export interface LoadTargetOptions {
	allowLocal?: boolean;
	timeoutMs?: number;
	lookupFn?: DnsLookupFn;
	stdioCommand?: string[];
}

function isRecord(val: unknown): val is Record<string, unknown> {
	return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function opToInputSchema(op: OperationSpec): Record<string, unknown> {
	const properties: Record<string, unknown> = {};
	const required: string[] = [];

	for (const param of op.params) {
		properties[param.name] = {
			...param.schema,
			description: param.description,
		};
		if (param.required) {
			required.push(param.name);
		}
	}

	if (op.requestBodySchema) {
		properties.body = {
			...op.requestBodySchema,
			description: "Request JSON payload",
		};
	}

	return {
		type: "object",
		properties,
		...(required.length > 0 ? { required } : {}),
	};
}

function toSnakeCase(raw: string): string {
	const cleaned = raw
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[^a-z0-9_]+/g, "_")
		.replace(/^_+|_+$/g, "");
	return /^[a-z]/.test(cleaned) ? cleaned : `op_${cleaned}`;
}

/** Converts a GraftSpec into McpToolDefinition[] honoring CRUD toolGroups. */
export function graftSpecToMcpTools(spec: GraftSpec): McpToolDefinition[] {
	const opMap = new Map(spec.operations.map((op) => [op.opId, op]));
	const groupedOpIds = new Set<string>();
	const tools: McpToolDefinition[] = [];

	for (const group of spec.toolGroups) {
		if (!group.grouped) {
			continue;
		}
		const ops = group.operationIds
			.map((id) => opMap.get(id))
			.filter((o): o is OperationSpec => Boolean(o));
		if (ops.length === 0) {
			continue;
		}
		for (const op of ops) {
			groupedOpIds.add(op.opId);
		}

		const actions = Array.from(new Set(ops.map((o) => o.action)));
		const mergedProps: Record<string, unknown> = {
			action: {
				type: "string",
				description: `Action to perform on ${group.resource}.`,
				enum: actions,
			},
		};
		for (const op of ops) {
			for (const param of op.params) {
				if (!mergedProps[param.name]) {
					mergedProps[param.name] = {
						...param.schema,
						description: param.description,
					};
				}
			}
			if (op.requestBodySchema && !mergedProps.body) {
				mergedProps.body = {
					...op.requestBodySchema,
					description: `JSON payload for ${group.resource} operations`,
				};
			}
		}

		tools.push({
			name: group.toolName,
			description: `Manage ${group.resource} resources (${actions.join(", ")}).`,
			inputSchema: {
				type: "object",
				properties: mergedProps,
				required: ["action"],
			},
			annotations: {
				readOnlyHint: ops.every((o) => o.annotations.readOnlyHint),
				destructiveHint: ops.some((o) => o.annotations.destructiveHint),
				idempotentHint: ops.every((o) => o.annotations.idempotentHint),
				openWorldHint: true,
			},
		});
	}

	for (const op of spec.operations) {
		if (groupedOpIds.has(op.opId)) {
			continue;
		}
		tools.push({
			name: toSnakeCase(op.opId),
			description: op.description,
			inputSchema: opToInputSchema(op),
			annotations: { ...op.annotations },
		});
	}

	return tools;
}

function parseToolsPayload(raw: unknown): McpToolDefinition[] {
	const specCheck = GraftSpecSchema.safeParse(raw);
	if (specCheck.success) {
		return graftSpecToMcpTools(specCheck.data);
	}

	const list = Array.isArray(raw)
		? raw
		: isRecord(raw) && Array.isArray(raw.tools)
			? raw.tools
			: null;

	if (!list) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Target JSON does not contain a 'tools' array or valid GraftSpec.",
			false,
			"Provide a tools.json array, { tools: [...] }, or a GraftSpec JSON file.",
		);
	}

	return list
		.filter((item): item is Record<string, unknown> => isRecord(item))
		.map((item) => ({
			name: typeof item.name === "string" ? item.name : "unnamed_tool",
			description:
				typeof item.description === "string" ? item.description : undefined,
			inputSchema: isRecord(item.inputSchema) ? item.inputSchema : undefined,
			annotations: isRecord(item.annotations)
				? (item.annotations as McpToolDefinition["annotations"])
				: undefined,
		}));
}

function loadFromStdio(
	argv: string[],
	timeoutMs = 5_000,
): Promise<McpToolDefinition[]> {
	const [cmd, ...args] = argv;
	if (!cmd) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Empty stdio MCP command.",
			false,
			"Provide a valid executable and arguments.",
		);
	}

	return new Promise((resolve, reject) => {
		const child = spawn(cmd, args, {
			shell: false,
			stdio: ["pipe", "pipe", "pipe"],
		});
		let stdout = "";
		let settled = false;
		const timer = setTimeout(() => {
			if (!settled) {
				settled = true;
				child.kill();
				reject(
					new ApigraftError(
						"UPSTREAM_TIMEOUT",
						`Stdio MCP server timed out after ${timeoutMs}ms.`,
						false,
						"Verify the MCP server responds to JSON-RPC initialize and tools/list.",
					),
				);
			}
		}, timeoutMs);

		child.stdout.on("data", (chunk: Buffer) => {
			stdout += chunk.toString("utf8");
			if (stdout.length > 2 * 1024 * 1024) {
				settled = true;
				clearTimeout(timer);
				child.kill();
				reject(
					new ApigraftError(
						"VALIDATION_ERROR",
						"Stdio MCP server output exceeded 2 MB cap.",
						false,
						"Reduce tool metadata size.",
					),
				);
				return;
			}
			for (const line of stdout.split(/\r?\n/)) {
				if (!line.trim()) continue;
				let msg: Record<string, unknown>;
				try {
					msg = JSON.parse(line) as Record<string, unknown>;
				} catch {
					continue;
				}
				if (msg.id === 2 && isRecord(msg.error)) {
					settled = true;
					clearTimeout(timer);
					child.kill();
					reject(
						new ApigraftError(
							"VALIDATION_ERROR",
							`Stdio MCP server returned JSON-RPC error: ${String(msg.error.message ?? "unknown error")}`,
							false,
							"Verify the MCP server implements tools/list.",
						),
					);
					return;
				}
				if (msg.id === 2 && isRecord(msg.result)) {
					settled = true;
					clearTimeout(timer);
					child.kill();
					try {
						resolve(parseToolsPayload(msg.result));
					} catch (err) {
						reject(err);
					}
					return;
				}
			}
		});

		child.on("close", (code) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				reject(
					new ApigraftError(
						"INTERNAL_ERROR",
						`Stdio MCP server exited prematurely (code ${code ?? "null"}) before responding to tools/list.`,
						false,
						"Verify the MCP server starts and speaks JSON-RPC over stdio.",
					),
				);
			}
		});

		child.on("error", (err) => {
			if (!settled) {
				settled = true;
				clearTimeout(timer);
				reject(
					new ApigraftError(
						"INTERNAL_ERROR",
						`Failed to spawn stdio MCP server '${cmd}': ${err.message}`,
						false,
						"Check that the command exists and is executable.",
						{ cause: err },
					),
				);
			}
		});

		const initMsg = `${JSON.stringify({
			jsonrpc: "2.0",
			id: 1,
			method: "initialize",
			params: {
				protocolVersion: "2024-11-05",
				capabilities: {},
				clientInfo: { name: "apigraft-grader", version: "0.1.0" },
			},
		})}\n`;
		const listMsg = `${JSON.stringify({
			jsonrpc: "2.0",
			id: 2,
			method: "tools/list",
			params: {},
		})}\n`;
		child.stdin.write(initMsg);
		child.stdin.write(listMsg);
	});
}

/** Loads MCP tool definitions from a file, directory, HTTP(S) URL, or stdio command. */
export async function loadToolsFromTarget(
	target: string,
	options: LoadTargetOptions = {},
): Promise<McpToolDefinition[]> {
	if (options.stdioCommand && options.stdioCommand.length > 0) {
		return loadFromStdio(options.stdioCommand, options.timeoutMs);
	}

	if (/^https?:\/\//i.test(target)) {
		const res = await safeFetch(target, {
			allowLocal: options.allowLocal ?? false,
			timeoutMs: options.timeoutMs ?? 10_000,
			lookupFn: options.lookupFn,
		});
		if (!res.ok) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Failed to fetch MCP tools from '${target}' (HTTP ${res.status}).`,
				res.status >= 500,
				"Ensure the target URL serves tools.json or /.well-known/mcp.json.",
			);
		}
		const text = await res.text();
		try {
			return parseToolsPayload(JSON.parse(text));
		} catch (err) {
			if (err instanceof ApigraftError) {
				throw err;
			}
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Target URL '${target}' did not return valid JSON.`,
				false,
				"Ensure the target URL serves valid JSON tools.json or /.well-known/mcp.json.",
				{ cause: err },
			);
		}
	}

	if (!existsSync(target)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Grade target does not exist: ${target}`,
			false,
			"Provide an existing tools.json, GraftSpec JSON, directory, or URL.",
		);
	}

	const stat = statSync(target);
	const filePath = stat.isDirectory()
		? existsSync(join(target, "tools.json"))
			? join(target, "tools.json")
			: join(target, ".well-known", "mcp.json")
		: target;

	if (!existsSync(filePath)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`No tools.json or .well-known/mcp.json found in directory: ${target}`,
			false,
			"Point to a tools.json file or compiled MCP directory.",
		);
	}

	try {
		const parsed = JSON.parse(readFileSync(filePath, "utf8")) as unknown;
		return parseToolsPayload(parsed);
	} catch (err) {
		if (err instanceof ApigraftError) {
			throw err;
		}
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Failed to parse JSON in '${filePath}'.`,
			false,
			"Ensure the target file contains valid JSON.",
			{ cause: err },
		);
	}
}
