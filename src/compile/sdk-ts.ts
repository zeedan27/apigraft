import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
	ApigraftError,
	type CompileManifest,
	CompileManifestSchema,
	type CompileMode,
	type CompileTarget,
	type EvalCase,
	EvalCaseSchema,
} from "../contracts/envelopes.js";
import {
	type GraftSpec,
	GraftSpecSchema,
	type OperationSpec,
	type ToolGroupSpec,
} from "../contracts/graft-spec.js";
import type { McpToolDefinition } from "../grade/rules.js";
import {
	assertNoSecretsInSpec,
	containsSecret,
} from "../security/redaction.js";
import { assertSafePath } from "../storage/paths.js";

export interface CompileOptions {
	outputDir: string;
	transport?: "stdio" | "http";
	minScore?: number;
	mode?: CompileMode;
}

const RESERVED_IDENTIFIERS = new Set([
	"self",
	"body",
	"compact",
	"action",
	"verbose",
	"in",
	"is",
	"for",
	"from",
	"class",
	"import",
	"global",
	"async",
	"await",
	"def",
	"return",
	"pass",
	"with",
	"as",
	"if",
	"else",
	"elif",
	"while",
	"try",
	"except",
	"finally",
	"raise",
	"yield",
	"lambda",
	"nonlocal",
	"assert",
	"del",
	"break",
	"continue",
	"and",
	"or",
	"not",
	"true",
	"false",
	"null",
	"none",
	"default",
	"switch",
	"case",
	"function",
	"const",
	"let",
	"var",
	"export",
]);

export function sanitizeIdentifier(raw: string): string {
	const cleaned = raw.replace(/[^a-zA-Z0-9_]+/g, "_").replace(/^_+|_+$/g, "");
	const base = !cleaned
		? "item"
		: /^[a-zA-Z_]/.test(cleaned)
			? cleaned
			: `op_${cleaned}`;
	return RESERVED_IDENTIFIERS.has(base.toLowerCase()) ? `${base}_param` : base;
}

/** Builds a collision-free identifier mapping for a list of parameter names. */
export function buildSafeParamNames(names: string[]): Map<string, string> {
	const used = new Set<string>();
	const map = new Map<string, string>();
	for (const name of names) {
		let candidate = sanitizeIdentifier(name);
		let idx = 2;
		while (used.has(candidate)) {
			candidate = `${sanitizeIdentifier(name)}_${idx}`;
			idx += 1;
		}
		used.add(candidate);
		map.set(name, candidate);
	}
	return map;
}

export function toSnakeCase(raw: string): string {
	const cleaned = raw
		.replace(/([a-z0-9])([A-Z])/g, "$1_$2")
		.toLowerCase()
		.replace(/[^a-z0-9_]+/g, "_")
		.replace(/^_+|_+$/g, "");
	if (!cleaned) return "item";
	return /^[a-z]/.test(cleaned) ? cleaned : `op_${cleaned}`;
}

export function toCamelCase(raw: string): string {
	const snake = toSnakeCase(raw);
	return snake.replace(/_([a-z0-9])/g, (_, ch: string) => ch.toUpperCase());
}

export function toPascalCase(raw: string): string {
	const camel = toCamelCase(raw);
	return camel.charAt(0).toUpperCase() + camel.slice(1);
}

export function authEnvVarName(spec: GraftSpec): string | null {
	if (spec.auth.kind === "none" || !spec.auth.authRef) {
		return null;
	}
	const normalized = spec.auth.authRef
		.toUpperCase()
		.replace(/[^A-Z0-9]+/g, "_")
		.replace(/^_+|_+$/g, "");
	return `APIGRAFT_${normalized || "AUTH_TOKEN"}`;
}

/** Validates relPath via assertSafePath and writes content atomically inside outputDir. */
export function writeCompiledFile(
	outputDir: string,
	relPath: string,
	content: string,
): string {
	const targetPath = assertSafePath(outputDir, relPath);
	mkdirSync(dirname(targetPath), { recursive: true });
	const tmpPath = `${targetPath}.${randomUUID()}.tmp`;
	writeFileSync(tmpPath, content, "utf8");
	renameSync(tmpPath, targetPath);
	return relPath.replace(/\\/g, "/");
}

/** Synthesizes CRUD toolGroups when spec.toolGroups is empty and >=3 ops share a resource. */
export function ensureGroupedSpec(spec: GraftSpec): GraftSpec {
	if (spec.toolGroups.length > 0) {
		return spec;
	}
	const byResource = new Map<string, OperationSpec[]>();
	for (const op of spec.operations) {
		const res = toSnakeCase(op.resource);
		const list = byResource.get(res) ?? [];
		list.push(op);
		byResource.set(res, list);
	}
	const toolGroups: ToolGroupSpec[] = [];
	const usedNames = new Set<string>();
	for (const [resource, ops] of byResource.entries()) {
		if (ops.length >= 3) {
			const maxResLen = 64 - "manage_".length;
			let toolName = `manage_${resource.slice(0, maxResLen)}`.replace(
				/_+$/,
				"",
			);
			let suffix = 2;
			while (usedNames.has(toolName)) {
				const s = `_${suffix}`;
				toolName = `manage_${resource.slice(0, maxResLen - s.length)}${s}`;
				suffix += 1;
			}
			usedNames.add(toolName);
			toolGroups.push({
				toolName,
				resource,
				grouped: true,
				operationIds: ops.map((o) => o.opId),
			});
		}
	}
	return {
		...spec,
		toolGroups,
	};
}

