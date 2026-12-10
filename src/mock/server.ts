import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { ensureGroupedSpec } from "../compile/sdk-ts.js";
import { ApigraftError } from "../contracts/envelopes.js";
import type { GraftSpec, OperationSpec } from "../contracts/graft-spec.js";
import { graftSpecToMcpTools } from "../grade/target.js";
import { parseHar } from "../learn/har.js";
import { InboundRateLimiter } from "../runtime/rate-limit.js";

export interface MockServerOptions {
	spec?: GraftSpec;
	harJson?: string;
	port?: number;
	maxRequestsPerMin?: number;
}

export interface MockServerHandle {
	url: string;
	port: number;
	host: "127.0.0.1";
	close: () => Promise<void>;
}

interface HttpFixture {
	method: string;
	pathTemplate: string;
	regex: RegExp;
	paramNames: string[];
	queryParams?: Record<string, string>;
	status: number;
	body: unknown;
	opId?: string;
}

const LOOPBACK_HOST_REGEX = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
const MAX_BODY_BYTES = 1024 * 1024;

function escapeRegex(str: string): string {
	return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function compilePathTemplate(pathTemplate: string): {
	regex: RegExp;
	paramNames: string[];
} {
	const paramNames: string[] = [];
	const parts = pathTemplate.split("/").map((seg) => {
		const m = seg.match(/^\{([^}]+)\}$/);
		if (m?.[1]) {
			paramNames.push(m[1]);
			return "([^/]+)";
		}
		return escapeRegex(seg);
	});
	return {
		regex: new RegExp(`^${parts.join("/")}$`),
		paramNames,
	};
}

function synthesizeFromSchema(
	schema: Record<string, unknown> | undefined,
	pathParams: Record<string, string>,
	depth = 0,
): unknown {
	if (!schema || depth > 4) {
		return { ok: true };
	}
	if (schema.type === "string") return "mock";
	if (schema.type === "integer" || schema.type === "number") return 1;
	if (schema.type === "boolean") return true;
	if (schema.type === "array") {
		const itemSchema =
			schema.items && typeof schema.items === "object"
				? (schema.items as Record<string, unknown>)
				: undefined;
		return [synthesizeFromSchema(itemSchema, pathParams, depth + 1)];
	}
	if (
		schema.type === "object" &&
		schema.properties &&
		typeof schema.properties === "object"
	) {
		const out: Record<string, unknown> = {};
		for (const [k, rawProp] of Object.entries(
			schema.properties as Record<string, unknown>,
		)) {
			if (Object.hasOwn(pathParams, k)) {
				out[k] = pathParams[k];
			} else if (rawProp && typeof rawProp === "object") {
				out[k] = synthesizeFromSchema(
					rawProp as Record<string, unknown>,
					pathParams,
					depth + 1,
				);
			}
		}
		return out;
	}
	return { ok: true };
}

function applyPathParams(
	data: unknown,
	pathParams: Record<string, string>,
): unknown {
	if (!data || typeof data !== "object") return data;
	if (Array.isArray(data)) {
		return data.map((item) => applyPathParams(item, pathParams));
	}
	const out: Record<string, unknown> = { ...(data as Record<string, unknown>) };
	for (const [k, v] of Object.entries(pathParams)) {
		if (Object.hasOwn(out, k)) {
			out[k] = v;
		}
	}
	return out;
}

function toSnakeCase(raw: string): string {
	return raw
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[^a-z0-9_]+/g, "_")
		.replace(/^_+|_+$/g, "");
}

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	if (status === 204 || status === 205) {
		res.writeHead(status, { "cache-control": "no-store" });
		res.end();
		return;
	}
	res.writeHead(status, {
		"content-type": "application/json",
		"cache-control": "no-store",
	});
	res.end(JSON.stringify(body));
}

async function readBodyLimited(req: IncomingMessage): Promise<string> {
	const chunks: Buffer[] = [];
	let total = 0;
	for await (const chunk of req) {
		const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(String(chunk));
		total += buf.length;
		if (total > MAX_BODY_BYTES) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				"Request body exceeded 1 MB limit.",
				false,
				"Send a smaller request payload.",
			);
		}
		chunks.push(buf);
	}
	return Buffer.concat(chunks).toString("utf8");
}

function buildFixturesFromSpec(spec: GraftSpec): HttpFixture[] {
	return spec.operations.map((op: OperationSpec) => {
		const { regex, paramNames } = compilePathTemplate(op.pathTemplate);
		const body = synthesizeFromSchema(op.responseSchema, {});
		return {
			method: op.method,
			pathTemplate: op.pathTemplate,
			regex,
			paramNames,
			status: op.examples[0]?.expectedStatus ?? 200,
			body,
			opId: op.opId,
		};
	});
}

