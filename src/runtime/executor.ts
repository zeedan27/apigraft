import {
	ApigraftError,
	type ApigraftErrorCode,
	type CallEnvelope,
	CallEnvelopeSchema,
	type CallRequest,
	CallRequestSchema,
} from "../contracts/envelopes.js";
import type { GraftSpec, OperationSpec } from "../contracts/graft-spec.js";
import { extractHtmlBlockBySource } from "../ingest/html.js";
import {
	type BrowserLoader,
	detectChallengeOrAuthWall,
} from "../learn/index.js";
import { RuntimeLogger } from "../security/logger.js";
import { type DnsLookupFn, safeFetch } from "../security/ssrf.js";
import { SealedVault } from "../security/vault.js";
import { resolveStateRoot } from "../storage/paths.js";
import { SpecStore } from "../storage/spec-store.js";
import { healOperation } from "./healer.js";
import {
	CursorStore,
	extractByPointer,
	projectFields,
	SnapshotStore,
} from "./projection.js";
import { OriginRateLimiter, ResponseTtlCache } from "./rate-limit.js";

export interface RuntimeContext {
	store: SpecStore;
	vault: SealedVault;
	logger: RuntimeLogger;
	cursors: CursorStore;
	snapshots: SnapshotStore;
	rateLimiter: OriginRateLimiter;
	cache: ResponseTtlCache;
	allowLocal: boolean;
	timeoutMs: number;
	lookupFn?: DnsLookupFn;
	browserLoader?: BrowserLoader;
	cdpUrl?: string;
}

export interface CreateRuntimeContextOptions {
	stateRoot?: string;
	store?: SpecStore;
	vault?: SealedVault;
	logger?: RuntimeLogger;
	cursors?: CursorStore;
	snapshots?: SnapshotStore;
	rateLimiter?: OriginRateLimiter;
	cache?: ResponseTtlCache;
	allowLocal?: boolean;
	timeoutMs?: number;
	lookupFn?: DnsLookupFn;
	browserLoader?: BrowserLoader;
	cdpUrl?: string;
}

/** Creates a wired RuntimeContext with default local stores, vault, logger, and limiters. */
export function createRuntimeContext(
	options: CreateRuntimeContextOptions = {},
): RuntimeContext {
	const stateRoot = options.stateRoot ?? resolveStateRoot();
	return {
		store: options.store ?? new SpecStore(stateRoot),
		vault: options.vault ?? new SealedVault(stateRoot),
		logger: options.logger ?? new RuntimeLogger(stateRoot),
		cursors: options.cursors ?? new CursorStore(stateRoot),
		snapshots: options.snapshots ?? new SnapshotStore(stateRoot),
		rateLimiter: options.rateLimiter ?? new OriginRateLimiter(),
		cache: options.cache ?? new ResponseTtlCache(),
		allowLocal: options.allowLocal ?? false,
		timeoutMs: options.timeoutMs ?? 15_000,
		lookupFn: options.lookupFn,
		browserLoader: options.browserLoader,
		cdpUrl: options.cdpUrl,
	};
}

function buildAuthHeaders(
	spec: GraftSpec,
	vault: SealedVault,
): Record<string, string> {
	if (spec.auth.kind === "none" || !spec.auth.authRef) {
		return {};
	}
	const creds = vault.get(spec.auth.authRef);
	if (spec.auth.kind === "bearer") {
		const token = creds.token ?? creds.value ?? "";
		if (!token) {
			throw new ApigraftError(
				"AUTH_REQUIRED",
				`Vault entry '${spec.auth.authRef}' is missing 'token'.`,
				false,
				`Set token via 'apigraft vault set ${spec.auth.authRef}'.`,
			);
		}
		return {
			[spec.auth.headerName ?? "Authorization"]: token.startsWith("Bearer ")
				? token
				: `Bearer ${token}`,
		};
	}
	if (spec.auth.kind === "api-key" || spec.auth.kind === "custom-header") {
		const val = creds.apiKey ?? creds.token ?? creds.value ?? "";
		if (!val) {
			throw new ApigraftError(
				"AUTH_REQUIRED",
				`Vault entry '${spec.auth.authRef}' is missing 'apiKey' or 'value'.`,
				false,
				`Set credential via 'apigraft vault set ${spec.auth.authRef}'.`,
			);
		}
		return { [spec.auth.headerName ?? "X-API-Key"]: val };
	}
	if (spec.auth.kind === "cookie-vault") {
		const cookie = creds.cookie ?? creds.value ?? "";
		if (!cookie) {
			throw new ApigraftError(
				"AUTH_REQUIRED",
				`Vault entry '${spec.auth.authRef}' is missing 'cookie'.`,
				false,
				`Set cookie via 'apigraft vault set ${spec.auth.authRef}'.`,
			);
		}
		return { Cookie: cookie };
	}
	return {};
}

