import { createHash } from "node:crypto";
import { z } from "zod";
import { ApigraftError } from "../contracts/envelopes.js";
import type { AuthPolicy, OperationSpec } from "../contracts/graft-spec.js";
import { redactString, redactValue } from "../security/redaction.js";

const STATIC_ASSET_EXT_REGEX =
	/\.(?:js|mjs|css|map|png|jpe?g|gif|webp|svg|ico|woff2?|ttf|eot|mp4|webm|pdf)(?:[?#]|$)/i;

const XSSI_PREFIXES = [
	")]}',\n",
	")]}',\r\n",
	")]}'\n",
	"while(1);",
	"for(;;);",
];

const SENSITIVE_HEADER_NAMES = new Set([
	"authorization",
	"proxy-authorization",
	"cookie",
	"set-cookie",
	"x-api-key",
	"x-auth-token",
	"api-key",
	"apikey",
]);

const SENSITIVE_QUERY_NAMES = new Set([
	"api_key",
	"apikey",
	"access_token",
	"token",
	"secret",
	"password",
	"key",
]);

export const HarHeaderSchema = z.object({
	name: z.string(),
	value: z.string(),
});

export const HarEntrySchema = z.object({
	request: z.object({
		method: z.string(),
		url: z.string(),
		headers: z.array(HarHeaderSchema).optional().default([]),
		postData: z
			.object({
				mimeType: z.string().optional(),
				text: z.string().optional(),
			})
			.optional(),
	}),
	response: z.object({
		status: z.number().int(),
		headers: z.array(HarHeaderSchema).optional().default([]),
		content: z
			.object({
				mimeType: z.string().optional(),
				text: z.string().optional(),
				encoding: z.string().optional(),
			})
			.optional(),
	}),
});

export const HarLogSchema = z.object({
	log: z.object({
		version: z.string().optional(),
		entries: z.array(HarEntrySchema),
	}),
});

export interface NormalizedExchange {
	method: OperationSpec["method"];
	url: string;
	requestHeaders: Record<string, string>;
	queryParams: Record<string, string>;
	requestBody?: unknown;
	responseStatus: number;
	responseHeaders: Record<string, string>;
	responseBody: unknown;
	xssiPrefix?: string;
	expectedShapeHash: string;
}

export interface ParsedHarResult {
	exchanges: NormalizedExchange[];
	authPolicy: AuthPolicy;
	baseUrl: string;
}

/** Detects and strips common XSSI protection prefixes before JSON parsing. */
export function detectXssiPrefix(rawText: string): {
	prefix?: string;
	cleaned: string;
} {
	for (const prefix of XSSI_PREFIXES) {
		if (rawText.startsWith(prefix)) {
			return { prefix, cleaned: rawText.slice(prefix.length) };
		}
	}
	return { cleaned: rawText };
}

function normalizeShape(value: unknown, depth = 0): unknown {
	if (depth > 6) {
		return "any";
	}
	if (value === null) {
		return "null";
	}
	if (Array.isArray(value)) {
		if (value.length === 0) {
			return ["empty"];
		}
		return [normalizeShape(value[0], depth + 1)];
	}
	if (typeof value === "object") {
		const out: Record<string, unknown> = {};
		const keys = Object.keys(value as Record<string, unknown>).sort();
		for (const k of keys) {
			out[k] = normalizeShape((value as Record<string, unknown>)[k], depth + 1);
		}
		return out;
	}
	return typeof value;
}

/** Computes a deterministic sha256:<hex> hash of a JSON response's key/type structure. */
export function computeShapeHash(body: unknown): string {
	const shape = JSON.stringify(normalizeShape(body));
	return `sha256:${createHash("sha256").update(shape, "utf8").digest("hex")}`;
}

/** Infers AuthPolicy pointers from raw header pairs without retaining secret values. */
export function inferAuthPolicyFromHeaders(
	headerLists: Array<Array<{ name: string; value: string }>>,
): AuthPolicy {
	let sawApiKey: string | undefined;
	let sawCookie = false;

	for (const headers of headerLists) {
		for (const h of headers) {
			const lower = h.name.toLowerCase();
			if (lower === "authorization" && /^\s*bearer\s+/i.test(h.value)) {
				return {
					kind: "bearer",
					authRef: "default_bearer",
					headerName: "Authorization",
				};
			}
			if (
				lower === "x-api-key" ||
				lower === "x-auth-token" ||
				lower === "api-key"
			) {
				sawApiKey = h.name;
			}
			if (lower === "cookie") {
				sawCookie = true;
			}
		}
	}

	if (sawApiKey) {
		return {
			kind: "api-key",
			authRef: "default_api_key",
			headerName: sawApiKey,
		};
	}
	if (sawCookie) {
		return {
			kind: "cookie-vault",
			authRef: "default_cookies",
		};
	}
	return { kind: "none", authRef: null };
}

/** Redacts header maps into lowercase keys with sensitive values replaced. */
export function redactHeaderMap(
	headers: Array<{ name: string; value: string }>,
): Record<string, string> {
	const out: Record<string, string> = {};
	for (const h of headers) {
		const key = h.name.toLowerCase();
		out[key] = SENSITIVE_HEADER_NAMES.has(key)
			? "[REDACTED]"
			: redactString(h.value);
	}
	return out;
}

/** Redacts sensitive query parameters in a URL and returns both clean URL and query map. */
export function sanitizeUrlAndQuery(rawUrl: string): {
	cleanUrl: string;
	queryParams: Record<string, string>;
} {
	const urlObj = new URL(rawUrl);
	const queryParams: Record<string, string> = {};
	for (const [k, v] of urlObj.searchParams.entries()) {
		if (SENSITIVE_QUERY_NAMES.has(k.toLowerCase())) {
			urlObj.searchParams.set(k, "[REDACTED]");
			queryParams[k] = "[REDACTED]";
		} else {
			const scrubbed = redactString(v);
			urlObj.searchParams.set(k, scrubbed);
			queryParams[k] = scrubbed;
		}
	}
	return {
		cleanUrl: urlObj.toString(),
		queryParams,
	};
}

function tryParseJsonBody(rawText: string | undefined): {
	parsed: unknown;
	xssiPrefix?: string;
} {
	if (!rawText) {
		return { parsed: null };
	}
	const { prefix, cleaned } = detectXssiPrefix(rawText);
	try {
		return {
			parsed: redactValue(JSON.parse(cleaned)),
			...(prefix ? { xssiPrefix: prefix } : {}),
		};
	} catch {
		return {
			parsed: redactString(cleaned),
			...(prefix ? { xssiPrefix: prefix } : {}),
		};
	}
}

function isSupportedMethod(method: string): method is OperationSpec["method"] {
	return (
		method === "GET" ||
		method === "POST" ||
		method === "PUT" ||
		method === "PATCH" ||
		method === "DELETE"
	);
}

/** Parses a HAR 1.2 JSON string into redacted NormalizedExchange entries and inferred AuthPolicy. */
export function parseHar(rawHarJson: string): ParsedHarResult {
	let json: unknown;
	try {
		json = JSON.parse(rawHarJson);
	} catch (error) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"HAR input is not valid JSON.",
			false,
			"Export a valid HAR 1.2 JSON file.",
			{ cause: error },
		);
	}

	const parsed = HarLogSchema.safeParse(json);
	if (!parsed.success) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid HAR 1.2 structure: ${parsed.error.issues[0]?.message ?? "schema mismatch"}`,
			false,
			"Provide a valid HAR 1.2 document with log.entries.",
		);
	}

	const exchanges: NormalizedExchange[] = [];
	const rawHeaderLists: Array<Array<{ name: string; value: string }>> = [];
	let baseUrl = "https://api.example.com";

	for (const entry of parsed.data.log.entries) {
		const methodUpper = entry.request.method.toUpperCase();
		if (!isSupportedMethod(methodUpper)) {
			continue;
		}
		if (entry.response.status < 100 || entry.response.status > 599) {
			continue;
		}
		if (!/^https?:\/\//i.test(entry.request.url)) {
			continue;
		}

		let urlObj: URL;
		try {
			urlObj = new URL(entry.request.url);
		} catch {
			continue;
		}
		if (STATIC_ASSET_EXT_REGEX.test(urlObj.pathname)) {
			continue;
		}
		if (exchanges.length === 0) {
			baseUrl = `${urlObj.protocol}//${urlObj.host}`;
		}

		rawHeaderLists.push(entry.request.headers);
		const { cleanUrl, queryParams } = sanitizeUrlAndQuery(entry.request.url);
		const requestHeaders = redactHeaderMap(entry.request.headers);
		const responseHeaders = redactHeaderMap(entry.response.headers);

		let requestBody: unknown;
		if (entry.request.postData?.text) {
			requestBody = tryParseJsonBody(entry.request.postData.text).parsed;
		}

		const respParsed = tryParseJsonBody(entry.response.content?.text);
		exchanges.push({
			method: methodUpper,
			url: cleanUrl,
			requestHeaders,
			queryParams,
			...(requestBody !== undefined ? { requestBody } : {}),
			responseStatus: entry.response.status,
			responseHeaders,
			responseBody: respParsed.parsed,
			...(respParsed.xssiPrefix ? { xssiPrefix: respParsed.xssiPrefix } : {}),
			expectedShapeHash: computeShapeHash(respParsed.parsed),
		});
	}

	return {
		exchanges,
		authPolicy: inferAuthPolicyFromHeaders(rawHeaderLists),
		baseUrl,
	};
}