function buildFixturesFromHar(harJson: string): HttpFixture[] {
	const parsed = parseHar(harJson);
	return parsed.exchanges.map((ex) => {
		const pathname = new URL(ex.url).pathname;
		return {
			method: ex.method,
			pathTemplate: pathname,
			regex: new RegExp(`^${escapeRegex(pathname)}$`),
			paramNames: [],
			queryParams: ex.queryParams,
			status: ex.responseStatus,
			body: ex.responseBody,
		};
	});
}

function resolveGroupedOpId(
	spec: GraftSpec | undefined,
	toolName: string,
	args: Record<string, unknown>,
): string | null {
	if (!spec) return null;
	const group = spec.toolGroups.find(
		(g) => g.grouped && g.toolName === toolName,
	);
	if (!group) return null;
	const action = typeof args.action === "string" ? args.action : "";
	const op = spec.operations.find(
		(o) => group.operationIds.includes(o.opId) && o.action === action,
	);
	return op?.opId ?? null;
}

function matchHttpFixture(
	fixtures: HttpFixture[],
	method: string,
	pathname: string,
	searchParams: URLSearchParams,
): { fixture: HttpFixture; pathParams: Record<string, string> } | null {
	let bestMatch: {
		fixture: HttpFixture;
		pathParams: Record<string, string>;
		score: number;
	} | null = null;

	for (const fixture of fixtures) {
		if (fixture.method !== method) continue;
		const match = pathname.match(fixture.regex);
		if (!match) continue;

		let score = 0;
		if (fixture.queryParams) {
			const entries = Object.entries(fixture.queryParams);
			let allMatch = true;
			for (const [k, v] of entries) {
				if (searchParams.get(k) === v) {
					score += 2;
				} else {
					allMatch = false;
				}
			}
			if (entries.length > 0 && !allMatch) {
				score -= 1;
			}
		}

		const pathParams: Record<string, string> = {};
		fixture.paramNames.forEach((name, idx) => {
			const val = match[idx + 1];
			if (val !== undefined) {
				pathParams[name] = decodeURIComponent(val);
			}
		});

		if (!bestMatch || score > bestMatch.score) {
			bestMatch = { fixture, pathParams, score };
		}
	}

	return bestMatch
		? { fixture: bestMatch.fixture, pathParams: bestMatch.pathParams }
		: null;
}

/**
 * Starts a hardened deterministic HTTP + MCP loopback mock server on 127.0.0.1
 * derived from a GraftSpec and/or redacted HAR 1.2 archive.
 */
