import { randomUUID } from "node:crypto";
import { mkdirSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { stringify as stringifyYaml } from "yaml";
import {
	ApigraftError,
	type ExportOpenApiOptions,
	ExportOpenApiOptionsSchema,
} from "../contracts/envelopes.js";
import {
	type AuthPolicy,
	type GraftSpec,
	GraftSpecSchema,
	type OperationSpec,
} from "../contracts/graft-spec.js";
import {
	assertNoSecretsInSpec,
	containsSecret,
} from "../security/redaction.js";

export interface ExportOpenApiResult {
	format: "json" | "yaml";
	outPath: string | null;
	content: string;
	operationCount: number;
}

function buildSecuritySchemes(auth: AuthPolicy): {
	securitySchemes?: Record<string, Record<string, unknown>>;
	security?: Array<Record<string, string[]>>;
} {
	if (auth.kind === "none") {
		return {};
	}
	const schemeName = auth.authRef ?? "apiAuth";
	if (auth.kind === "bearer") {
		return {
			securitySchemes: {
				[schemeName]: {
					type: "http",
					scheme: "bearer",
				},
			},
			security: [{ [schemeName]: [] }],
		};
	}
	if (auth.kind === "cookie-vault") {
		return {
			securitySchemes: {
				[schemeName]: {
					type: "apiKey",
					in: "cookie",
					name: auth.headerName ?? "session",
				},
			},
			security: [{ [schemeName]: [] }],
		};
	}
	return {
		securitySchemes: {
			[schemeName]: {
				type: "apiKey",
				in: "header",
				name: auth.headerName ?? "X-API-Key",
			},
		},
		security: [{ [schemeName]: [] }],
	};
}

function buildOperationObject(op: OperationSpec): Record<string, unknown> {
	const parameters = op.params.map((p) => ({
		name: p.name,
		in: p.location,
		required: p.location === "path" ? true : p.required,
		description: p.description,
		schema: p.schema,
	}));

	const responses: Record<string, unknown> = {
		"200": op.responseSchema
			? {
					description: "Successful response",
					content: {
						"application/json": {
							schema: op.responseSchema,
						},
					},
				}
			: {
					description: "Successful response",
				},
	};

	const operationObj: Record<string, unknown> = {
		operationId: op.opId,
		summary: op.summary,
		description: op.description,
		tags: [op.resource],
		...(parameters.length > 0 ? { parameters } : {}),
		...(op.requestBodySchema
			? {
					requestBody: {
						required: true,
						content: {
							"application/json": {
								schema: op.requestBodySchema,
							},
						},
					},
				}
			: {}),
		responses,
	};

	return operationObj;
}

/** Builds a secret-free OpenAPI 3.1.0 document object from a validated GraftSpec. */
export function buildSpecOpenApiDocument(
	spec: GraftSpec,
): Record<string, unknown> {
	const parsed = GraftSpecSchema.parse(spec);
	assertNoSecretsInSpec(parsed);

	const paths: Record<string, Record<string, unknown>> = {};
	for (const op of parsed.operations) {
		const methodKey = op.method.toLowerCase();
		const pathEntry = paths[op.pathTemplate] ?? {};
		pathEntry[methodKey] = buildOperationObject(op);
		paths[op.pathTemplate] = pathEntry;
	}

	const { securitySchemes, security } = buildSecuritySchemes(parsed.auth);

	return {
		openapi: "3.1.0",
		info: {
			title: parsed.title,
			version: parsed.version,
			description: parsed.description,
		},
		servers: [{ url: parsed.baseUrl }],
		paths,
		...(securitySchemes ? { components: { securitySchemes } } : {}),
		...(security ? { security } : {}),
	};
}

function assertNoSecretsInDocument(value: unknown, path: string): void {
	if (typeof value === "string") {
		if (containsSecret(value)) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Raw secret detected in exported OpenAPI document at ${path}.`,
				false,
				"Strip raw credentials from the GraftSpec before exporting.",
			);
		}
		return;
	}
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			assertNoSecretsInDocument(value[i], `${path}[${i}]`);
		}
		return;
	}
	if (value && typeof value === "object") {
		for (const [key, val] of Object.entries(value)) {
			assertNoSecretsInDocument(val, `${path}.${key}`);
		}
	}
}

/** Exports a GraftSpec as a standalone, secret-free OpenAPI 3.1.0 JSON or YAML document. */
export function exportOpenApiDocument(
	spec: GraftSpec,
	options: ExportOpenApiOptions,
): ExportOpenApiResult {
	const parsedOpts = ExportOpenApiOptionsSchema.safeParse(options);
	if (!parsedOpts.success) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid OpenAPI export options: ${parsedOpts.error.issues[0]?.message ?? "schema error"}`,
			false,
			"Pass format 'json' or 'yaml' and an optional non-empty outPath.",
		);
	}

	const doc = buildSpecOpenApiDocument(spec);
	assertNoSecretsInDocument(doc, "openapi");
	const content =
		parsedOpts.data.format === "json"
			? `${JSON.stringify(doc, null, 2)}\n`
			: stringifyYaml(doc);

	let outPath: string | null = null;
	if (parsedOpts.data.outPath) {
		outPath = parsedOpts.data.outPath;
		mkdirSync(dirname(outPath), { recursive: true });
		const tmpPath = `${outPath}.${randomUUID()}.tmp`;
		writeFileSync(tmpPath, content, "utf8");
		renameSync(tmpPath, outPath);
	}

	return {
		format: parsedOpts.data.format,
		outPath,
		content,
		operationCount: spec.operations.length,
	};
}
