import { ApigraftError } from "../contracts/envelopes.js";
import type {
	AuthPolicy,
	GraftSpec,
	HtmlSourceKind,
	HtmlSourceSpec,
	JsonSchemaObject,
	OperationSpec,
} from "../contracts/graft-spec.js";
import { detectChallengeOrAuthWall } from "../learn/browser-capture.js";
import { computeShapeHash } from "../learn/har.js";
import { redactString, redactValue } from "../security/redaction.js";
import {
	buildDescription,
	buildToolGroups,
	computeContentHash,
	dedupeOpId,
	defaultAnnotations,
	finalizeIngestedSpec,
	type IngestOptions,
	normalizeOpId,
	normalizeResource,
	slugifySpecId,
} from "./index.js";

const MAX_HTML_BYTES = 10 * 1024 * 1024;

export interface ExtractedHtmlBlock {
	htmlSource: {
		kind: HtmlSourceKind;
		selectorIndex: number;
	};
	data: unknown;
	label: string;
}

export interface HtmlIngestOptions extends IngestOptions {
	auth?: AuthPolicy;
	responseStatus?: number;
	responseHeaders?: Record<string, string>;
	responseUrl?: string;
}

function getAttrValue(openTag: string, attrName: string): string | undefined {
	const lowerTag = openTag.toLowerCase();
	const needle = attrName.toLowerCase();
	let pos = 0;
	while (pos < lowerTag.length) {
		const idx = lowerTag.indexOf(needle, pos);
		if (idx === -1) {
			return undefined;
		}
		const before = idx > 0 ? (lowerTag[idx - 1] ?? " ") : " ";
		if (!/\s/.test(before)) {
			pos = idx + needle.length;
			continue;
		}
		let cursor = idx + needle.length;
		while (cursor < openTag.length && /\s/.test(openTag[cursor] ?? "")) {
			cursor++;
		}
		if (openTag[cursor] !== "=") {
			pos = cursor;
			continue;
		}
		cursor++;
		while (cursor < openTag.length && /\s/.test(openTag[cursor] ?? "")) {
			cursor++;
		}
		const quote = openTag[cursor];
		if (quote === '"' || quote === "'") {
			const end = openTag.indexOf(quote, cursor + 1);
			if (end === -1) {
				return undefined;
			}
			return openTag.slice(cursor + 1, end);
		}
		let end = cursor;
		while (end < openTag.length && !/[\s>]/.test(openTag[end] ?? "")) {
			end++;
		}
		return openTag.slice(cursor, end);
	}
	return undefined;
}