/** Validates GraftSpec and checks for zero raw secrets before compilation. */
export function validateSpecForCompile(spec: GraftSpec): GraftSpec {
	const parsed = GraftSpecSchema.safeParse(spec);
	if (!parsed.success) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid GraftSpec for compilation: ${parsed.error.issues[0]?.message ?? "schema error"}`,
			false,
			"Validate or re-ingest the GraftSpec before compiling.",
		);
	}
	assertNoSecretsInSpec(parsed.data);
	return parsed.data;
}

/** Generates an agent-facing SKILL.md guide without raw credentials. */
export function generateSkillMd(
	spec: GraftSpec,
	target: CompileTarget,
	tools: McpToolDefinition[],
): string {
	const envVar = authEnvVarName(spec);
	const skillName = toSnakeCase(spec.specId).replace(/_/g, "-");
	const cleanDescription = spec.description.replace(/\r?\n/g, " ").trim();
	const firstOp = spec.operations[0]?.opId ?? "operation";
	const quickStartByTarget: Record<CompileTarget, string[]> = {
		"sdk-ts": [
			"```ts",
			`import { ${toPascalCase(spec.specId)}Client } from "./client.js";`,
			`const client = new ${toPascalCase(spec.specId)}Client();`,
			`const result = await client.${toCamelCase(firstOp)}({});`,
			"```",
		],
		"sdk-py": [
			"```python",
			`from client import ${toPascalCase(spec.specId)}Client`,
			`client = ${toPascalCase(spec.specId)}Client()`,
			`result = client.${toSnakeCase(firstOp)}()`,
			"```",
		],
		"mcp-ts": [
			"```bash",
			"npm install && npm run build && node dist/server.js",
			"```",
			"- Set `APIGRAFT_ALLOW_WRITES=1` to enable mutating operations, and pass `verbose: true` to return full unprojected payloads.",
		],
		"mcp-py": [
			"```bash",
			"uv run python server.py",
			"# or: pip install -e . && python server.py",
			"```",
			"- Set `APIGRAFT_ALLOW_WRITES=1` to enable mutating operations, and pass `verbose=True` to return full unprojected payloads.",
		],
	};

	const lines: string[] = [
		"---",
		`name: ${skillName}`,
		`description: ${cleanDescription}`,
		"---",
		"",
		`# ${spec.title} (${target})`,
		"",
		spec.description,
		"",
		`- **Spec ID:** \`${spec.specId}\` (revision ${spec.revision})`,
		`- **Base URL:** \`${spec.baseUrl}\``,
		`- **Auth:** ${
			envVar
				? `Set \`${envVar}\` in environment variables (\`${spec.auth.kind}\`). Never hardcode secrets.`
				: "None"
		}`,
		"- **Write Safety:** Mutating operations require explicit opt-in (`APIGRAFT_ALLOW_WRITES=1` for MCP servers).",
		...(target === "sdk-ts" &&
		(spec.source.kind === "web-learn" || spec.source.kind === "har-capture")
			? [
					"- **Browser / WebExtension Note:** Browser and MV3 service-worker runtimes enforce CORS and attach browser-controlled `Origin`/`Referer` headers unlike server-side Node.js/Python runtimes; some web endpoints may reject cross-origin browser requests with HTTP `403`.",
				]
			: []),
		"",
		"## Routing",
		"",
		`- **USE FOR:** ${spec.title} operations targeting \`${spec.baseUrl}\` (${
			Array.from(new Set(spec.operations.map((op) => op.resource))).join(
				", ",
			) || "general"
		}; ${spec.operations.filter((op) => op.annotations.readOnlyHint).length} read-only, ${
			spec.operations.filter((op) => !op.annotations.readOnlyHint).length
		} mutating).`,
		`- **DO NOT USE FOR:** Unrelated domains outside \`${spec.baseUrl}\`, anti-bot/CAPTCHA/auth bypass, or unapproved mutating calls without explicit user authorization.`,
		"",
		"## Quick Start",
		"",
		...quickStartByTarget[target],
		"",
		"## Available Tools / Operations",
		"",
	];

	if (tools.length > 0) {
		for (const tool of tools) {
			const ro = tool.annotations?.readOnlyHint ? "read-only" : "mutating";
			lines.push(`- \`${tool.name}\` (${ro}): ${tool.description ?? ""}`);
		}
	} else {
		for (const op of spec.operations) {
			const ro = op.annotations.readOnlyHint ? "read-only" : "mutating";
			lines.push(
				`- \`${op.opId}\` (${op.method} ${op.pathTemplate}, ${ro}): ${op.description}`,
			);
		}
	}

	const warningEntries = spec.operations.flatMap((op) =>
		(op.warnings ?? []).map((warning) => ({
			opId: op.opId,
			warning: warning.replace(/\r?\n/g, " ").trim(),
		})),
	);
	if (warningEntries.length > 0) {
		lines.push("", "## Warnings", "");
		for (const entry of warningEntries) {
			lines.push(`- \`${entry.opId}\`: ${entry.warning}`);
		}
	}
	lines.push("");

	const md = lines.join("\n");
	if (containsSecret(md)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Generated SKILL.md contained a potential secret pattern.",
			false,
			"Remove raw credentials from spec metadata before compiling.",
		);
	}
	return md;
}

function defaultArgForSchema(schema: Record<string, unknown>): unknown {
	if (Array.isArray(schema.enum) && schema.enum.length > 0) {
		return schema.enum[0];
	}
	if (schema.type === "integer" || schema.type === "number") return 1;
	if (schema.type === "boolean") return true;
	if (schema.type === "array") return [];
	if (schema.type === "object") return {};
	return "sample";
}

/** Generates deterministic EvalCase[] derived from spec operations and examples. */
export function generateEvalCases(
	spec: GraftSpec,
	isMcpTarget: boolean,
): EvalCase[] {
	const groupedLookup = new Map<string, { toolName: string; action: string }>();
	for (const group of spec.toolGroups) {
		if (!group.grouped) continue;
		for (const opId of group.operationIds) {
			const op = spec.operations.find((o) => o.opId === opId);
			if (op) {
				groupedLookup.set(opId, {
					toolName: group.toolName,
					action: op.action,
				});
			}
		}
	}

	const cases: EvalCase[] = [];
	for (const op of spec.operations) {
		const grouped = isMcpTarget ? groupedLookup.get(op.opId) : undefined;
		const toolName = grouped
			? grouped.toolName
			: isMcpTarget
				? toSnakeCase(op.opId)
				: op.opId;

		const example = op.examples[0];
		const baseArgs: Record<string, unknown> = example
			? { ...example.args }
			: Object.fromEntries(
					op.params
						.filter((p) => p.required)
						.map((p) => [p.name, defaultArgForSchema(p.schema)]),
				);
		if (!example && op.requestBodySchema && baseArgs.body === undefined) {
			baseArgs.body = {};
		}

		const args = grouped ? { action: grouped.action, ...baseArgs } : baseArgs;
		const expectOk = isMcpTarget ? op.annotations.readOnlyHint : true;

		const evalCase = EvalCaseSchema.parse({
			id: `eval_${toSnakeCase(op.opId)}`,
			toolName,
			args,
			expectOk,
			...(isMcpTarget && !op.annotations.readOnlyHint
				? { expectErrorCode: "WRITE_NOT_ALLOWED" as const }
				: {}),
			naturalLanguagePrompt: `${op.summary}: ${op.description}`,
		});
		cases.push(evalCase);
	}
	if (spec.operations.length > 0) {
		cases.push(
			EvalCaseSchema.parse({
				id: "eval_should_not_trigger_out_of_scope",
				toolName: "__none__",
				args: {},
				expectOk: false,
				expectErrorCode: "OP_NOT_FOUND",
				shouldNotTrigger: true,
				naturalLanguagePrompt: `Unrelated request outside ${spec.title}: translate a poem into French without calling any API tool.`,
			}),
		);
	}
	return cases;
}

