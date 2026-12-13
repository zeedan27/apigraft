import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import {
	ApigraftError,
	type CompileManifest,
	CompileManifestSchema,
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

function renderTsClient(spec: GraftSpec): string {
	const className = `${toPascalCase(spec.specId)}Client`;
	const envVar = authEnvVarName(spec);
	const hasAuth = envVar !== null;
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
	lines.push("\t): Promise<unknown> {");
	lines.push(`\t\tconst url = new URL(\`\${this.baseUrl}\${path}\`);`);
	lines.push("\t\tfor (const [k, v] of Object.entries(query)) {");
	lines.push(
		"\t\t\tif (v !== undefined && v !== null) url.searchParams.set(k, String(v));",
	);
	lines.push("\t\t}");
	lines.push("\t\tconst reqHeaders: Record<string, string> = {");
	lines.push('\t\t\taccept: "application/json",');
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
	lines.push("\t\tconst data = await res.json();");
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
		const compactFieldsJson = JSON.stringify(
			op.extraction.compactFields,
		).replace(/","/g, '", "');
		lines.push("\t\treturn this.request(");
		lines.push(`\t\t\t${JSON.stringify(op.method)},`);
		lines.push("\t\t\tpath,");
		lines.push("\t\t\tquery,");
		lines.push("\t\t\theaders,");
		lines.push(`\t\t\t${bodyArg},`);
		lines.push(`\t\t\t${compactFieldsJson},`);
		lines.push("\t\t\toptions,");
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
		outputDir: options.outputDir,
		generatedFiles,
		toolCount: validated.operations.length,
		gradeScore: null,
	});
}
