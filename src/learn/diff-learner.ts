import { ApigraftError } from "../contracts/envelopes.js";
import type {
	AuthPolicy,
	GraftSpec,
	JsonSchemaObject,
	OperationExample,
	OperationSpec,
	ParamSpec,
} from "../contracts/graft-spec.js";
import {
	buildDescription,
	buildToolGroups,
	computeContentHash,
	dedupeOpId,
	defaultAnnotations,
	normalizeOpId,
	normalizeResource,
	slugifySpecId,
} from "../ingest/index.js";
import { assertNoSecretsInSpec, redactString } from "../security/redaction.js";
import type { SpecStore } from "../storage/spec-store.js";
import type { NormalizedExchange } from "./har.js";

export interface LearnOptions {
	specId?: string;
	name?: string;
	baseUrl?: string;
	locator?: string;
	auth?: AuthPolicy;
	persist?: boolean;
	store?: SpecStore;
}

function inferPrimitiveSchema(values: string[]): JsonSchemaObject {
	if (
		values.length > 0 &&
		values.every((v) => /^-?\d+$/.test(v) && Number.isSafeInteger(Number(v)))
	) {
		return { type: "integer" };
	}
	if (values.length > 0 && values.every((v) => /^-?\d+(?:\.\d+)?$/.test(v))) {
		return { type: "number" };
	}
	if (values.length > 0 && values.every((v) => v === "true" || v === "false")) {
		return { type: "boolean" };
	}
	return { type: "string" };
}

function inferJsonSchema(value: unknown): JsonSchemaObject {
	if (value === null) {
		return { type: "null" };
	}
	if (Array.isArray(value)) {
		return {
			type: "array",
			items: value.length > 0 ? inferJsonSchema(value[0]) : { type: "object" },
		};
	}
	if (typeof value === "object") {
		const properties: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			properties[k] = inferJsonSchema(v);
		}
		return { type: "object", properties };
	}
	if (typeof value === "number") {
		return { type: Number.isInteger(value) ? "integer" : "number" };
	}
	if (typeof value === "boolean") {
		return { type: "boolean" };
	}
	return { type: "string" };
}

function inferExtraction(body: unknown): {
	rootPointer: string;
	compactFields: string[];
} {
	if (!body || typeof body !== "object" || Array.isArray(body)) {
		return { rootPointer: "", compactFields: [] };
	}
	const record = body as Record<string, unknown>;
	for (const key of ["data", "items", "results", "records"]) {
		const candidate = record[key];
		if (
			Array.isArray(candidate) &&
			candidate[0] &&
			typeof candidate[0] === "object"
		) {
			return {
				rootPointer: `/${key}`,
				compactFields: Object.keys(
					candidate[0] as Record<string, unknown>,
				).slice(0, 8),
			};
		}
		if (
			candidate &&
			typeof candidate === "object" &&
			!Array.isArray(candidate)
		) {
			const nested = candidate as Record<string, unknown>;
			for (const subKey of ["items", "results", "records", "list"]) {
				const arr = nested[subKey];
				if (Array.isArray(arr) && arr[0] && typeof arr[0] === "object") {
					return {
						rootPointer: `/${key}/${subKey}`,
						compactFields: Object.keys(arr[0] as Record<string, unknown>).slice(
							0,
							8,
						),
					};
				}
			}
			return {
				rootPointer: `/${key}`,
				compactFields: Object.keys(nested).slice(0, 8),
			};
		}
	}
	return {
		rootPointer: "",
		compactFields: Object.keys(record).slice(0, 8),
	};
}

function matchesPathTemplate(
	template: string,
	pathname: string,
): Record<string, string> | null {
	const tParts = template.split("/").filter(Boolean);
	const pParts = pathname.split("/").filter(Boolean);
	if (tParts.length !== pParts.length) {
		return null;
	}
	const captured: Record<string, string> = {};
	for (let i = 0; i < tParts.length; i++) {
		const t = tParts[i] ?? "";
		const p = pParts[i] ?? "";
		if (t.startsWith("{") && t.endsWith("}")) {
			captured[t.slice(1, -1)] = p;
		} else if (t !== p) {
			return null;
		}
	}
	return captured;
}

/**
 * Deterministically learns an OperationSpec from >= 3 exchanges
 * (>= 2 learning examples + 1 held-out verification example).
 */