function tsTypeForSchema(schema: Record<string, unknown> | undefined): string {
	const t = schema?.type;
	if (t === "integer" || t === "number") return "number";
	if (t === "boolean") return "boolean";
	if (t === "array") return "unknown[]";
	if (t === "object") return "Record<string, unknown>";
	return "string";
}

function formatPropertyAccess(obj: string, key: string): string {
	return /^[a-zA-Z_$][a-zA-Z0-9_$]*$/.test(key)
		? `${obj}.${key}`
		: `${obj}[${JSON.stringify(key)}]`;
}

/** Emits zero-dependency linear TypeScript HTML structured-block extraction helpers. */
export function renderTsHtmlExtractorHelpers(): string[] {
	return [
		"interface HtmlSourceSpec {",
		'\tkind: "next-data" | "nuxt-data" | "json-ld" | "html-table";',
		"\tselectorIndex?: number;",
		"}",
		"",
		"function getHtmlAttr(openTag: string, attrName: string): string | undefined {",
		"\tconst needle = attrName.toLowerCase();",
		"\tlet pos = 0;",
		'\twhile (pos < openTag.length && !/[\\s>]/.test(openTag[pos] ?? "")) pos++;',
		"\twhile (pos < openTag.length) {",
		'\t\twhile (pos < openTag.length && /[\\s/]/.test(openTag[pos] ?? "")) pos++;',
		'\t\tif (pos >= openTag.length || openTag[pos] === ">") break;',
		"\t\tconst nameStart = pos;",
		'\t\twhile (pos < openTag.length && !/[\\s=/>]/.test(openTag[pos] ?? "")) pos++;',
		"\t\tconst name = openTag.slice(nameStart, pos).toLowerCase();",
		'\t\twhile (pos < openTag.length && /\\s/.test(openTag[pos] ?? "")) pos++;',
		"\t\tlet value: string | undefined;",
		'\t\tif (openTag[pos] === "=") {',
		"\t\t\tpos++;",
		'\t\t\twhile (pos < openTag.length && /\\s/.test(openTag[pos] ?? "")) pos++;',
		"\t\t\tconst quote = openTag[pos];",
		"\t\t\tif (quote === '\"' || quote === \"'\") {",
		"\t\t\t\tconst end = openTag.indexOf(quote, pos + 1);",
		"\t\t\t\tif (end === -1) return undefined;",
		"\t\t\t\tvalue = openTag.slice(pos + 1, end);",
		"\t\t\t\tpos = end + 1;",
		"\t\t\t} else {",
		"\t\t\t\tconst valStart = pos;",
		'\t\t\t\twhile (pos < openTag.length && !/[\\s>]/.test(openTag[pos] ?? "")) pos++;',
		"\t\t\t\tvalue = openTag.slice(valStart, pos);",
		"\t\t\t}",
		"\t\t}",
		"\t\tif (name === needle) return value;",
		"\t}",
		"\treturn undefined;",
		"}",
		"",
		"function decodeHtmlEntities(input: string): string {",
		'\tif (!input.includes("&")) return input;',
		"\treturn input.replace(",
		"\t\t/&(?:#(\\d+)|#x([0-9a-fA-F]+)|amp|lt|gt|quot|apos|nbsp|#39);/g,",
		"\t\t(match, dec: string | undefined, hex: string | undefined) => {",
		"\t\t\tif (dec) {",
		"\t\t\t\tconst code = Number.parseInt(dec, 10);",
		"\t\t\t\treturn Number.isFinite(code) && code >= 0 && code <= 0x10ffff",
		"\t\t\t\t\t? String.fromCodePoint(code)",
		"\t\t\t\t\t: match;",
		"\t\t\t}",
		"\t\t\tif (hex) {",
		"\t\t\t\tconst code = Number.parseInt(hex, 16);",
		"\t\t\t\treturn Number.isFinite(code) && code >= 0 && code <= 0x10ffff",
		"\t\t\t\t\t? String.fromCodePoint(code)",
		"\t\t\t\t\t: match;",
		"\t\t\t}",
		"\t\t\tswitch (match) {",
		'\t\t\t\tcase "&amp;":',
		'\t\t\t\t\treturn "&";',
		'\t\t\t\tcase "&lt;":',
		'\t\t\t\t\treturn "<";',
		'\t\t\t\tcase "&gt;":',
		'\t\t\t\t\treturn ">";',
		'\t\t\t\tcase "&quot;":',
		"\t\t\t\t\treturn '\"';",
		'\t\t\t\tcase "&apos;":',
		'\t\t\t\tcase "&#39;":',
		'\t\t\t\t\treturn "\'";',
		'\t\t\t\tcase "&nbsp;":',
		'\t\t\t\t\treturn " ";',
		"\t\t\t\tdefault:",
		"\t\t\t\t\treturn match;",
		"\t\t\t}",
		"\t\t},",
		"\t);",
		"}",
		"",
		"function stripHtmlTags(raw: string): string {",
		'\tlet out = "";',
		"\tlet inTag = false;",
		"\tfor (let i = 0; i < raw.length; i++) {",
		"\t\tconst ch = raw[i];",
		'\t\tif (ch === "<") {',
		"\t\t\tinTag = true;",
		"\t\t\tcontinue;",
		"\t\t}",
		'\t\tif (ch === ">") {',
		"\t\t\tinTag = false;",
		"\t\t\tcontinue;",
		"\t\t}",
		"\t\tif (!inTag) out += ch;",
		"\t}",
		'\treturn decodeHtmlEntities(out).replace(/\\s+/g, " ").trim();',
		"}",
		"",
		"function parseHtmlTable(",
		"\ttableContent: string,",
		"\tlowerTable: string,",
		"): Record<string, string>[] | null {",
		"\tconst rawRows: string[][] = [];",
		"\tlet trPos = 0;",
		"\twhile (trPos < lowerTable.length) {",
		'\t\tconst trOpen = lowerTable.indexOf("<tr", trPos);',
		"\t\tif (trOpen === -1) break;",
		'\t\tconst afterTr = lowerTable[trOpen + 3] ?? " ";',
		"\t\tif (!/\\s|>/.test(afterTr)) {",
		"\t\t\ttrPos = trOpen + 3;",
		"\t\t\tcontinue;",
		"\t\t}",
		'\t\tconst trOpenEnd = lowerTable.indexOf(">", trOpen + 3);',
		"\t\tif (trOpenEnd === -1) break;",
		'\t\tconst trClose = lowerTable.indexOf("</tr>", trOpenEnd + 1);',
		"\t\tif (trClose === -1) break;",
		"\t\tconst cells: string[] = [];",
		"\t\tlet cellPos = trOpenEnd + 1;",
		"\t\twhile (cellPos < trClose) {",
		'\t\t\tconst thIdx = lowerTable.indexOf("<th", cellPos);',
		'\t\t\tconst tdIdx = lowerTable.indexOf("<td", cellPos);',
		"\t\t\tlet nextIdx = -1;",
		'\t\t\tlet tagName = "";',
		"\t\t\tif (thIdx !== -1 && thIdx < trClose && (tdIdx === -1 || thIdx < tdIdx)) {",
		"\t\t\t\tnextIdx = thIdx;",
		'\t\t\t\ttagName = "th";',
		"\t\t\t} else if (tdIdx !== -1 && tdIdx < trClose) {",
		"\t\t\t\tnextIdx = tdIdx;",
		'\t\t\t\ttagName = "td";',
		"\t\t\t}",
		"\t\t\tif (nextIdx === -1) break;",
		'\t\t\tconst afterTag = lowerTable[nextIdx + 3] ?? " ";',
		"\t\t\tif (!/\\s|>/.test(afterTag)) {",
		"\t\t\t\tcellPos = nextIdx + 3;",
		"\t\t\t\tcontinue;",
		"\t\t\t}",
		'\t\t\tconst cellOpenEnd = lowerTable.indexOf(">", nextIdx + 3);',
		"\t\t\tif (cellOpenEnd === -1 || cellOpenEnd >= trClose) break;",
		`\t\t\tconst closeTag = \`</\${tagName}>\`;`,
		"\t\t\tconst cellClose = lowerTable.indexOf(closeTag, cellOpenEnd + 1);",
		"\t\t\tif (cellClose === -1 || cellClose > trClose) break;",
		"\t\t\tcells.push(stripHtmlTags(tableContent.slice(cellOpenEnd + 1, cellClose)));",
		"\t\t\tcellPos = cellClose + closeTag.length;",
		"\t\t}",
		"\t\tif (cells.length > 0) rawRows.push(cells);",
		"\t\ttrPos = trClose + 5;",
		"\t}",
		"\tif (rawRows.length < 2) return null;",
		"\tconst headerRow = rawRows[0] ?? [];",
		"\tconst usedKeys = new Set<string>();",
		"\tconst headers = headerRow.map((h, idx) => {",
		`\t\tconst base = h || \`col_\${idx + 1}\`;`,
		"\t\tlet key = base;",
		"\t\tlet suffix = 2;",
		"\t\twhile (usedKeys.has(key)) {",
		`\t\t\tkey = \`\${base}_\${suffix++}\`;`,
		"\t\t}",
		"\t\tusedKeys.add(key);",
		"\t\treturn key;",
		"\t});",
		"\tconst rows: Record<string, string>[] = [];",
		"\tfor (let r = 1; r < rawRows.length; r++) {",
		"\t\tconst values = rawRows[r] ?? [];",
		"\t\tconst obj: Record<string, string> = {};",
		"\t\tfor (let c = 0; c < headers.length; c++) {",
		`\t\t\tobj[headers[c] ?? \`col_\${c + 1}\`] = values[c] ?? "";`,
		"\t\t}",
		"\t\trows.push(obj);",
		"\t}",
		"\treturn rows.length > 0 ? rows : null;",
		"}",
		"",
		"function extractHtmlBlock(html: string, source: HtmlSourceSpec): unknown {",
		"\tconst targetIdx = source.selectorIndex ?? 0;",
		"\tconst lower = html.toLowerCase();",
		"\tlet seen = 0;",
		'\tif (source.kind === "html-table") {',
		"\t\tlet pos = 0;",
		"\t\twhile (pos < lower.length) {",
		'\t\t\tconst openIdx = lower.indexOf("<table", pos);',
		"\t\t\tif (openIdx === -1) break;",
		'\t\t\tconst after = lower[openIdx + 6] ?? " ";',
		"\t\t\tif (!/\\s|>/.test(after)) {",
		"\t\t\t\tpos = openIdx + 6;",
		"\t\t\t\tcontinue;",
		"\t\t\t}",
		'\t\t\tconst openEnd = lower.indexOf(">", openIdx + 6);',
		"\t\t\tif (openEnd === -1) break;",
		"\t\t\tlet depth = 1;",
		"\t\t\tlet scan = openEnd + 1;",
		"\t\t\tlet closeIdx = -1;",
		"\t\t\twhile (scan < lower.length && depth > 0) {",
		'\t\t\t\tconst nextOpen = lower.indexOf("<table", scan);',
		'\t\t\t\tconst nextClose = lower.indexOf("</table>", scan);',
		"\t\t\t\tif (nextClose === -1) break;",
		"\t\t\t\tif (nextOpen !== -1 && nextOpen < nextClose) {",
		'\t\t\t\t\tconst afterNested = lower[nextOpen + 6] ?? " ";',
		"\t\t\t\t\tif (/\\s|>/.test(afterNested)) depth += 1;",
		"\t\t\t\t\tscan = nextOpen + 6;",
		"\t\t\t\t} else {",
		"\t\t\t\t\tdepth -= 1;",
		"\t\t\t\t\tif (depth === 0) closeIdx = nextClose;",
		"\t\t\t\t\tscan = nextClose + 8;",
		"\t\t\t\t}",
		"\t\t\t}",
		"\t\t\tif (closeIdx === -1) break;",
		"\t\t\tconst rows = parseHtmlTable(",
		"\t\t\t\thtml.slice(openEnd + 1, closeIdx),",
		"\t\t\t\tlower.slice(openEnd + 1, closeIdx),",
		"\t\t\t);",
		"\t\t\tif (rows) {",
		"\t\t\t\tif (seen === targetIdx) return rows;",
		"\t\t\t\tseen += 1;",
		"\t\t\t}",
		"\t\t\tpos = closeIdx + 8;",
		"\t\t}",
		"\t\treturn undefined;",
		"\t}",
		"\tlet pos = 0;",
		"\twhile (pos < lower.length) {",
		'\t\tconst openIdx = lower.indexOf("<script", pos);',
		"\t\tif (openIdx === -1) break;",
		'\t\tconst after = lower[openIdx + 7] ?? " ";',
		"\t\tif (!/\\s|>/.test(after)) {",
		"\t\t\tpos = openIdx + 7;",
		"\t\t\tcontinue;",
		"\t\t}",
		'\t\tconst openEnd = lower.indexOf(">", openIdx + 7);',
		"\t\tif (openEnd === -1) break;",
		'\t\tconst closeIdx = lower.indexOf("</script>", openEnd + 1);',
		"\t\tif (closeIdx === -1) break;",
		"\t\tconst openTag = html.slice(openIdx, openEnd + 1);",
		'\t\tconst idAttr = getHtmlAttr(openTag, "id");',
		'\t\tconst typeAttr = getHtmlAttr(openTag, "type")',
		'\t\t\t?.split(";")[0]',
		"\t\t\t?.toLowerCase()",
		"\t\t\t.trim();",
		"\t\tconst matched =",
		'\t\t\t(source.kind === "next-data" && idAttr === "__NEXT_DATA__") ||',
		'\t\t\t(source.kind === "nuxt-data" && idAttr === "__NUXT_DATA__") ||',
		'\t\t\t(source.kind === "json-ld" && typeAttr === "application/ld+json");',
		"\t\tif (matched) {",
		"\t\t\tconst rawJson = html.slice(openEnd + 1, closeIdx).trim();",
		"\t\t\tif (rawJson.length > 0) {",
		"\t\t\t\tlet parsed: unknown;",
		"\t\t\t\tlet ok = false;",
		"\t\t\t\ttry {",
		"\t\t\t\t\tparsed = JSON.parse(rawJson);",
		"\t\t\t\t\tok = true;",
		"\t\t\t\t} catch {",
		"\t\t\t\t\t// Skip malformed script JSON without failing sibling blocks",
		"\t\t\t\t}",
		"\t\t\t\tif (ok) {",
		"\t\t\t\t\tif (seen === targetIdx) return parsed;",
		"\t\t\t\t\tseen += 1;",
		"\t\t\t\t}",
		"\t\t\t}",
		"\t\t}",
		"\t\tpos = closeIdx + 9;",
		"\t}",
		"\treturn undefined;",
		"}",
		"",
		"function resolveJsonPointer(data: unknown, pointer: string): unknown {",
		'\tif (!pointer || pointer === "/") return data;',
		"\tconst parts = pointer",
		'\t\t.replace(/^\\//, "")',
		'\t\t.split("/")',
		'\t\t.map((p) => p.replace(/~1/g, "/").replace(/~0/g, "~"));',
		"\tlet current: unknown = data;",
		"\tfor (const seg of parts) {",
		"\t\tif (current === null || current === undefined) return undefined;",
		"\t\tif (Array.isArray(current)) {",
		"\t\t\tif (!/^(?:0|[1-9][0-9]*)$/.test(seg)) return undefined;",
		"\t\t\tcurrent = current[Number(seg)];",
		'\t\t} else if (typeof current === "object") {',
		"\t\t\tconst rec = current as Record<string, unknown>;",
		"\t\t\tcurrent = Object.hasOwn(rec, seg) ? rec[seg] : undefined;",
		"\t\t} else {",
		"\t\t\treturn undefined;",
		"\t\t}",
		"\t}",
		"\treturn current;",
		"}",
		"",
	];
}