function decodeHtmlEntities(input: string): string {
	if (!input.includes("&")) {
		return input;
	}
	return input.replace(
		/&(?:#(\d+)|#x([0-9a-fA-F]+)|amp|lt|gt|quot|apos|nbsp|#39);/g,
		(match, dec: string | undefined, hex: string | undefined) => {
			if (dec) {
				const code = Number.parseInt(dec, 10);
				return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
					? String.fromCodePoint(code)
					: match;
			}
			if (hex) {
				const code = Number.parseInt(hex, 16);
				return Number.isFinite(code) && code >= 0 && code <= 0x10ffff
					? String.fromCodePoint(code)
					: match;
			}
			switch (match) {
				case "&amp;":
					return "&";
				case "&lt;":
					return "<";
				case "&gt;":
					return ">";
				case "&quot;":
					return '"';
				case "&apos;":
				case "&#39;":
					return "'";
				case "&nbsp;":
					return " ";
				default:
					return match;
			}
		},
	);
}

function stripTagsLinear(raw: string): string {
	let out = "";
	let inTag = false;
	for (let i = 0; i < raw.length; i++) {
		const ch = raw[i];
		if (ch === "<") {
			inTag = true;
			continue;
		}
		if (ch === ">") {
			inTag = false;
			continue;
		}
		if (!inTag) {
			out += ch;
		}
	}
	return decodeHtmlEntities(out).replace(/\s+/g, " ").trim();
}

function parseTableRows(
	tableContent: string,
	lowerTable: string,
	redact: boolean,
): Record<string, string>[] | null {
	const rawRows: string[][] = [];
	let trPos = 0;
	while (trPos < lowerTable.length) {
		const trOpen = lowerTable.indexOf("<tr", trPos);
		if (trOpen === -1) {
			break;
		}
		const afterTr = lowerTable[trOpen + 3] ?? " ";
		if (!/[\s>]/.test(afterTr)) {
			trPos = trOpen + 3;
			continue;
		}
		const trOpenEnd = lowerTable.indexOf(">", trOpen + 3);
		if (trOpenEnd === -1) {
			break;
		}
		const trClose = lowerTable.indexOf("</tr>", trOpenEnd + 1);
		if (trClose === -1) {
			break;
		}

		const cells: string[] = [];
		let cellPos = trOpenEnd + 1;
		while (cellPos < trClose) {
			const thIdx = lowerTable.indexOf("<th", cellPos);
			const tdIdx = lowerTable.indexOf("<td", cellPos);
			let nextIdx = -1;
			let tagName = "";
			if (thIdx !== -1 && thIdx < trClose && (tdIdx === -1 || thIdx < tdIdx)) {
				nextIdx = thIdx;
				tagName = "th";
			} else if (tdIdx !== -1 && tdIdx < trClose) {
				nextIdx = tdIdx;
				tagName = "td";
			}
			if (nextIdx === -1) {
				break;
			}
			const afterTag = lowerTable[nextIdx + 3] ?? " ";
			if (!/[\s>]/.test(afterTag)) {
				cellPos = nextIdx + 3;
				continue;
			}
			const cellOpenEnd = lowerTable.indexOf(">", nextIdx + 3);
			if (cellOpenEnd === -1 || cellOpenEnd >= trClose) {
				break;
			}
			const closeTag = `</${tagName}>`;
			const cellClose = lowerTable.indexOf(closeTag, cellOpenEnd + 1);
			if (cellClose === -1 || cellClose > trClose) {
				break;
			}
			const cleaned = stripTagsLinear(
				tableContent.slice(cellOpenEnd + 1, cellClose),
			);
			cells.push(redact ? redactString(cleaned) : cleaned);
			cellPos = cellClose + closeTag.length;
		}
		if (cells.length > 0) {
			rawRows.push(cells);
		}
		trPos = trClose + 5;
	}

	if (rawRows.length < 2) {
		return null;
	}
	const headerRow = rawRows[0] ?? [];
	const usedKeys = new Set<string>();
	const headers = headerRow.map((h, idx) => {
		const base = h || `col_${idx + 1}`;
		let key = base;
		let suffix = 2;
		while (usedKeys.has(key)) {
			key = `${base}_${suffix++}`;
		}
		usedKeys.add(key);
		return key;
	});

	const rows: Record<string, string>[] = [];
	for (let r = 1; r < rawRows.length; r++) {
		const values = rawRows[r] ?? [];
		const obj: Record<string, string> = {};
		for (let c = 0; c < headers.length; c++) {
			const key = headers[c] ?? `col_${c + 1}`;
			obj[key] = values[c] ?? "";
		}
		rows.push(redact ? (redactValue(obj) as Record<string, string>) : obj);
	}
	return rows.length > 0 ? rows : null;
}

/**
 * Extracts structured blocks (__NEXT_DATA__, __NUXT_DATA__, JSON-LD, and semantic tables)
 * from raw HTML using strictly linear O(N) scanning and inert JSON/text parsing.
 */
export function extractHtmlBlocks(
	html: string,
	options: { redact?: boolean } = {},
): ExtractedHtmlBlock[] {
	if (Buffer.byteLength(html, "utf8") > MAX_HTML_BYTES) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`HTML input exceeds maximum allowed size (${MAX_HTML_BYTES} bytes).`,
			false,
			"Provide a smaller HTML document within the 10 MB cap.",
		);
	}
	const redact = options.redact ?? true;
	const lower = html.toLowerCase();
	const counts: Record<HtmlSourceKind, number> = {
		"next-data": 0,
		"nuxt-data": 0,
		"json-ld": 0,
		"html-table": 0,
	};
	const blocks: ExtractedHtmlBlock[] = [];

	// 1. Linear scan of <script> tags for __NEXT_DATA__, __NUXT_DATA__, and application/ld+json
	let pos = 0;
	while (pos < lower.length) {
		const openIdx = lower.indexOf("<script", pos);
		if (openIdx === -1) {
			break;
		}
		const after = lower[openIdx + 7] ?? " ";
		if (!/[\s>]/.test(after)) {
			pos = openIdx + 7;
			continue;
		}
		const openEnd = lower.indexOf(">", openIdx + 7);
		if (openEnd === -1) {
			break;
		}
		const closeIdx = lower.indexOf("</script>", openEnd + 1);
		if (closeIdx === -1) {
			break;
		}
		const openTag = html.slice(openIdx, openEnd + 1);
		const idAttr = getAttrValue(openTag, "id");
		const typeAttr = getAttrValue(openTag, "type")
			?.split(";")[0]
			?.toLowerCase()
			.trim();
		let kind: HtmlSourceKind | null = null;
		let label = "html_data";
		if (idAttr === "__NEXT_DATA__") {
			kind = "next-data";
			label = "next_data";
		} else if (idAttr === "__NUXT_DATA__") {
			kind = "nuxt-data";
			label = "nuxt_data";
		} else if (typeAttr === "application/ld+json") {
			kind = "json-ld";
			label = "json_ld";
		}
		if (kind) {
			const rawJson = html.slice(openEnd + 1, closeIdx).trim();
			if (rawJson.length > 0) {
				let parsed: unknown;
				let parsedOk = false;
				try {
					parsed = JSON.parse(rawJson);
					parsedOk = true;
				} catch {
					// Skip malformed script JSON without failing valid sibling blocks
				}
				if (parsedOk) {
					const selectorIndex = counts[kind];
					counts[kind] += 1;
					blocks.push({
						htmlSource: { kind, selectorIndex },
						data: redact ? redactValue(parsed) : parsed,
						label,
					});
				}
			}
		}
		pos = closeIdx + 9;
	}

	// 2. Linear scan of semantic <table> blocks
	pos = 0;
	while (pos < lower.length) {
		const openIdx = lower.indexOf("<table", pos);
		if (openIdx === -1) {
			break;
		}
		const after = lower[openIdx + 6] ?? " ";
		if (!/[\s>]/.test(after)) {
			pos = openIdx + 6;
			continue;
		}
		const openEnd = lower.indexOf(">", openIdx + 6);
		if (openEnd === -1) {
			break;
		}
		let depth = 1;
		let scan = openEnd + 1;
		let closeIdx = -1;
		while (scan < lower.length && depth > 0) {
			const nextOpen = lower.indexOf("<table", scan);
			const nextClose = lower.indexOf("</table>", scan);
			if (nextClose === -1) break;
			if (nextOpen !== -1 && nextOpen < nextClose) {
				if (/[\s>]/.test(lower[nextOpen + 6] ?? " ")) {
					depth += 1;
				}
				scan = nextOpen + 6;
			} else {
				depth -= 1;
				if (depth === 0) {
					closeIdx = nextClose;
				}
				scan = nextClose + 8;
			}
		}
		if (closeIdx === -1) {
			break;
		}
		const tableSlice = html.slice(openEnd + 1, closeIdx);
		const lowerSlice = lower.slice(openEnd + 1, closeIdx);
		const rows = parseTableRows(tableSlice, lowerSlice, redact);
		if (rows) {
			const selectorIndex = counts["html-table"];
			counts["html-table"] += 1;
			blocks.push({
				htmlSource: { kind: "html-table", selectorIndex },
				data: rows,
				label: "html_table",
			});
		}
		pos = closeIdx + 8;
	}

	return blocks;
}

