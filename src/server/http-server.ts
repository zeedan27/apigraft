import { randomBytes, timingSafeEqual } from "node:crypto";
import {
	createServer,
	type IncomingMessage,
	type ServerResponse,
} from "node:http";
import { ApigraftError, CallRequestSchema } from "../contracts/envelopes.js";
import type { GraftSpec } from "../contracts/graft-spec.js";
import { createRuntimeContext, executeCall } from "../runtime/executor.js";
import { InboundRateLimiter } from "../runtime/rate-limit.js";
import { resolveStateRoot } from "../storage/paths.js";

export interface HttpServerOptions {
	stateRoot?: string;
	port?: number;
	bearerToken?: string;
	allowLocal?: boolean;
	allowWrites?: boolean;
	maxRequestsPerMin?: number;
}

export interface HttpServerHandle {
	host: "127.0.0.1";
	port: number;
	url: string;
	bearerToken: string;
	close: () => Promise<void>;
}

const LOOPBACK_HOST_REGEX = /^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i;
const MAX_BODY_BYTES = 1024 * 1024;

function sendJson(res: ServerResponse, status: number, body: unknown): void {
	res.writeHead(status, {
		"content-type": "application/json",
		"cache-control": "no-store",
	});
	res.end(JSON.stringify(body));
}

function isAuthorized(req: IncomingMessage, expectedToken: string): boolean {
	const header = req.headers.authorization;
	if (typeof header !== "string" || !header.startsWith("Bearer ")) {
		return false;
	}
	const actual = Buffer.from(header.slice("Bearer ".length), "utf8");
	const expected = Buffer.from(expectedToken, "utf8");
	if (actual.length !== expected.length) {
		return false;
	}
	return timingSafeEqual(actual, expected);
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
				"Send a smaller JSON payload.",
			);
		}
		chunks.push(buf);
	}
	return Buffer.concat(chunks).toString("utf8");
}