/** Emits stdlib-only Python HTML structured-block extraction helpers. */
export function renderPyHtmlExtractorHelpers(): string[] {
	return [
		"class _ApigraftHtmlExtractor(HTMLParser):",
		"    def __init__(self) -> None:",
		"        super().__init__(convert_charrefs=True)",
		'        self.blocks: dict[str, list[Any]] = {"next-data": [], "nuxt-data": [], "json-ld": [], "html-table": []}',
		"        self._script_kind: Optional[str] = None",
		"        self._script_buf: list[str] = []",
		"        self._table_depth = 0",
		"        self._rows: list[list[str]] = []",
		"        self._row: Optional[list[str]] = None",
		"        self._cell_buf: Optional[list[str]] = None",
		"",
		"    def handle_starttag(self, tag: str, attrs: list[tuple[str, Optional[str]]]) -> None:",
		"        t = tag.lower()",
		'        attr_map = {k.lower(): (v or "") for k, v in attrs}',
		'        if t == "script":',
		'            script_id = attr_map.get("id", "")',
		'            script_type = attr_map.get("type", "").split(";")[0].lower().strip()',
		'            if script_id == "__NEXT_DATA__":',
		'                self._script_kind = "next-data"',
		'            elif script_id == "__NUXT_DATA__":',
		'                self._script_kind = "nuxt-data"',
		'            elif script_type == "application/ld+json":',
		'                self._script_kind = "json-ld"',
		"            else:",
		"                self._script_kind = None",
		"            self._script_buf = []",
		'        elif t == "table":',
		"            self._table_depth += 1",
		"            if self._table_depth == 1:",
		"                self._rows = []",
		'        elif t == "tr" and self._table_depth == 1:',
		"            self._row = []",
		'        elif t in ("th", "td") and self._table_depth == 1 and self._row is not None:',
		"            self._cell_buf = []",
		"",
		"    def handle_data(self, data: str) -> None:",
		"        if self._script_kind is not None:",
		"            self._script_buf.append(data)",
		"        elif self._cell_buf is not None:",
		"            self._cell_buf.append(data)",
		"",
		"    def handle_endtag(self, tag: str) -> None:",
		"        t = tag.lower()",
		'        if t == "script" and self._script_kind is not None:',
		'            raw_json = "".join(self._script_buf).strip()',
		"            kind = self._script_kind",
		"            self._script_kind = None",
		"            self._script_buf = []",
		"            if raw_json:",
		"                try:",
		"                    self.blocks[kind].append(json.loads(raw_json))",
		"                except json.JSONDecodeError:",
		"                    pass",
		'        elif t in ("th", "td") and self._cell_buf is not None and self._row is not None:',
		'            self._row.append(" ".join("".join(self._cell_buf).split()))',
		"            self._cell_buf = None",
		'        elif t == "tr" and self._row is not None:',
		"            if self._row:",
		"                self._rows.append(self._row)",
		"            self._row = None",
		'        elif t == "table" and self._table_depth > 0:',
		"            if self._table_depth == 1 and len(self._rows) >= 2:",
		"                headers: list[str] = []",
		"                used: set[str] = set()",
		"                for idx, h in enumerate(self._rows[0]):",
		'                    base = h or f"col_{idx + 1}"',
		"                    key = base",
		"                    suffix = 2",
		"                    while key in used:",
		'                        key = f"{base}_{suffix}"',
		"                        suffix += 1",
		"                    used.add(key)",
		"                    headers.append(key)",
		"                table_rows = [",
		'                    {headers[c]: (r[c] if c < len(r) else "") for c in range(len(headers))}',
		"                    for r in self._rows[1:]",
		"                ]",
		"                if table_rows:",
		'                    self.blocks["html-table"].append(table_rows)',
		"                self._rows = []",
		"            self._table_depth -= 1",
		"",
		"",
		"def _extract_html_block(html_text: str, html_source: dict[str, Any]) -> tuple[bool, Any]:",
		"    parser = _ApigraftHtmlExtractor()",
		"    parser.feed(html_text)",
		'    kind = str(html_source.get("kind", ""))',
		'    idx = int(html_source.get("selectorIndex", 0))',
		"    items = parser.blocks.get(kind, [])",
		"    if 0 <= idx < len(items):",
		"        return True, items[idx]",
		"    return False, None",
		"",
		"",
		"def _resolve_json_pointer(data: Any, pointer: str) -> Any:",
		'    if not pointer or pointer == "/":',
		"        return data",
		"    current: Any = data",
		'    trimmed = pointer[1:] if pointer.startswith("/") else pointer',
		'    for raw_seg in trimmed.split("/"):',
		'        seg = raw_seg.replace("~1", "/").replace("~0", "~")',
		"        if current is None:",
		"            return None",
		"        if isinstance(current, list):",
		'            if not (seg == "0" or (seg.isascii() and seg.isdigit() and not seg.startswith("0"))):',
		"                return None",
		"            idx = int(seg)",
		"            current = current[idx] if 0 <= idx < len(current) else None",
		"        elif isinstance(current, dict):",
		"            current = current.get(seg)",
		"        else:",
		"            return None",
		"    return current",
		"",
	];
}