export function learnOperationFromExamples(
	examples: NormalizedExchange[],
	opIdOverride?: string,
): OperationSpec {
	if (examples.length < 3) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`learnOperationFromExamples requires at least 3 examples (2 learn + 1 verify), got ${examples.length}.`,
			false,
			"Provide at least 2 learning examples and 1 held-out verification example.",
		);
	}

	const learnSet = examples.slice(0, -1);
	const verifyEx = examples[examples.length - 1];
	const first = learnSet[0];
	if (!first || !verifyEx) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Missing learning or verification example.",
			false,
			"Provide >= 3 valid examples.",
		);
	}

	const method = first.method;
	const learnUrls = learnSet.map((e) => new URL(e.url));
	const segmentMatrix = learnUrls.map((u) =>
		u.pathname.split("/").filter(Boolean),
	);
	const segCount = segmentMatrix[0]?.length ?? 0;

	if (segmentMatrix.some((segs) => segs.length !== segCount)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Learning examples have incompatible URL path depths.",
			false,
			"Group examples with matching path structure before learning.",
		);
	}

	const templateParts: string[] = [];
	const params: ParamSpec[] = [];
	let paramIdx = 1;

	for (let i = 0; i < segCount; i++) {
		const values = segmentMatrix.map((segs) => segs[i] ?? "");
		const unique = new Set(values);
		if (unique.size === 1 && !isIdLikeSegment(values[0] ?? "")) {
			templateParts.push(values[0] ?? "");
		} else {
			const paramName = `param${paramIdx++}`;
			templateParts.push(`{${paramName}}`);
			params.push({
				name: paramName,
				location: "path",
				required: true,
				description: `Path parameter ${paramName}`,
				schema: inferPrimitiveSchema(values),
			});
		}
	}

	const pathTemplate = `/${templateParts.join("/")}`;

	// Verify held-out example against inferred pathTemplate and shapeHash.
	const verifyUrl = new URL(verifyEx.url);
	if (verifyEx.method !== method) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Held-out verification example method '${verifyEx.method}' does not match '${method}'.`,
			false,
			"Ensure all examples for an operation share the same HTTP method.",
		);
	}
	const capturedVerifyPath = matchesPathTemplate(
		pathTemplate,
		verifyUrl.pathname,
	);
	if (!capturedVerifyPath) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Held-out verification path '${verifyUrl.pathname}' did not match learned template '${pathTemplate}'.`,
			false,
			"Provide consistent examples for the target endpoint.",
		);
	}
	if (learnSet.some((ex) => ex.expectedShapeHash !== first.expectedShapeHash)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Learning examples have inconsistent response shapes.",
			false,
			"Ensure all learning examples for an operation return a consistent JSON shape.",
		);
	}
	if (verifyEx.expectedShapeHash !== first.expectedShapeHash) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Held-out verification response shape '${verifyEx.expectedShapeHash}' diverged from learned shape '${first.expectedShapeHash}'.`,
			false,
			"Verify the endpoint returns a consistent JSON structure across examples.",
		);
	}

	const pathParamNames = new Set(params.map((p) => p.name));

	// Parameterize query keys seen in learning examples (from URL searchParams + queryParams).
	const queryValuesByKey = new Map<string, string[]>();
	for (let idx = 0; idx < learnSet.length; idx++) {
		const ex = learnSet[idx];
		const urlObj = learnUrls[idx];
		if (!ex || !urlObj) {
			continue;
		}
		const mergedQuery: Record<string, string> = {};
		for (const [k, v] of urlObj.searchParams.entries()) {
			mergedQuery[k] = v;
		}
		for (const [k, v] of Object.entries(ex.queryParams)) {
			mergedQuery[k] = v;
		}
		for (const [k, v] of Object.entries(mergedQuery)) {
			if (pathParamNames.has(k)) {
				continue;
			}
			const list = queryValuesByKey.get(k) ?? [];
			list.push(v);
			queryValuesByKey.set(k, list);
		}
	}
	for (const [qKey, values] of queryValuesByKey.entries()) {
		params.push({
			name: qKey,
			location: "query",
			required: values.length === learnSet.length && new Set(values).size > 1,
			description: `Query parameter ${qKey}`,
			schema: inferPrimitiveSchema(values),
		});
	}

	const derived = deriveResourceAndOpId(method, templateParts);
	const resource = derived.resource;
	const action = derived.action;
	const opId = opIdOverride ?? derived.opId;
	const extraction = inferExtraction(first.responseBody);
	const warnings = detectOperationWarnings(examples);

	const opExamples: OperationExample[] = examples.slice(0, 3).map((ex) => {
		const u = new URL(ex.url);
		const pathArgs = matchesPathTemplate(pathTemplate, u.pathname) ?? {};
		const args: Record<string, string | number | boolean> = { ...pathArgs };
		for (const [k, v] of Object.entries(ex.queryParams)) {
			if (pathParamNames.has(k)) {
				continue;
			}
			args[k] = v;
		}
		return {
			args,
			expectedStatus: ex.responseStatus,
			expectedShapeHash: ex.expectedShapeHash,
		};
	});

	const now = new Date().toISOString();
	return {
		opId,
		resource,
		action,
		summary: `${method} ${pathTemplate}`.slice(0, 80),
		description: buildDescription(
			undefined,
			`Learned ${method} ${pathTemplate} from ${examples.length} examples`,
		),
		method,
		pathTemplate,
		params,
		...(first.requestBody !== undefined
			? { requestBodySchema: inferJsonSchema(first.requestBody) }
			: {}),
		responseSchema: inferJsonSchema(first.responseBody),
		extraction: {
			rootPointer: extraction.rootPointer,
			compactFields: extraction.compactFields,
			...(first.xssiPrefix ? { xssiPrefix: first.xssiPrefix } : {}),
		},
		annotations: defaultAnnotations(method, opId),
		...(warnings.length > 0 ? { warnings } : {}),
		examples: opExamples,
		healMeta: {
			triggerUrlTemplate: `${new URL(first.url).origin}${pathTemplate}`,
			lastVerifiedAt: now,
			consecutiveFailures: 0,
		},
	};
}

const GENERIC_PATH_PREFIXES = new Set(["api", "rest", "graphql"]);

const ACTION_VERBS = new Set([
	"generate",
	"create",
	"list",
	"get",
	"fetch",
	"read",
	"update",
	"delete",
	"remove",
	"search",
	"find",
	"send",
	"verify",
	"refresh",
]);

function isIdLikeSegment(seg: string): boolean {
	if (/^\d+$/.test(seg)) {
		return true;
	}
	if (
		/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(seg)
	) {
		return true;
	}
	if (/^[0-9a-f]{8,}$/i.test(seg) && (seg.length >= 16 || /\d/.test(seg))) {
		return true;
	}
	if (
		seg.length >= 16 &&
		/^[A-Za-z0-9_-]+$/.test(seg) &&
		!/^[a-z0-9]+(?:-[a-z0-9]+)+$/.test(seg) &&
		!/^[a-z0-9]+(?:_[a-z0-9]+)+$/.test(seg) &&
		((/[A-Z]/.test(seg) && /[a-z]/.test(seg) && /\d/.test(seg)) ||
			(seg.match(/\d/g)?.length ?? 0) >= 3)
	) {
		return true;
	}
	return false;
}

const KNOWN_SIGNING_HEADER_NAMES = new Set([
	"x-signature",
	"x-nonce",
	"x-timestamp",
	"x-amz-signature",
	"x-csrf-token",
]);

const STANDARD_IGNORED_ROTATION_HEADERS = new Set([
	"accept",
	"accept-encoding",
	"accept-language",
	"authorization",
	"cache-control",
	"connection",
	"content-length",
	"content-type",
	"cookie",
	"date",
	"host",
	"if-modified-since",
	"if-none-match",
	"origin",
	"pragma",
	"proxy-authorization",
	"referer",
	"sec-ch-ua",
	"sec-ch-ua-mobile",
	"sec-ch-ua-platform",
	"sec-fetch-dest",
	"sec-fetch-mode",
	"sec-fetch-site",
	"user-agent",
	"x-api-key",
	"x-auth-token",
	"x-request-id",
	"x-correlation-id",
	"traceparent",
	"tracestate",
]);

function isKnownSigningHeader(headerName: string): boolean {
	const lower = headerName.toLowerCase();
	return (
		KNOWN_SIGNING_HEADER_NAMES.has(lower) ||
		lower.startsWith("x-hmac-") ||
		lower.startsWith("x-hub-signature")
	);
}

function shannonEntropy(value: string): number {
	if (value.length === 0) {
		return 0;
	}
	const counts = new Map<string, number>();
	for (const ch of value) {
		counts.set(ch, (counts.get(ch) ?? 0) + 1);
	}
	let entropy = 0;
	for (const count of counts.values()) {
		const p = count / value.length;
		entropy -= p * Math.log2(p);
	}
	return entropy;
}

function isHighEntropyToken(value: string): boolean {
	const trimmed = value.trim();
	if (trimmed.length < 16 || trimmed === "[REDACTED]" || /\s/.test(trimmed)) {
		return false;
	}
	return shannonEntropy(trimmed) >= 3.2;
}

function hasGraphqlPersistedQueryHash(obj: unknown): boolean {
	if (!obj || typeof obj !== "object") {
		return false;
	}
	if (Array.isArray(obj)) {
		return obj.some((entry) => hasGraphqlPersistedQueryHash(entry));
	}
	const rec = obj as Record<string, unknown>;
	const extensions = rec.extensions;
	if (
		!extensions ||
		typeof extensions !== "object" ||
		Array.isArray(extensions)
	) {
		return false;
	}
	const persisted = (extensions as Record<string, unknown>).persistedQuery;
	if (!persisted || typeof persisted !== "object" || Array.isArray(persisted)) {
		return false;
	}
	const hash = (persisted as Record<string, unknown>).sha256Hash;
	return typeof hash === "string" && hash.length > 0;
}

function detectOperationWarnings(exchanges: NormalizedExchange[]): string[] {
	const signingHeaders = new Set<string>();
	const headerValues = new Map<string, string[]>();
	let sawPersistedQuery = false;

	for (const ex of exchanges) {
		for (const [rawName, rawVal] of Object.entries(ex.requestHeaders)) {
			const name = rawName.toLowerCase();
			if (isKnownSigningHeader(name)) {
				signingHeaders.add(name);
			} else if (!STANDARD_IGNORED_ROTATION_HEADERS.has(name)) {
				const list = headerValues.get(name) ?? [];
				list.push(rawVal);
				headerValues.set(name, list);
			}
		}

		if (!sawPersistedQuery) {
			if (hasGraphqlPersistedQueryHash(ex.requestBody)) {
				sawPersistedQuery = true;
			} else {
				let extRaw = ex.queryParams.extensions;
				if (typeof extRaw !== "string") {
					try {
						extRaw =
							new URL(ex.url).searchParams.get("extensions") ?? undefined;
					} catch {
						// Ignore malformed URL
					}
				}
				if (typeof extRaw === "string") {
					try {
						const parsedExt = JSON.parse(extRaw);
						if (
							hasGraphqlPersistedQueryHash({
								extensions: parsedExt,
							})
						) {
							sawPersistedQuery = true;
						}
					} catch {
						// Ignore non-JSON extensions query param
					}
				}
			}
		}
	}

	const messages: string[] = [];
	for (const headerName of [...signingHeaders].sort()) {
		messages.push(
			`Observed signing/nonce header '${headerName}' (value omitted; not baked as a static default).`,
		);
	}

	if (exchanges.length >= 2) {
		const rotatingHeaders: string[] = [];
		for (const [headerName, values] of headerValues.entries()) {
			if (values.length < 2) {
				continue;
			}
			const unique = [...new Set(values)];
			if (unique.length < 2) {
				continue;
			}
			const highEntropyDistinct = unique.filter((v) => isHighEntropyToken(v));
			if (highEntropyDistinct.length >= 2) {
				rotatingHeaders.push(headerName);
			}
		}
		for (const headerName of rotatingHeaders.sort()) {
			messages.push(
				`Observed rotating high-entropy header '${headerName}' across exchanges (value omitted; not baked as a static default).`,
			);
		}
	}

	if (sawPersistedQuery) {
		messages.push(
			"Observed GraphQL extensions.persistedQuery.sha256Hash (hash omitted; server may reject stale query hashes).",
		);
	}

	return messages.slice(0, 10).map((msg) => redactString(msg).slice(0, 240));
}

function structuralPathKey(rawUrl: string): string {
	const u = new URL(rawUrl);
	const parts = u.pathname
		.split("/")
		.filter(Boolean)
		.map((seg) => (isIdLikeSegment(seg) ? "{id}" : seg));
	return `/${parts.join("/")}`;
}

function parameterizeSinglePath(pathname: string): {
	pathTemplate: string;
	templateParts: string[];
	pathParams: ParamSpec[];
	capturedArgs: Record<string, string | number>;
} {
	const rawParts = pathname.split("/").filter(Boolean);
	const templateParts: string[] = [];
	const pathParams: ParamSpec[] = [];
	const capturedArgs: Record<string, string | number> = {};
	let idIdx = 1;

	for (const seg of rawParts) {
		if (isIdLikeSegment(seg)) {
			const paramName = idIdx === 1 ? "id" : `id${idIdx}`;
			idIdx += 1;
			const isSafeInt = /^\d+$/.test(seg) && Number.isSafeInteger(Number(seg));
			templateParts.push(`{${paramName}}`);
			pathParams.push({
				name: paramName,
				location: "path",
				required: true,
				description: `Path parameter ${paramName}`,
				schema: { type: isSafeInt ? "integer" : "string" },
			});
			capturedArgs[paramName] = isSafeInt ? Number(seg) : seg;
		} else {
			templateParts.push(seg);
		}
	}

	return {
		pathTemplate:
			templateParts.length > 0 ? `/${templateParts.join("/")}` : "/",
		templateParts,
		pathParams,
		capturedArgs,
	};
}

function deriveResourceAndOpId(
	method: OperationSpec["method"],
	templateParts: string[],
): { resource: string; action: string; opId: string } {
	const hasPathParam = templateParts.some(
		(s) => s.startsWith("{") && s.endsWith("}"),
	);
	const staticParts = templateParts.filter((s) => !s.startsWith("{"));
	let start = 0;
	while (start < staticParts.length) {
		const seg = (staticParts[start] ?? "").toLowerCase();
		if (GENERIC_PATH_PREFIXES.has(seg) || /^v\d+$/.test(seg)) {
			start += 1;
		} else {
			break;
		}
	}
	const semantic = staticParts.slice(start);
	const normalizedSegments = semantic.length > 0 ? semantic : ["item"];
	const lastRaw = normalizedSegments[normalizedSegments.length - 1] ?? "item";
	const lastTokens = lastRaw
		.split(/[-_]+/)
		.map((t) => t.toLowerCase())
		.filter(Boolean);

	const defaultAction =
		method === "GET"
			? hasPathParam
				? "get"
				: "list"
			: method === "POST"
				? "create"
				: method === "DELETE"
					? "delete"
					: "update";

	if (normalizedSegments.length === 1 && lastTokens.length >= 2) {
		const firstTok = lastTokens[0] ?? "";
		const lastTok = lastTokens[lastTokens.length - 1] ?? "";
		if (ACTION_VERBS.has(firstTok)) {
			const rest = lastTokens.slice(1);
			const resource = normalizeResource(rest.join("_"));
			return {
				resource,
				action: firstTok,
				opId: normalizeOpId(`${firstTok}_${rest.join("_")}`),
			};
		}
		if (!hasPathParam && (lastTok === "list" || lastTok === "search")) {
			const subject = lastTokens.slice(0, -1).join("_");
			const resource = normalizeResource(subject);
			const noun =
				lastTok === "list" && !subject.endsWith("s") ? `${subject}s` : subject;
			return {
				resource,
				action: lastTok,
				opId: normalizeOpId(`${lastTok}_${noun}`),
			};
		}
	}

	const normalizedNouns = normalizedSegments.map((s) => normalizeResource(s));
	const resource = normalizedNouns[normalizedNouns.length - 1] ?? "item";
	const opId = normalizeOpId(`${defaultAction}_${normalizedNouns.join("_")}`);
	return { resource, action: defaultAction, opId };
}

/** Clusters exchanges by (method, structuralPathKey) and builds OperationSpecs. */
export function clusterExchangesToOperations(
	exchanges: NormalizedExchange[],
): OperationSpec[] {
	const buckets = new Map<string, NormalizedExchange[]>();
	for (const ex of exchanges) {
		const key = `${ex.method} ${structuralPathKey(ex.url)}`;
		const list = buckets.get(key) ?? [];
		list.push(ex);
		buckets.set(key, list);
	}

	const usedOpIds = new Set<string>();
	const operations: OperationSpec[] = [];

	for (const group of buckets.values()) {
		const okExchanges = group.filter(
			(ex) => ex.responseStatus >= 200 && ex.responseStatus < 300,
		);
		const candidates = okExchanges.length > 0 ? okExchanges : group;
		if (candidates.length >= 3) {
			try {
				const op = learnOperationFromExamples(candidates);
				op.opId = dedupeOpId(op.opId, usedOpIds);
				operations.push(op);
				continue;
			} catch {
				// Fall back to single-example synthesis when shapes in the same bucket diverge
			}
		}
		if (candidates[0]) {
			const first = candidates[0];
			const u = new URL(first.url);
			const { pathTemplate, templateParts, pathParams, capturedArgs } =
				parameterizeSinglePath(u.pathname || "/");
			const derived = deriveResourceAndOpId(first.method, templateParts);
			const opId = dedupeOpId(derived.opId, usedOpIds);
			const extraction = inferExtraction(first.responseBody);
			const pathParamNames = new Set(pathParams.map((p) => p.name));
			const queryEntries = Object.entries(first.queryParams).filter(
				([q]) => !pathParamNames.has(q),
			);
			const queryParams: ParamSpec[] = queryEntries.map(([q]) => ({
				name: q,
				location: "query",
				required: false,
				description: `Query parameter ${q}`,
				schema: { type: "string" },
			}));
			const params: ParamSpec[] = [...pathParams, ...queryParams];
			const exampleArgs: Record<string, string | number | boolean> = {};
			for (const [q, v] of queryEntries) {
				exampleArgs[q] = v;
			}
			for (const [k, v] of Object.entries(capturedArgs)) {
				exampleArgs[k] = v;
			}
			const warnings = detectOperationWarnings(candidates);
			operations.push({
				opId,
				resource: derived.resource,
				action: derived.action,
				summary: `${first.method} ${pathTemplate}`.slice(0, 80),
				description: buildDescription(
					undefined,
					`Captured ${first.method} ${pathTemplate} operation`,
				),
				method: first.method,
				pathTemplate,
				params,
				...(first.requestBody !== undefined
					? { requestBodySchema: inferJsonSchema(first.requestBody) }
					: {}),
				responseSchema: inferJsonSchema(first.responseBody),
				extraction: {
					rootPointer: extraction.rootPointer,
					compactFields: extraction.compactFields,
					...(first.xssiPrefix ? { xssiPrefix: first.xssiPrefix } : {}),
				},
				annotations: defaultAnnotations(first.method, opId),
				...(warnings.length > 0 ? { warnings } : {}),
				examples: [
					{
						args: exampleArgs,
						expectedStatus: first.responseStatus,
						expectedShapeHash: first.expectedShapeHash,
					},
				],
			});
		}
	}

	return operations;
}

/** Builds a complete, validated GraftSpec from clustered NormalizedExchanges. */
export function learnSpecFromExchanges(
	exchanges: NormalizedExchange[],
	sourceKind: "har-capture" | "web-learn",
	rawDigestInput: string,
	options: LearnOptions = {},
): GraftSpec {
	const operations = clusterExchangesToOperations(exchanges);
	const firstUrl = exchanges[0] ? new URL(exchanges[0].url) : undefined;
	const baseUrl = (
		options.baseUrl ??
		(firstUrl
			? `${firstUrl.protocol}//${firstUrl.host}`
			: "https://api.example.com")
	).replace(/\/+$/, "");

	const now = new Date().toISOString();
	const specId = slugifySpecId(
		options.specId ?? firstUrl?.hostname ?? "learned-api",
	);
	const title = options.name ?? `Learned ${firstUrl?.hostname ?? "API"}`;

	const spec: GraftSpec = {
		schemaVersion: "1.0.0",
		specId,
		name: title,
		title,
		description: `API learned deterministically from ${sourceKind}`,
		version: "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: sourceKind,
			locator: options.locator ?? sourceKind,
			contentHash: computeContentHash(rawDigestInput),
		},
		baseUrl,
		auth: options.auth ?? { kind: "none", authRef: null },
		operations,
		toolGroups: buildToolGroups(operations),
	};

	assertNoSecretsInSpec(spec);
	return spec;
}
