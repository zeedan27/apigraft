import { createHash } from "node:crypto";
import { existsSync, readFileSync, statSync } from "node:fs";
import { basename, extname } from "node:path";
import { ApigraftError } from "../contracts/envelopes.js";
import {
	type GraftSpec,
	GraftSpecSchema,
	type OperationSpec,
	SPEC_ID_REGEX,
	type ToolGroupSpec,
} from "../contracts/graft-spec.js";
import { detectChallengeOrAuthWall } from "../learn/browser-capture.js";
import { assertNoSecretsInSpec, redactString } from "../security/redaction.js";
import { type DnsLookupFn, safeFetch } from "../security/ssrf.js";
import type { SpecStore } from "../storage/spec-store.js";
import { ingestBrief } from "./brief.js";
import { ingestCodebase } from "./codebase.js";
import { ingestGraphql } from "./graphql.js";
import { ingestHtml } from "./html.js";
import { ingestOpenApi } from "./openapi.js";

export interface IngestOptions {
	specId?: string;
	name?: string;
	baseUrl?: string;
	locator?: string;
	include?: string[];
	exclude?: string[];
	allowLocal?: boolean;
	store?: SpecStore;
	persist?: boolean;
	lookupFn?: DnsLookupFn;
	endpointPath?: string;
}

/** Converts an arbitrary name/locator into a valid GraftSpec specId slug. */
export function slugifySpecId(raw: string): string {
	const base = raw
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, "-")
		.replace(/^-+|-+$/g, "")
		.slice(0, 64)
		.replace(/-+$/g, "");
	const padded = base.length < 3 ? `${base || "api"}-spec` : base;
	if (SPEC_ID_REGEX.test(padded)) {
		return padded;
	}
	return "api-spec";
}

/** Normalizes an operation identifier to match ^[a-zA-Z][a-zA-Z0-9_]{1,63}$. */
export function normalizeOpId(raw: string, fallback = "opItem"): string {
	let cleaned = raw.replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
	if (!cleaned || !/^[a-zA-Z]/.test(cleaned)) {
		cleaned = `${fallback}_${cleaned}`.replace(/_+$/g, "");
	}
	if (cleaned.length < 2) {
		cleaned = `${cleaned}Op`;
	}
	return cleaned.slice(0, 64);
}

/** Deduplicates an opId against a used set deterministically. */
export function dedupeOpId(candidate: string, used: Set<string>): string {
	const base = normalizeOpId(candidate);
	if (!used.has(base)) {
		used.add(base);
		return base;
	}
	let index = 2;
	while (true) {
		const suffix = `_${index}`;
		const next = `${base.slice(0, 64 - suffix.length)}${suffix}`;
		if (!used.has(next)) {
			used.add(next);
			return next;
		}
		index++;
	}
}

/** Computes a sha256:<hex> content hash for source provenance. */
export function computeContentHash(content: string): string {
	return `sha256:${createHash("sha256").update(content, "utf8").digest("hex")}`;
}

/** Normalizes a resource noun for CRUD grouping. */
export function normalizeResource(raw: string): string {
	const cleaned = raw
		.toLowerCase()
		.replace(/[^a-z0-9_]+/g, "_")
		.replace(/^_+|_+$/g, "");
	const singular =
		cleaned.length > 3 && cleaned.endsWith("s") && !cleaned.endsWith("ss")
			? cleaned.slice(0, -1)
			: cleaned;
	return (singular || "resource").slice(0, 64);
}

/** Produces a redacted description guaranteed to fit GraftSpec's 15..300 char bounds. */
export function buildDescription(
	raw: string | undefined,
	fallbackContext: string,
): string {
	const scrubbed = redactString((raw ?? "").replace(/\s+/g, " ").trim());
	let text =
		scrubbed.length >= 15
			? scrubbed
			: `${scrubbed ? `${scrubbed} — ` : ""}${fallbackContext}`;
	if (text.length < 15) {
		text = `${text} API operation`;
	}
	if (text.length > 300) {
		text = `${text.slice(0, 297).trimEnd()}...`;
	}
	return text;
}

/** Derives standard MCP safety annotations from HTTP method and operation name. */
export function defaultAnnotations(
	method: OperationSpec["method"],
	opName: string,
): OperationSpec["annotations"] {
	const lower = opName.toLowerCase();
	const isDestructiveWord = /\b(delete|remove|drop|destroy|purge)\b/.test(
		lower.replace(/[_-]+/g, " "),
	);
	const isReadOnly = method === "GET";
	return {
		readOnlyHint: isReadOnly,
		destructiveHint: !isReadOnly && (method === "DELETE" || isDestructiveWord),
		idempotentHint: method === "GET" || method === "PUT" || method === "DELETE",
		openWorldHint: true,
	};
}