function formatTsStringLiteral(value: string): string {
	if (value.includes('"') && !value.includes("'")) {
		return `'${value.replace(/\\/g, "\\\\").replace(/\r/g, "\\r").replace(/\n/g, "\\n")}'`;
	}
	return JSON.stringify(value);
}

function renderTsClient(spec: GraftSpec): string {
	const className = `${toPascalCase(spec.specId)}Client`;
	const envVar = authEnvVarName(spec);
	const hasAuth = envVar !== null;
	const hasHtmlOps = spec.operations.some((op) =>
		Boolean(op.extraction.htmlSource),
	);
	const lines: string[] = [
		"// Generated by apigraft sdk-ts compiler. Zero external runtime dependencies.",
		"",
		"export interface ClientOptions {",
		"\tbaseUrl?: string;",
		...(hasAuth ? ["\tauthToken?: string;"] : []),
		"\tfetchImpl?: typeof fetch;",
		"}",
		"",
		"export interface CallOptions {",
		"\tcompact?: boolean;",
		"\tfields?: string[];",
		"}",
		"",
		"function projectCompact(data: unknown, fields: string[]): unknown {",
		'\tif (!data || typeof data !== "object" || fields.length === 0) return data;',
		"\tif (Array.isArray(data)) {",
		"\t\treturn data.map((item) => projectCompact(item, fields));",
		"\t}",
		"\tconst out: Record<string, unknown> = {};",
		"\tconst record = data as Record<string, unknown>;",
		"\tfor (const f of fields) {",
		"\t\tif (Object.hasOwn(record, f)) out[f] = record[f];",
		"\t}",
		"\treturn out;",
		"}",
		"",
		...(hasHtmlOps ? renderTsHtmlExtractorHelpers() : []),
	];

	const paramNameMaps = new Map<string, Map<string, string>>();
	for (const op of spec.operations) {
		const nameMap = buildSafeParamNames(op.params.map((p) => p.name));
		paramNameMaps.set(op.opId, nameMap);
		const ifaceName = `${toPascalCase(op.opId)}Params`;
		if (op.params.length === 0 && !op.requestBodySchema) {
			lines.push(`export type ${ifaceName} = Record<string, never>;`, "");
			continue;
		}
		lines.push(`export interface ${ifaceName} {`);
		for (const p of op.params) {
			const opt = p.required ? "" : "?";
			const safeId = nameMap.get(p.name) ?? sanitizeIdentifier(p.name);
			lines.push(`\t${safeId}${opt}: ${tsTypeForSchema(p.schema)};`);
		}
		if (op.requestBodySchema) {
			lines.push("\tbody?: Record<string, unknown>;");
		}
		lines.push("}", "");
	}

	lines.push(`export class ${className} {`);
	lines.push("\tprivate readonly baseUrl: string;");
	if (hasAuth) {
		lines.push("\tprivate readonly authToken: string | undefined;");
	}
	lines.push("\tprivate readonly fetchImpl: typeof fetch;");
	lines.push("");
	lines.push("\tconstructor(options: ClientOptions = {}) {");
	lines.push(
		`\t\tthis.baseUrl = (options.baseUrl ?? ${JSON.stringify(spec.baseUrl)}).replace(`,
	);
	lines.push("\t\t\t/\\/+$/,");
	lines.push('\t\t\t"",');
	lines.push("\t\t);");
	if (hasAuth) {
		lines.push("\t\tthis.authToken =");
		lines.push("\t\t\toptions.authToken ??");
		lines.push('\t\t\t(typeof process !== "undefined" && process.env');
		lines.push(`\t\t\t\t? process.env.${envVar}`);
		lines.push("\t\t\t\t: undefined);");
	}
	lines.push("\t\tthis.fetchImpl =");
	lines.push(
		"\t\t\toptions.fetchImpl ?? ((input, init) => globalThis.fetch(input, init));",
	);
	lines.push("\t}", "");

	lines.push("\tprivate async request(");
	lines.push("\t\tmethod: string,");
	lines.push("\t\tpath: string,");
	lines.push("\t\tquery: Record<string, unknown>,");
	lines.push("\t\theaders: Record<string, string>,");
	lines.push("\t\tbody?: unknown,");
	lines.push("\t\tcompactFields: string[] = [],");
	lines.push("\t\topts: CallOptions = {},");
	if (hasHtmlOps) {
		lines.push("\t\thtmlSource?: HtmlSourceSpec,");
		lines.push('\t\trootPointer = "",');
	}
	lines.push("\t): Promise<unknown> {");
	lines.push(`\t\tconst url = new URL(\`\${this.baseUrl}\${path}\`);`);
	lines.push("\t\tfor (const [k, v] of Object.entries(query)) {");
	lines.push(
		"\t\t\tif (v !== undefined && v !== null) url.searchParams.set(k, String(v));",
	);
	lines.push("\t\t}");
	lines.push("\t\tconst reqHeaders: Record<string, string> = {");
	lines.push(
		hasHtmlOps
			? '\t\t\taccept: htmlSource\n\t\t\t\t? "text/html,application/xhtml+xml"\n\t\t\t\t: "application/json",'
			: '\t\t\taccept: "application/json",',
	);
	lines.push("\t\t\t...headers,");
	lines.push("\t\t};");
	if (hasAuth) {
		const headerName = spec.auth.headerName ?? "Authorization";
		const headerAccess = formatPropertyAccess("reqHeaders", headerName);
		if (spec.auth.kind === "bearer") {
			lines.push("\t\tif (this.authToken) {");
			lines.push(
				`\t\t\t${headerAccess} = this.authToken.startsWith("Bearer ")`,
			);
			lines.push("\t\t\t\t? this.authToken");
			lines.push(`\t\t\t\t: \`Bearer \${this.authToken}\`;`);
			lines.push("\t\t}");
		} else if (spec.auth.kind === "cookie-vault") {
			lines.push("\t\tif (this.authToken) {");
			lines.push("\t\t\treqHeaders.Cookie = reqHeaders.Cookie");
			lines.push(`\t\t\t\t? \`\${reqHeaders.Cookie}; \${this.authToken}\``);
			lines.push("\t\t\t\t: this.authToken;");
			lines.push("\t\t}");
		} else {
			lines.push(`\t\tif (this.authToken) ${headerAccess} = this.authToken;`);
		}
	}
	lines.push("\t\tlet serializedBody: string | undefined;");
	lines.push('\t\tif (body !== undefined && method !== "GET") {');
	lines.push('\t\t\treqHeaders["content-type"] = "application/json";');
	lines.push("\t\t\tserializedBody = JSON.stringify(body);");
	lines.push("\t\t}");
	lines.push("\t\tconst res = await this.fetchImpl(url.toString(), {");
	lines.push("\t\t\tmethod,");
	lines.push("\t\t\theaders: reqHeaders,");
	lines.push("\t\t\tbody: serializedBody,");
	lines.push("\t\t});");
	lines.push("\t\tif (!res.ok)");
	lines.push(
		`\t\t\tthrow new Error(\`HTTP \${res.status} calling \${method} \${path}\`);`,
	);
	lines.push("\t\tif (res.status === 204) return null;");
	if (hasHtmlOps) {
		lines.push("\t\tlet data: unknown;");
		lines.push("\t\tif (htmlSource) {");
		lines.push("\t\t\tconst html = await res.text();");
		lines.push("\t\t\tconst extracted = extractHtmlBlock(html, htmlSource);");
		lines.push("\t\t\tif (extracted === undefined) {");
		lines.push("\t\t\t\tthrow new Error(");
		lines.push(
			`\t\t\t\t\t\`HTML block \${htmlSource.kind}#\${htmlSource.selectorIndex ?? 0} not found calling \${method} \${path}\`,`,
		);
		lines.push("\t\t\t\t);");
		lines.push("\t\t\t}");
		lines.push("\t\t\tdata = resolveJsonPointer(extracted, rootPointer);");
		lines.push("\t\t} else {");
		lines.push("\t\t\tdata = await res.json();");
		lines.push("\t\t}");
	} else {
		lines.push("\t\tconst data = await res.json();");
	}
	lines.push(
		"\t\tconst fields = opts.fields ?? (opts.compact ? compactFields : []);",
	);
	lines.push(
		"\t\treturn fields.length > 0 ? projectCompact(data, fields) : data;",
	);
	lines.push("\t}");

	for (const op of spec.operations) {
		const nameMap = paramNameMaps.get(op.opId) ?? new Map<string, string>();
		const methodName = toCamelCase(op.opId);
		const ifaceName = `${toPascalCase(op.opId)}Params`;
		const hasRequired = op.params.some((p) => p.required);
		const hasPathParams = op.params.some((p) => p.location === "path");
		const hasCookieParams = op.params.some((p) => p.location === "cookie");
		const hasAnyParams = op.params.length > 0 || Boolean(op.requestBodySchema);
		const paramName = hasAnyParams ? "params" : "_params";
		const paramSig = hasRequired
			? `${paramName}: ${ifaceName}`
			: `${paramName}: ${ifaceName} = {}`;
		lines.push("");
		lines.push(`\tasync ${methodName}(`);
		lines.push(`\t\t${paramSig},`);
		lines.push("\t\toptions: CallOptions = {},");
		lines.push("\t): Promise<unknown> {");
		lines.push(
			`\t\t${hasPathParams ? "let" : "const"} path = ${JSON.stringify(op.pathTemplate)};`,
		);
		lines.push("\t\tconst query: Record<string, unknown> = {};");
		lines.push("\t\tconst headers: Record<string, string> = {};");
		if (hasCookieParams) {
			lines.push("\t\tconst cookies: string[] = [];");
		}
		for (const p of op.params) {
			const id = nameMap.get(p.name) ?? sanitizeIdentifier(p.name);
			if (p.location === "path") {
				const singleLine = `path = path.replace("{${p.name}}", encodeURIComponent(String(params.${id} ?? "")));`;
				if (singleLine.length + 4 <= 80) {
					lines.push(`\t\t${singleLine}`);
				} else {
					lines.push("\t\tpath = path.replace(");
					lines.push(`\t\t\t"{${p.name}}",`);
					lines.push(`\t\t\tencodeURIComponent(String(params.${id} ?? "")),`);
					lines.push("\t\t);");
				}
			} else if (p.location === "query") {
				lines.push(
					`\t\t${formatPropertyAccess("query", p.name)} = params.${id};`,
				);
			} else if (p.location === "header") {
				lines.push(`\t\tif (params.${id} !== undefined)`);
				lines.push(
					`\t\t\t${formatPropertyAccess("headers", p.name)} = String(params.${id});`,
				);
			} else if (p.location === "cookie") {
				lines.push(`\t\tif (params.${id} !== undefined)`);
				lines.push("\t\t\tcookies.push(");
				lines.push(
					`\t\t\t\t\`\${encodeURIComponent(${JSON.stringify(p.name)})}=\${encodeURIComponent(String(params.${id}))}\`,`,
				);
				lines.push("\t\t\t);");
			}
		}
		if (hasCookieParams) {
			lines.push(
				'\t\tif (cookies.length > 0) headers.Cookie = cookies.join("; ");',
			);
		}
		const bodyArg = op.requestBodySchema ? "params.body" : "undefined";
		const compactFieldsJson = `[${op.extraction.compactFields
			.map((f) => formatTsStringLiteral(f))
			.join(", ")}]`;
		lines.push("\t\treturn this.request(");
		lines.push(`\t\t\t${JSON.stringify(op.method)},`);
		lines.push("\t\t\tpath,");
		lines.push("\t\t\tquery,");
		lines.push("\t\t\theaders,");
		lines.push(`\t\t\t${bodyArg},`);
		lines.push(`\t\t\t${compactFieldsJson},`);
		lines.push("\t\t\toptions,");
		if (hasHtmlOps && op.extraction.htmlSource) {
			lines.push(
				`\t\t\t{ kind: ${JSON.stringify(op.extraction.htmlSource.kind)}, selectorIndex: ${op.extraction.htmlSource.selectorIndex ?? 0} },`,
			);
			lines.push(`\t\t\t${JSON.stringify(op.extraction.rootPointer)},`);
		}
		lines.push("\t\t);");
		lines.push("\t}");
	}

	lines.push("}", "");
	return lines.join("\n");
}