export async function startMockServer(
	options: MockServerOptions,
): Promise<MockServerHandle> {
	if (!options.spec && !options.harJson) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"startMockServer requires at least one of 'spec' or 'harJson'.",
			false,
			"Provide a GraftSpec or HAR 1.2 JSON string.",
		);
	}

	const groupedSpec = options.spec
		? ensureGroupedSpec(options.spec)
		: undefined;
	const fixtures: HttpFixture[] = [
		...(groupedSpec ? buildFixturesFromSpec(groupedSpec) : []),
		...(options.harJson ? buildFixturesFromHar(options.harJson) : []),
	];
	const tools = groupedSpec ? graftSpecToMcpTools(groupedSpec) : [];
	const rateLimiter = new InboundRateLimiter({
		maxRequests: options.maxRequestsPerMin ?? 600,
		windowMs: 60_000,
	});

	const server = createServer(async (req, res) => {
		try {
			const host = req.headers.host ?? "";
			if (!LOOPBACK_HOST_REGEX.test(host)) {
				sendJson(res, 403, { error: "Forbidden host header" });
				return;
			}

			try {
				rateLimiter.consume(req.socket.remoteAddress ?? "127.0.0.1");
			} catch {
				sendJson(res, 429, { error: "Rate limit exceeded" });
				return;
			}

			const reqUrl = new URL(req.url ?? "/", "http://127.0.0.1");
			const pathname = reqUrl.pathname;
			const method = (req.method ?? "GET").toUpperCase();

			if (
				method === "GET" &&
				(pathname === "/healthz/live" || pathname === "/healthz/ready")
			) {
				sendJson(res, 200, { ok: true, status: "ready" });
				return;
			}

			if (method === "GET" && pathname === "/.well-known/mcp.json") {
				sendJson(res, 200, {
					schemaVersion: 1,
					name: groupedSpec?.specId ?? "mock-server",
					version: groupedSpec?.version ?? "1.0.0",
					tools,
				});
				return;
			}

			if (method === "POST" && pathname === "/mcp") {
				let rawBody: string;
				try {
					rawBody = await readBodyLimited(req);
				} catch {
					sendJson(res, 413, { error: "Payload too large" });
					return;
				}
				let parsedRpc: unknown;
				try {
					parsedRpc = JSON.parse(rawBody);
				} catch {
					sendJson(res, 400, {
						jsonrpc: "2.0",
						id: null,
						error: { code: -32700, message: "Parse error" },
					});
					return;
				}
				if (
					!parsedRpc ||
					typeof parsedRpc !== "object" ||
					Array.isArray(parsedRpc)
				) {
					sendJson(res, 400, {
						jsonrpc: "2.0",
						id: null,
						error: { code: -32600, message: "Invalid Request" },
					});
					return;
				}
				const rpc = parsedRpc as {
					id?: unknown;
					method?: unknown;
					params?: unknown;
				};
				if (rpc.id === undefined) {
					sendJson(res, 204, null);
					return;
				}

				if (rpc.method === "initialize") {
					sendJson(res, 200, {
						jsonrpc: "2.0",
						id: rpc.id ?? null,
						result: {
							protocolVersion: "2024-11-05",
							capabilities: { tools: {} },
							serverInfo: {
								name: groupedSpec?.specId ?? "apigraft-mock",
								version: groupedSpec?.version ?? "1.0.0",
							},
						},
					});
					return;
				}

				if (rpc.method === "tools/list") {
					sendJson(res, 200, {
						jsonrpc: "2.0",
						id: rpc.id ?? null,
						result: { tools },
					});
					return;
				}

				if (rpc.method === "tools/call") {
					const params =
						rpc.params &&
						typeof rpc.params === "object" &&
						!Array.isArray(rpc.params)
							? (rpc.params as Record<string, unknown>)
							: {};
					const toolName = String(params.name ?? "");
					const args =
						params.arguments &&
						typeof params.arguments === "object" &&
						!Array.isArray(params.arguments)
							? (params.arguments as Record<string, unknown>)
							: {};
					const groupedOpId = resolveGroupedOpId(groupedSpec, toolName, args);
					const matched = fixtures.find(
						(f) =>
							f.opId &&
							(f.opId === (groupedOpId ?? toolName) ||
								toSnakeCase(f.opId) === toolName),
					);
					if (!matched) {
						sendJson(res, 200, {
							jsonrpc: "2.0",
							id: rpc.id ?? null,
							result: {
								isError: true,
								content: [
									{
										type: "text",
										text: JSON.stringify({
											error: `Unknown tool '${toolName}'`,
										}),
									},
								],
							},
						});
						return;
					}
					const pathArgs: Record<string, string> = {};
					for (const pName of matched.paramNames) {
						if (args[pName] !== undefined) {
							pathArgs[pName] = String(args[pName]);
						}
					}
					const payload = applyPathParams(matched.body, pathArgs);
					sendJson(res, 200, {
						jsonrpc: "2.0",
						id: rpc.id ?? null,
						result: {
							content: [{ type: "text", text: JSON.stringify(payload) }],
						},
					});
					return;
				}

				sendJson(res, 200, {
					jsonrpc: "2.0",
					id: rpc.id ?? null,
					error: {
						code: -32601,
						message: `Method not found: ${String(rpc.method)}`,
					},
				});
				return;
			}

			const matched = matchHttpFixture(
				fixtures,
				method,
				pathname,
				reqUrl.searchParams,
			);
			if (matched) {
				const payload = applyPathParams(
					matched.fixture.body,
					matched.pathParams,
				);
				sendJson(res, matched.fixture.status, payload);
				return;
			}

			sendJson(res, 404, {
				error: `No mock fixture for ${method} ${pathname}`,
			});
		} catch (err) {
			if (!res.headersSent) {
				sendJson(res, 500, {
					error: err instanceof Error ? err.message : "Internal mock error",
				});
			}
		}
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
	});

	const address = server.address();
	const port =
		address && typeof address === "object" ? address.port : (options.port ?? 0);

	return {
		host: "127.0.0.1",
		port,
		url: `http://127.0.0.1:${port}`,
		close: () =>
			new Promise<void>((resolve, reject) => {
				server.close((err) => (err ? reject(err) : resolve()));
			}),
	};
}