/** Matches a relative POSIX path or operation name against a simple glob (*, **, ?). */
export function matchesGlob(value: string, pattern: string): boolean {
	const normalizedValue = value.replace(/\\/g, "/").replace(/^\/+/, "");
	const normalizedPattern = pattern.replace(/\\/g, "/").replace(/^\/+/, "");
	let regexStr = "^";
	let i = 0;
	while (i < normalizedPattern.length) {
		const ch = normalizedPattern[i] ?? "";
		if (ch === "*") {
			if (normalizedPattern[i + 1] === "*") {
				if (normalizedPattern[i + 2] === "/") {
					regexStr += "(?:.*/)?";
					i += 3;
				} else {
					regexStr += ".*";
					i += 2;
				}
			} else {
				regexStr += "[^/]*";
				i += 1;
			}
		} else if (ch === "?") {
			regexStr += "[^/]";
			i += 1;
		} else {
			regexStr += ch.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
			i += 1;
		}
	}
	regexStr += "$";
	return new RegExp(regexStr, "i").test(normalizedValue);
}

/** Filters candidate paths/names using include and exclude glob arrays. */
export function filterByIncludeExclude(
	candidate: string,
	include?: string[],
	exclude?: string[],
): boolean {
	if (include && include.length > 0) {
		const included = include.some((pat) => matchesGlob(candidate, pat));
		if (!included) {
			return false;
		}
	}
	if (exclude && exclude.length > 0) {
		const excluded = exclude.some((pat) => matchesGlob(candidate, pat));
		if (excluded) {
			return false;
		}
	}
	return true;
}

/** Groups operations by resource into ToolGroupSpec entries (>= 3 ops -> manage_<resource>). */
export function buildToolGroups(operations: OperationSpec[]): ToolGroupSpec[] {
	const byResource = new Map<string, OperationSpec[]>();
	for (const op of operations) {
		const list = byResource.get(op.resource) ?? [];
		list.push(op);
		byResource.set(op.resource, list);
	}

	const groups: ToolGroupSpec[] = [];
	const usedToolNames = new Set<string>();
	const nextToolName = (raw: string): string => {
		let name = raw
			.toLowerCase()
			.replace(/[^a-z0-9_]+/g, "_")
			.replace(/^_+|_+$/g, "");
		if (!name || !/^[a-z]/.test(name)) {
			name = `op_${name}`;
		}
		name = name.slice(0, 64);
		if (name.length < 2) {
			name = `${name}_t`;
		}
		if (!usedToolNames.has(name)) {
			usedToolNames.add(name);
			return name;
		}
		let idx = 2;
		while (true) {
			const suffix = `_${idx}`;
			const candidate = `${name.slice(0, 64 - suffix.length)}${suffix}`;
			if (!usedToolNames.has(candidate)) {
				usedToolNames.add(candidate);
				return candidate;
			}
			idx++;
		}
	};

	for (const [resource, ops] of byResource.entries()) {
		if (ops.length >= 3) {
			groups.push({
				toolName: nextToolName(`manage_${resource}`),
				resource,
				grouped: true,
				operationIds: ops.map((o) => o.opId),
			});
		} else {
			for (const op of ops) {
				groups.push({
					toolName: nextToolName(op.opId),
					resource,
					grouped: false,
					operationIds: [op.opId],
				});
			}
		}
	}
	return groups;
}