/** Compiles a GraftSpec into a standalone ESM TypeScript SDK package. */
export function compileSdkTs(
	spec: GraftSpec,
	options: CompileOptions,
): CompileManifest {
	if (options.mode === "meta") {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			'Compile mode "meta" is only supported for MCP targets (mcp-ts, mcp-py), not "sdk-ts".',
			false,
			"Use --mode static (default) for sdk-ts or target mcp-ts/mcp-py for --mode meta.",
		);
	}
	const validated = validateSpecForCompile(spec);
	const generatedFiles: string[] = [];

	const pkgJson = JSON.stringify(
		{
			name: `${validated.specId}-sdk`,
			version: validated.version,
			type: "module",
			main: "./dist/index.js",
			types: "./dist/index.d.ts",
			scripts: {
				build: "tsc",
				typecheck: "tsc --noEmit",
			},
			devDependencies: {
				typescript: "^5.9.0",
			},
		},
		null,
		2,
	);
	const tsconfigJson = JSON.stringify(
		{
			compilerOptions: {
				target: "ES2023",
				module: "NodeNext",
				moduleResolution: "NodeNext",
				strict: true,
				declaration: true,
				outDir: "dist",
				rootDir: "src",
				skipLibCheck: true,
			},
			include: ["src/**/*.ts"],
		},
		null,
		2,
	);

	generatedFiles.push(
		writeCompiledFile(options.outputDir, "package.json", `${pkgJson}\n`),
		writeCompiledFile(options.outputDir, "tsconfig.json", `${tsconfigJson}\n`),
		writeCompiledFile(
			options.outputDir,
			"src/client.ts",
			renderTsClient(validated),
		),
		writeCompiledFile(
			options.outputDir,
			"src/index.ts",
			'export * from "./client.js";\n',
		),
		writeCompiledFile(
			options.outputDir,
			"SKILL.md",
			generateSkillMd(validated, "sdk-ts", []),
		),
		writeCompiledFile(
			options.outputDir,
			"eval_cases.json",
			`${JSON.stringify(generateEvalCases(validated, false), null, 2)}\n`,
		),
	);

	return CompileManifestSchema.parse({
		schemaVersion: 1,
		specId: validated.specId,
		specRevision: validated.revision,
		target: "sdk-ts",
		mode: "static",
		outputDir: options.outputDir,
		generatedFiles,
		toolCount: validated.operations.length,
		gradeScore: null,
	});
}