/** Builds an OpenAPI 3.1.0 document describing the loopback server and loaded specs. */
export function buildOpenApiDocument(
	specs: GraftSpec[],
): Record<string, unknown> {
	return {
		openapi: "3.1.0",
		info: {
			title: "apigraft Loopback Runtime API",
			version: "0.1.0",
			description:
				"Localhost REST gateway for executing GraftSpec operations and reading cursors.",
		},
		servers: [{ url: "http://127.0.0.1" }],
		components: {
			securitySchemes: {
				bearerAuth: {
					type: "http",
					scheme: "bearer",
				},
			},
		},
		security: [{ bearerAuth: [] }],
		paths: {
			"/healthz/live": {
				get: {
					summary: "Liveness probe",
					security: [],
					responses: { "200": { description: "Service is live" } },
				},
			},
			"/healthz/ready": {
				get: {
					summary: "Readiness probe",
					security: [],
					responses: { "200": { description: "Service is ready" } },
				},
			},
			"/specs": {
				get: {
					summary: "List saved GraftSpecs",
					responses: { "200": { description: "List of specIds" } },
				},
			},
			"/specs/{specId}": {
				get: {
					summary: "Get a GraftSpec by ID",
					parameters: [
						{
							name: "specId",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"200": { description: "GraftSpec JSON" },
						"404": { description: "Spec not found" },
					},
				},
			},
			"/call": {
				post: {
					summary: "Execute a GraftSpec operation",
					requestBody: {
						required: true,
						content: {
							"application/json": {
								schema: {
									type: "object",
									required: ["specId", "opId", "args"],
									properties: {
										specId: { type: "string" },
										opId: { type: "string" },
										args: { type: "object" },
									},
								},
							},
						},
					},
					responses: { "200": { description: "CallEnvelope result" } },
				},
			},
			"/result/{cursorId}": {
				get: {
					summary: "Read a continuation cursor payload",
					parameters: [
						{
							name: "cursorId",
							in: "path",
							required: true,
							schema: { type: "string" },
						},
					],
					responses: {
						"200": { description: "Stored cursor payload" },
						"404": { description: "Cursor not found or expired" },
					},
				},
			},
		},
		"x-loadedSpecs": specs.map((s) => ({
			specId: s.specId,
			revision: s.revision,
			operationCount: s.operations.length,
		})),
	};
}

/**
 * Starts the hardened 127.0.0.1 loopback REST + OpenAPI 3.1 server (`apigraft serve`).
 */
export async function startHttpServer(
	options: HttpServerOptions = {},
): Promise<HttpServerHandle> {
	const stateRoot = options.stateRoot ?? resolveStateRoot();
	const ctx = createRuntimeContext({
		stateRoot,
		allowLocal: options.allowLocal ?? false,
	});
	const bearerToken = options.bearerToken ?? randomBytes(24).toString("hex");
	const rateLimiter = new InboundRateLimiter({
		maxRequests: options.maxRequestsPerMin ?? 240,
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

			const urlObj = new URL(req.url ?? "/", "http://127.0.0.1");
			const pathname = urlObj.pathname;
			const method = (req.method ?? "GET").toUpperCase();

			if (
				method === "GET" &&
				(pathname === "/healthz/live" || pathname === "/healthz/ready")
			) {
				sendJson(res, 200, { ok: true, status: "ready" });
				return;
			}

			if (!isAuthorized(req, bearerToken)) {
				sendJson(res, 401, {
					error: "Unauthorized: missing or invalid bearer token",
				});
				return;
			}

			if (method === "GET" && pathname === "/openapi.json") {
				const specs = ctx.store.list().map((id) => ctx.store.load(id));
				sendJson(res, 200, buildOpenApiDocument(specs));
				return;
			}

			if (method === "GET" && pathname === "/specs") {
				sendJson(res, 200, { specs: ctx.store.list() });
				return;
			}

			const specMatch = pathname.match(/^\/specs\/([^/]+)$/);
			if (method === "GET" && specMatch?.[1]) {
				let specId: string;
				try {
					specId = decodeURIComponent(specMatch[1]);
				} catch {
					sendJson(res, 400, {
						error: "Malformed specId encoding",
						code: "VALIDATION_ERROR",
					});
					return;
				}
				try {
					const spec = ctx.store.load(specId);
					sendJson(res, 200, spec);
				} catch (err) {
					if (err instanceof ApigraftError && err.code === "SPEC_NOT_FOUND") {
						sendJson(res, 404, { error: err.message, code: err.code });
					} else if (
						err instanceof ApigraftError &&
						(err.code === "VALIDATION_ERROR" || err.code === "PATH_VIOLATION")
					) {
						sendJson(res, 400, { error: err.message, code: err.code });
					} else {
						throw err;
					}
				}
				return;
			}

			const cursorMatch = pathname.match(/^\/result\/([^/]+)$/);
			if (method === "GET" && cursorMatch?.[1]) {
				let cursorId: string;
				try {
					cursorId = decodeURIComponent(cursorMatch[1]);
				} catch {
					sendJson(res, 400, {
						error: "Malformed cursorId encoding",
						code: "VALIDATION_ERROR",
					});
					return;
				}
				try {
					const data = ctx.cursors.readCursor(cursorId);
					sendJson(res, 200, { ok: true, cursorId, data });
				} catch (err) {
					if (err instanceof ApigraftError) {
						sendJson(res, 404, { error: err.message, code: err.code });
					} else {
						throw err;
					}
				}
				return;
			}

			if (method === "POST" && pathname === "/call") {
				let rawBody: string;
				try {
					rawBody = await readBodyLimited(req);
				} catch {
					sendJson(res, 413, { error: "Payload too large" });
					return;
				}
				let parsedBody: unknown;
				try {
					parsedBody = JSON.parse(rawBody);
				} catch {
					sendJson(res, 400, { error: "Invalid JSON body" });
					return;
				}
				const reqCheck = CallRequestSchema.safeParse(parsedBody);
				if (!reqCheck.success) {
					sendJson(res, 400, {
						error: reqCheck.error.issues[0]?.message ?? "Invalid CallRequest",
					});
					return;
				}
				const envelope = await executeCall(
					{
						...reqCheck.data,
						allowWrites:
							(options.allowWrites ?? false) &&
							(reqCheck.data.allowWrites ?? false),
					},
					ctx,
				);
				sendJson(res, 200, envelope);
				return;
			}

			sendJson(res, 404, { error: `Not found: ${method} ${pathname}` });
		} catch (err) {
			if (!res.headersSent) {
				sendJson(res, 500, {
					error: err instanceof Error ? err.message : "Internal server error",
				});
			}
		}
	});

	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
	});

	const addr = server.address();
	const port =
		addr && typeof addr === "object" ? addr.port : (options.port ?? 0);

	return {
		host: "127.0.0.1",
		port,
		url: `http://127.0.0.1:${port}`,
		bearerToken,
		close: () =>
			new Promise<void>((resolve, reject) => {
				server.close((err) => (err ? reject(err) : resolve()));
			}),
	};
}