function buildTargetUrlAndHeaders(
	spec: GraftSpec,
	op: OperationSpec,
	args: Record<string, unknown>,
	authHeaders: Record<string, string>,
): { url: string; headers: Record<string, string>; body?: string } {
	let path = op.pathTemplate;
	const urlObj = new URL(spec.baseUrl);
	const headers: Record<string, string> = {
		accept: op.extraction.htmlSource
			? "text/html,application/xhtml+xml"
			: "application/json",
		...authHeaders,
	};

	for (const param of op.params) {
		const rawVal = args[param.name];
		if (rawVal === undefined || rawVal === null) {
			if (param.required) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Missing required ${param.location} parameter '${param.name}' for '${op.opId}'.`,
					false,
					`Supply '${param.name}' in call arguments.`,
				);
			}
			continue;
		}
		const strVal = String(rawVal);
		if (param.location === "path") {
			path = path.replace(`{${param.name}}`, encodeURIComponent(strVal));
		} else if (param.location === "query") {
			urlObj.searchParams.set(param.name, strVal);
		} else if (param.location === "header") {
			headers[param.name] = strVal;
		} else if (param.location === "cookie") {
			const pair = `${encodeURIComponent(param.name)}=${encodeURIComponent(strVal)}`;
			headers.Cookie = headers.Cookie ? `${headers.Cookie}; ${pair}` : pair;
		}
	}

	const basePath = urlObj.pathname.replace(/\/+$/, "");
	urlObj.pathname = `${basePath}${path}`;

	let body: string | undefined;
	if (op.method !== "GET" && args.body !== undefined) {
		headers["content-type"] = "application/json";
		body =
			typeof args.body === "string" ? args.body : JSON.stringify(args.body);
	}

	return { url: urlObj.toString(), headers, body };
}

function parseUpstreamJson(rawText: string, xssiPrefix?: string): unknown {
	let cleaned = rawText;
	if (xssiPrefix && cleaned.startsWith(xssiPrefix)) {
		cleaned = cleaned.slice(xssiPrefix.length);
	} else {
		for (const prefix of [")]}',\n", ")]}',\r\n", "while(1);"]) {
			if (cleaned.startsWith(prefix)) {
				cleaned = cleaned.slice(prefix.length);
				break;
			}
		}
	}
	return JSON.parse(cleaned);
}

function buildErrorEnvelope(
	opId: string,
	specRevision: number,
	latencyMs: number,
	tier: 1 | 2 | 3 | null,
	err: ApigraftError,
	heal: CallEnvelope["heal"] = null,
): CallEnvelope {
	return CallEnvelopeSchema.parse({
		schemaVersion: 1,
		ok: false,
		status: "error",
		code: err.code,
		tier,
		opId,
		specRevision,
		latencyMs,
		truncated: false,
		cursorId: null,
		changes: null,
		heal,
		data: null,
		error: {
			code: err.code,
			message: err.message,
			retryable: err.retryable,
			nextStep: err.nextStep,
		},
	});
}

/**
 * Executes an operation through Tier 1 (HTTP) -> Tier 2 (rescan) -> Tier 3 (browser),
 * returning a validated CallEnvelope with projection, cursoring, changes, and pre-redacted logging.
 */
export async function executeCall(
	rawRequest: CallRequest,
	ctx: RuntimeContext = createRuntimeContext(),
): Promise<CallEnvelope> {
	const startedAt = Date.now();
	const parsedReq = CallRequestSchema.safeParse(rawRequest);
	if (!parsedReq.success) {
		const err = new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid call request: ${parsedReq.error.issues[0]?.message ?? "invalid format"}`,
			false,
			"Provide valid specId, opId, and args.",
		);
		return buildErrorEnvelope(rawRequest.opId ?? "", 0, 0, null, err);
	}
	const req = parsedReq.data;

	let spec: GraftSpec | undefined;
	let op: OperationSpec | undefined;
	let healMeta: CallEnvelope["heal"] = null;
	try {
		spec = ctx.store.load(req.specId);
		op = spec.operations.find((o) => o.opId === req.opId);
		if (!op) {
			throw new ApigraftError(
				"OP_NOT_FOUND",
				`Operation '${req.opId}' not found in spec '${req.specId}'.`,
				false,
				`Check available operations in '${req.specId}'.`,
			);
		}

		if (!op.annotations.readOnlyHint && !req.allowWrites) {
			throw new ApigraftError(
				"WRITE_NOT_ALLOWED",
				`Operation '${op.opId}' is not read-only and requires allowWrites (--allow-writes).`,
				false,
				"Re-run with --allow-writes if you intend to mutate remote state.",
			);
		}

		const cacheKey = `${spec.specId}:${spec.revision}:${op.opId}:${JSON.stringify(req.args)}`;
		if (op.annotations.readOnlyHint && req.maxAgeMs && req.maxAgeMs > 0) {
			const cached = ctx.cache.get(cacheKey);
			if (cached.hit) {
				const projected = projectFields(cached.value, req.fields);
				const capped = ctx.cursors.capAndStore(
					projected,
					req.maxBytes ?? 32_768,
				);
				const changes = req.changes
					? ctx.snapshots.diffAndSave(spec.specId, op.opId, projected)
					: null;
				const latencyMs = Date.now() - startedAt;
				ctx.logger.log({
					event: "call.cache_hit",
					specId: spec.specId,
					opId: op.opId,
					code: "OK",
					latencyMs,
					message: `Cache hit for ${op.opId}`,
				});
				return CallEnvelopeSchema.parse({
					schemaVersion: 1,
					ok: true,
					status: "ok",
					code: "OK",
					tier: 1,
					opId: op.opId,
					specRevision: spec.revision,
					latencyMs,
					truncated: capped.truncated,
					cursorId: capped.cursorId,
					changes,
					heal: null,
					data: capped.data,
					error: null,
				});
			}
		}

		const authHeaders = buildAuthHeaders(spec, ctx.vault);
		const target = buildTargetUrlAndHeaders(spec, op, req.args, authHeaders);
		const origin = new URL(target.url).origin;
		ctx.rateLimiter.consume(origin);

		let activeTier: 1 | 2 | 3 = 1;
		let activeSpec = spec;
		let extractedData: unknown;

		const res = await safeFetch(target.url, {
			method: op.method,
			headers: target.headers,
			body: target.body,
			allowLocal: ctx.allowLocal,
			timeoutMs: ctx.timeoutMs,
			lookupFn: ctx.lookupFn,
		});

		const bodyText = await res.text();
		const wall = detectChallengeOrAuthWall({
			status: res.status,
			url: target.url,
			headers: Object.fromEntries(res.headers.entries()),
			bodyText,
		});
		if (wall === "CHALLENGE_BLOCKED") {
			throw new ApigraftError(
				"CHALLENGE_BLOCKED",
				`Anti-bot challenge encountered calling '${op.opId}'.`,
				false,
				"Do not bypass challenges; verify authorization.",
			);
		}
		if (wall === "AUTH_REQUIRED") {
			throw new ApigraftError(
				"AUTH_REQUIRED",
				`Authentication required calling '${op.opId}' (HTTP ${res.status}).`,
				false,
				"Refresh credentials in the vault.",
			);
		}

		const shouldHeal =
			op.annotations.readOnlyHint &&
			(req.maxTier ?? 3) >= 2 &&
			(res.status === 404 || res.status === 410);

		if (shouldHeal) {
			healMeta = {
				attempted: true,
				succeeded: false,
				previousRevision: spec.revision,
				newRevision: spec.revision,
				strategy: null,
			};
			const healed = await healOperation(spec, op, {
				store: ctx.store,
				maxTier: req.maxTier ?? 3,
				allowLocal: ctx.allowLocal,
				timeoutMs: ctx.timeoutMs,
				headers: authHeaders,
				lookupFn: ctx.lookupFn,
				browserLoader: ctx.browserLoader,
				cdpUrl: ctx.cdpUrl,
			});
			activeSpec = healed.spec;
			op = healed.operation;
			activeTier = healed.strategy === "tier2-rescan" ? 2 : 3;
			healMeta = {
				attempted: true,
				succeeded: true,
				previousRevision: healed.previousRevision,
				newRevision: healed.newRevision,
				strategy: healed.strategy,
			};
			extractedData = extractByPointer(
				healed.probedData,
				op.extraction.rootPointer,
			);
		} else if (!res.ok) {
			const code: ApigraftErrorCode =
				res.status === 429 ? "RATE_LIMITED" : "SCHEMA_DRIFT";
			throw new ApigraftError(
				code,
				`Upstream returned HTTP ${res.status} for '${op.opId}'.`,
				res.status === 429 || res.status >= 500,
				"Inspect endpoint status or run 'apigraft heal'.",
			);
		} else if (
			res.status === 204 ||
			res.status === 205 ||
			bodyText.trim() === ""
		) {
			extractedData = null;
		} else {
			let parsedBody: unknown;
			try {
				if (op.extraction.htmlSource) {
					const htmlData = extractHtmlBlockBySource(
						bodyText,
						op.extraction.htmlSource,
					);
					if (htmlData === undefined) {
						throw new Error(
							`HTML block ${op.extraction.htmlSource.kind}[${op.extraction.htmlSource.selectorIndex ?? 0}] not found`,
						);
					}
					parsedBody = htmlData;
				} else {
					parsedBody = parseUpstreamJson(bodyText, op.extraction.xssiPrefix);
				}
			} catch (parseErr) {
				if (op.annotations.readOnlyHint && (req.maxTier ?? 3) >= 2) {
					healMeta = {
						attempted: true,
						succeeded: false,
						previousRevision: spec.revision,
						newRevision: spec.revision,
						strategy: null,
					};
					const healed = await healOperation(spec, op, {
						store: ctx.store,
						maxTier: req.maxTier ?? 3,
						allowLocal: ctx.allowLocal,
						timeoutMs: ctx.timeoutMs,
						headers: authHeaders,
						lookupFn: ctx.lookupFn,
						browserLoader: ctx.browserLoader,
						cdpUrl: ctx.cdpUrl,
					});
					activeSpec = healed.spec;
					op = healed.operation;
					activeTier = healed.strategy === "tier2-rescan" ? 2 : 3;
					healMeta = {
						attempted: true,
						succeeded: true,
						previousRevision: healed.previousRevision,
						newRevision: healed.newRevision,
						strategy: healed.strategy,
					};
					parsedBody = healed.probedData;
				} else {
					throw new ApigraftError(
						"SCHEMA_DRIFT",
						op.extraction.htmlSource
							? `Expected HTML structured block '${op.extraction.htmlSource.kind}' was missing for '${op.opId}'.`
							: `Upstream response for '${op.opId}' was not valid JSON.`,
						false,
						"Verify upstream response format or run 'apigraft heal'.",
						{ cause: parseErr },
					);
				}
			}
			extractedData = extractByPointer(parsedBody, op.extraction.rootPointer);
		}

		if (op.annotations.readOnlyHint && req.maxAgeMs && req.maxAgeMs > 0) {
			ctx.cache.set(cacheKey, extractedData, req.maxAgeMs);
		}

		const projected = projectFields(extractedData, req.fields);
		const changes = req.changes
			? ctx.snapshots.diffAndSave(activeSpec.specId, op.opId, projected)
			: null;
		const capped = ctx.cursors.capAndStore(projected, req.maxBytes ?? 32_768);
		const latencyMs = Date.now() - startedAt;

		ctx.logger.log({
			event: "call.ok",
			specId: activeSpec.specId,
			opId: op.opId,
			code: "OK",
			latencyMs,
			message: `Executed ${op.opId} at tier ${activeTier}`,
		});

		return CallEnvelopeSchema.parse({
			schemaVersion: 1,
			ok: true,
			status: "ok",
			code: "OK",
			tier: activeTier,
			opId: op.opId,
			specRevision: activeSpec.revision,
			latencyMs,
			truncated: capped.truncated,
			cursorId: capped.cursorId,
			changes,
			heal: healMeta,
			data: capped.data,
			error: null,
		});
	} catch (err) {
		const latencyMs = Date.now() - startedAt;
		let apiErr =
			err instanceof ApigraftError
				? err
				: new ApigraftError(
						"INTERNAL_ERROR",
						err instanceof Error ? err.message : "Unexpected runtime error",
						false,
						"Check runtime logs for details.",
						{ cause: err },
					);
		if (apiErr.code === "UPSTREAM_TIMEOUT" && op?.annotations.readOnlyHint) {
			apiErr = new ApigraftError(
				"UPSTREAM_TIMEOUT",
				apiErr.message,
				true,
				apiErr.nextStep,
				{ cause: apiErr },
			);
		}
		ctx.logger.log({
			event: "call.error",
			specId: req.specId,
			opId: req.opId,
			code: apiErr.code,
			latencyMs,
			message: apiErr.message,
		});
		return buildErrorEnvelope(
			req.opId,
			spec ? spec.revision : 0,
			latencyMs,
			null,
			apiErr,
			healMeta,
		);
	}
}