/** Validates, redaction-checks, and optionally persists an ingested GraftSpec. */
export function finalizeIngestedSpec(
	spec: GraftSpec,
	options: IngestOptions,
): GraftSpec {
	assertNoSecretsInSpec(spec);
	const parsed = GraftSpecSchema.safeParse(spec);
	if (!parsed.success) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Ingested spec failed validation: ${parsed.error.issues[0]?.message ?? "invalid format"}`,
			false,
			"Check specId, baseUrl (http/https), and operation fields.",
		);
	}
	if (options.persist && options.store) {
		return options.store.save(parsed.data);
	}
	return parsed.data;
}

function detectFormatFromContent(
	content: string,
	sourceHint: string,
	contentType?: string,
): "openapi" | "graphql" | "brief" | "html" {
	const cleanHint = sourceHint.split(/[?#]/)[0] ?? "";
	const ext = extname(cleanHint).toLowerCase();
	if (ext === ".html" || ext === ".htm") {
		return "html";
	}
	if (ext === ".graphql" || ext === ".gql") {
		return "graphql";
	}
	if (/brief\.(ya?ml|json)$/i.test(cleanHint)) {
		return "brief";
	}
	const ct = (contentType ?? "").toLowerCase();
	if (ct.includes("text/html") || ct.includes("application/xhtml+xml")) {
		return "html";
	}
	const trimmed = content.trim();
	if (/^\s*["']?(openapi|swagger)["']?\s*:/m.test(trimmed)) {
		return "openapi";
	}
	if (
		!trimmed.startsWith("{") &&
		/^\s*(?:extend\s+)?(?:type|input|enum|schema|interface|union)\s+[A-Za-z_][A-Za-z0-9_]*[^{]*\{/m.test(
			trimmed,
		)
	) {
		return "graphql";
	}
	if (/^\s*operations\s*:/m.test(trimmed) && /^\s*baseUrl\s*:/m.test(trimmed)) {
		return "brief";
	}
	if (
		/^<!doctype\s+html/i.test(trimmed) ||
		/<html[\s>]/i.test(trimmed) ||
		/__NEXT_DATA__|__NUXT_DATA__|application\/ld\+json/i.test(trimmed)
	) {
		return "html";
	}
	return "openapi";
}

/**
 * Auto-detects and ingests a local file, codebase directory, or remote HTTP(S) spec URL
 * into a validated GraftSpec, optionally persisting it atomically to SpecStore.
 */
export async function ingestSource(
	source: string,
	options: IngestOptions = {},
): Promise<GraftSpec> {
	if (/^https?:\/\//i.test(source)) {
		const res = await safeFetch(source, {
			allowLocal: options.allowLocal ?? false,
			lookupFn: options.lookupFn,
		});
		const responseHeaders = Object.fromEntries(res.headers.entries());
		const contentType = res.headers.get("content-type") ?? "";
		const content = await res.text();
		const format = detectFormatFromContent(content, source, contentType);
		const urlObj = new URL(source);
		const defaultBaseUrl = `${urlObj.protocol}//${urlObj.host}`;
		const nextOpts: IngestOptions = {
			...options,
			locator: options.locator ?? `${urlObj.origin}${urlObj.pathname}`,
			baseUrl: options.baseUrl ?? defaultBaseUrl,
		};
		if (format === "html") {
			const wall = detectChallengeOrAuthWall({
				status: res.status,
				url: res.url || source,
				headers: responseHeaders,
				bodyText: content,
			});
			if (wall === "CHALLENGE_BLOCKED") {
				throw new ApigraftError(
					"CHALLENGE_BLOCKED",
					`Anti-bot challenge detected while ingesting HTML from '${res.url || source}'.`,
					false,
					"Do not bypass challenges; use an authorized API spec or authenticated user session.",
				);
			}
			if (wall === "AUTH_REQUIRED") {
				throw new ApigraftError(
					"AUTH_REQUIRED",
					`Authentication required while ingesting HTML from '${res.url || source}'.`,
					false,
					"Authenticate via 'apigraft vault set' or '--cdp' in a user-logged-in browser.",
				);
			}
		}
		if (!res.ok) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Failed to fetch spec from '${source}' (HTTP ${res.status}).`,
				res.status >= 500,
				"Verify the remote specification URL is reachable and returns 200 OK.",
			);
		}
		if (format === "html") {
			return ingestHtml(content, {
				...nextOpts,
				responseStatus: res.status,
				responseHeaders,
				responseUrl: res.url || source,
			});
		}
		return format === "graphql"
			? ingestGraphql(content, nextOpts)
			: format === "brief"
				? ingestBrief(content, nextOpts)
				: ingestOpenApi(content, nextOpts);
	}

	if (!existsSync(source)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Ingest source does not exist: ${source}`,
			false,
			"Provide an existing file path, directory, or http(s) URL.",
		);
	}

	const stat = statSync(source);
	if (stat.isDirectory()) {
		return ingestCodebase(source, {
			...options,
			locator: options.locator ?? basename(source),
		});
	}

	const content = readFileSync(source, "utf8");
	const format = detectFormatFromContent(content, source);
	const nextOpts: IngestOptions = {
		...options,
		locator: options.locator ?? basename(source),
	};
	return format === "html"
		? ingestHtml(content, nextOpts)
		: format === "graphql"
			? ingestGraphql(content, nextOpts)
			: format === "brief"
				? ingestBrief(content, nextOpts)
				: ingestOpenApi(content, nextOpts);
}

export { BriefSpecSchema, ingestBrief } from "./brief.js";
export { ingestCodebase } from "./codebase.js";
export { ingestGraphql } from "./graphql.js";
export {
	type ExtractedHtmlBlock,
	extractHtmlBlockBySource,
	extractHtmlBlocks,
	type HtmlIngestOptions,
	ingestHtml,
} from "./html.js";
export { ingestOpenApi } from "./openapi.js";