/** Extracts a single structured block matching the given HtmlSourceSpec (or undefined if missing). */
export function extractHtmlBlockBySource(
	html: string,
	htmlSource: HtmlSourceSpec,
): unknown {
	const targetIdx = htmlSource.selectorIndex ?? 0;
	const blocks = extractHtmlBlocks(html, { redact: false });
	const match = blocks.find(
		(b) =>
			b.htmlSource.kind === htmlSource.kind &&
			b.htmlSource.selectorIndex === targetIdx,
	);
	return match?.data;
}

function inferJsonSchema(value: unknown, depth = 0): JsonSchemaObject {
	if (depth > 5) {
		return { type: "object" };
	}
	if (value === null) {
		return { type: "null" };
	}
	if (Array.isArray(value)) {
		return {
			type: "array",
			items:
				value.length > 0
					? inferJsonSchema(value[0], depth + 1)
					: { type: "object" },
		};
	}
	if (typeof value === "object") {
		const properties: Record<string, unknown> = {};
		for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
			properties[k] = inferJsonSchema(v, depth + 1);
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

function inferHtmlRootPointer(data: unknown): {
	rootPointer: string;
	compactFields: string[];
} {
	if (Array.isArray(data)) {
		const first = data[0];
		return {
			rootPointer: "",
			compactFields:
				first && typeof first === "object" && !Array.isArray(first)
					? Object.keys(first as Record<string, unknown>).slice(0, 8)
					: [],
		};
	}
	if (!data || typeof data !== "object") {
		return { rootPointer: "", compactFields: [] };
	}
	const rec = data as Record<string, unknown>;
	const props = rec.props;
	if (props && typeof props === "object" && !Array.isArray(props)) {
		const pageProps = (props as Record<string, unknown>).pageProps;
		if (
			pageProps &&
			typeof pageProps === "object" &&
			!Array.isArray(pageProps)
		) {
			const ppRec = pageProps as Record<string, unknown>;
			for (const key of ["items", "data", "results", "records"]) {
				const arr = ppRec[key];
				if (Array.isArray(arr) && arr[0] && typeof arr[0] === "object") {
					return {
						rootPointer: `/props/pageProps/${key}`,
						compactFields: Object.keys(arr[0] as Record<string, unknown>).slice(
							0,
							8,
						),
					};
				}
			}
			return {
				rootPointer: "/props/pageProps",
				compactFields: Object.keys(ppRec).slice(0, 8),
			};
		}
	}
	for (const key of ["items", "data", "results", "records"]) {
		const candidate = rec[key];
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
	}
	return {
		rootPointer: "",
		compactFields: Object.keys(rec).slice(0, 8),
	};
}

function resolvePathTemplate(
	locator: string | undefined,
	baseUrl: string,
): string {
	const candidate = locator ?? baseUrl;
	try {
		const u = new URL(candidate);
		return u.pathname?.startsWith("/") ? u.pathname : "/";
	} catch {
		return "/";
	}
}

/**
 * Deterministically ingests raw HTML into a validated GraftSpec (source.kind = "html-extract")
 * by extracting __NEXT_DATA__, __NUXT_DATA__, JSON-LD, and semantic HTML tables.
 */
export function ingestHtml(
	rawHtml: string,
	options: HtmlIngestOptions = {},
): GraftSpec {
	if (Buffer.byteLength(rawHtml, "utf8") > MAX_HTML_BYTES) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`HTML input exceeds maximum allowed size (${MAX_HTML_BYTES} bytes).`,
			false,
			"Provide a smaller HTML document within the 10 MB cap.",
		);
	}
	const wallUrl =
		options.responseUrl ??
		options.locator ??
		options.baseUrl ??
		"https://example.com";
	const wall = detectChallengeOrAuthWall({
		status: options.responseStatus ?? 200,
		url: wallUrl,
		headers: options.responseHeaders ?? {},
		bodyText: rawHtml,
	});
	if (wall === "CHALLENGE_BLOCKED") {
		throw new ApigraftError(
			"CHALLENGE_BLOCKED",
			`Anti-bot challenge detected while ingesting HTML from '${wallUrl}'.`,
			false,
			"Do not bypass challenges; use an authorized API spec or authenticated user session.",
		);
	}
	if (wall === "AUTH_REQUIRED") {
		throw new ApigraftError(
			"AUTH_REQUIRED",
			`Authentication required while ingesting HTML from '${wallUrl}'.`,
			false,
			"Authenticate via 'apigraft vault set' or '--cdp' in a user-logged-in browser.",
		);
	}

	const blocks = extractHtmlBlocks(rawHtml, { redact: true });
	if (blocks.length === 0) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"No structured HTML blocks (__NEXT_DATA__, __NUXT_DATA__, JSON-LD, or HTML table) were found.",
			false,
			"Provide an HTML document with embedded structured data or capture XHR traffic via 'apigraft capture'.",
		);
	}

	const baseUrl = (options.baseUrl ?? "https://api.example.com").replace(
		/\/+$/,
		"",
	);
	let defaultHostname = "html-site";
	if (!options.specId && !options.name) {
		try {
			defaultHostname = new URL(baseUrl).hostname;
		} catch (err) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Invalid baseUrl '${baseUrl}' for HTML ingest.`,
				false,
				"Provide a valid http:// or https:// baseUrl.",
				{ cause: err },
			);
		}
	}
	const pathTemplate = resolvePathTemplate(options.locator, baseUrl);
	const specId = slugifySpecId(
		options.specId ?? options.name ?? defaultHostname,
	);
	const title = options.name ?? `HTML ${specId}`;
	const now = new Date().toISOString();
	const usedOpIds = new Set<string>();

	const operations: OperationSpec[] = blocks.map((block) => {
		const rawOpName =
			block.htmlSource.selectorIndex === 0
				? `get_${block.label}`
				: `get_${block.label}_${block.htmlSource.selectorIndex}`;
		const opId = dedupeOpId(normalizeOpId(rawOpName), usedOpIds);
		const resource = normalizeResource(block.label);
		const { rootPointer, compactFields } = inferHtmlRootPointer(block.data);
		const kindLabel = block.htmlSource.kind;
		return {
			opId,
			resource,
			action: "get",
			summary:
				`Extract ${kindLabel} #${block.htmlSource.selectorIndex} from ${pathTemplate}`.slice(
					0,
					80,
				),
			description: buildDescription(
				undefined,
				`Extract structured ${kindLabel} data (index ${block.htmlSource.selectorIndex}) from GET ${pathTemplate}`,
			),
			method: "GET",
			pathTemplate,
			params: [],
			responseSchema: inferJsonSchema(block.data),
			extraction: {
				rootPointer,
				compactFields,
				htmlSource: block.htmlSource,
			},
			annotations: defaultAnnotations("GET", opId),
			examples: [
				{
					args: {},
					expectedStatus: 200,
					expectedShapeHash: computeShapeHash(block.data),
				},
			],
			healMeta: {
				triggerUrlTemplate: `${baseUrl}${pathTemplate}`,
				lastVerifiedAt: now,
				consecutiveFailures: 0,
			},
		};
	});

	const spec: GraftSpec = {
		schemaVersion: "1.0.0",
		specId,
		name: title,
		title,
		description: `Structured operations extracted deterministically from HTML (${blocks.length} block${blocks.length === 1 ? "" : "s"})`,
		version: "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "html-extract",
			locator: redactString(options.locator ?? "inline.html"),
			contentHash: computeContentHash(rawHtml),
		},
		baseUrl,
		auth: options.auth ?? { kind: "none", authRef: null },
		operations,
		toolGroups: buildToolGroups(operations),
	};

	return finalizeIngestedSpec(spec, options);
}
