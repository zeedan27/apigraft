import { parse as parseYaml } from "yaml";
import { ApigraftError } from "../contracts/envelopes.js";
import type {
	AuthPolicy,
	GraftSpec,
	JsonSchemaObject,
	OperationSpec,
	ParamSpec,
} from "../contracts/graft-spec.js";
import { redactString } from "../security/redaction.js";
import {
	buildDescription,
	buildToolGroups,
	computeContentHash,
	dedupeOpId,
	defaultAnnotations,
	filterByIncludeExclude,
	finalizeIngestedSpec,
	type IngestOptions,
	normalizeResource,
	slugifySpecId,
} from "./index.js";

const HTTP_METHODS = ["get", "post", "put", "patch", "delete"] as const;
const SENSITIVE_HEADER_PARAMS = new Set([
	"authorization",
	"proxy-authorization",
	"cookie",
]);

function isRecord(val: unknown): val is Record<string, unknown> {
	return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function resolvePointer(
	root: Record<string, unknown>,
	pointer: string,
): unknown {
	if (!pointer.startsWith("#/")) {
		return undefined;
	}
	const parts = pointer
		.slice(2)
		.split("/")
		.map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
	let current: unknown = root;
	for (const part of parts) {
		if (!isRecord(current)) {
			return undefined;
		}
		current = current[part];
	}
	return current;
}

function deref(
	root: Record<string, unknown>,
	node: unknown,
	visited: Set<string>,
): unknown {
	if (Array.isArray(node)) {
		return node.map((item) => deref(root, item, visited));
	}
	if (!isRecord(node)) {
		return node;
	}
	const ref = node.$ref;
	if (typeof ref === "string" && ref.startsWith("#/")) {
		if (visited.has(ref)) {
			return { type: "object" };
		}
		const target = resolvePointer(root, ref);
		if (!target) {
			return { type: "object" };
		}
		const nextVisited = new Set(visited);
		nextVisited.add(ref);
		return deref(root, target, nextVisited);
	}
	const out: Record<string, unknown> = {};
	for (const [k, v] of Object.entries(node)) {
		out[k] = deref(root, v, visited);
	}
	return out;
}

function extractAuthPolicy(doc: Record<string, unknown>): AuthPolicy {
	const components = isRecord(doc.components) ? doc.components : undefined;
	const schemes =
		components && isRecord(components.securitySchemes)
			? components.securitySchemes
			: isRecord(doc.securityDefinitions)
				? doc.securityDefinitions
				: undefined;

	if (!schemes) {
		return { kind: "none", authRef: null };
	}

	const preferredNames: string[] = [];
	if (Array.isArray(doc.security)) {
		for (const item of doc.security) {
			if (isRecord(item)) {
				preferredNames.push(...Object.keys(item));
			}
		}
	}
	const candidateNames = [
		...preferredNames,
		...Object.keys(schemes).filter((k) => !preferredNames.includes(k)),
	];

	for (const name of candidateNames) {
		const rawScheme = schemes[name];
		if (!isRecord(rawScheme)) {
			continue;
		}
		const type = String(rawScheme.type ?? "").toLowerCase();
		const scheme = String(rawScheme.scheme ?? "").toLowerCase();
		if (type === "http" && scheme === "bearer") {
			return { kind: "bearer", authRef: name, headerName: "Authorization" };
		}
		if (type === "apikey") {
			const loc = String(rawScheme.in ?? "header").toLowerCase();
			if (loc === "cookie") {
				return { kind: "cookie-vault", authRef: name };
			}
			const headerName =
				typeof rawScheme.name === "string" && rawScheme.name.length > 0
					? rawScheme.name
					: "X-API-Key";
			return { kind: "api-key", authRef: name, headerName };
		}
		if (type === "oauth2" || type === "openidconnect") {
			return { kind: "bearer", authRef: name, headerName: "Authorization" };
		}
	}
	return { kind: "none", authRef: null };
}

function extractBaseUrl(
	doc: Record<string, unknown>,
	explicitBaseUrl?: string,
): string {
	if (explicitBaseUrl) {
		return explicitBaseUrl.replace(/\/+$/, "");
	}
	if (Array.isArray(doc.servers) && doc.servers.length > 0) {
		const first = doc.servers[0];
		if (isRecord(first) && typeof first.url === "string") {
			const trimmed = first.url.trim();
			if (/^https?:\/\//i.test(trimmed)) {
				return trimmed.replace(/\/+$/, "");
			}
		}
	}
	if (typeof doc.host === "string" && doc.host.length > 0) {
		const schemes = Array.isArray(doc.schemes) ? doc.schemes : [];
		const scheme =
			typeof schemes[0] === "string" &&
			(schemes[0] === "http" || schemes[0] === "https")
				? schemes[0]
				: "https";
		const basePath = typeof doc.basePath === "string" ? doc.basePath : "";
		return `${scheme}://${doc.host}${basePath}`.replace(/\/+$/, "");
	}
	return "https://api.example.com";
}

function extractCompactFields(schema: JsonSchemaObject | undefined): string[] {
	if (!schema) {
		return [];
	}
	if (isRecord(schema.properties)) {
		return Object.keys(schema.properties).slice(0, 8);
	}
	if (isRecord(schema.items) && isRecord(schema.items.properties)) {
		return Object.keys(schema.items.properties).slice(0, 8);
	}
	return [];
}

function deriveResourceFromPath(pathTemplate: string, tags: unknown): string {
	if (Array.isArray(tags) && typeof tags[0] === "string" && tags[0].trim()) {
		return normalizeResource(tags[0]);
	}
	const segments = pathTemplate
		.split("/")
		.filter((s) => s && !s.startsWith("{") && !/^v\d+$/i.test(s));
	return normalizeResource(segments[0] ?? "item");
}

function deriveAction(
	method: OperationSpec["method"],
	pathTemplate: string,
): string {
	if (method === "GET") {
		return pathTemplate.includes("{") ? "get" : "list";
	}
	if (method === "POST") {
		return "create";
	}
	if (method === "PUT" || method === "PATCH") {
		return "update";
	}
	return "delete";
}

/** Deterministically ingests an OpenAPI 3.0/3.1 or Swagger 2.0 specification string. */
export function ingestOpenApi(
	rawContent: string,
	options: IngestOptions = {},
): GraftSpec {
	let parsedRaw: unknown;
	try {
		parsedRaw = parseYaml(rawContent);
	} catch (error) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Failed to parse OpenAPI document as YAML/JSON.",
			false,
			"Ensure the input is valid OpenAPI YAML or JSON.",
			{ cause: error },
		);
	}

	if (!isRecord(parsedRaw) || !isRecord(parsedRaw.paths)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"OpenAPI document must be an object with a 'paths' map.",
			false,
			"Provide a valid OpenAPI 3.x or Swagger 2.0 specification.",
		);
	}

	const info = isRecord(parsedRaw.info) ? parsedRaw.info : {};
	const title =
		typeof info.title === "string" && info.title.trim()
			? redactString(info.title.trim())
			: "Imported API";
	const version =
		typeof info.version === "string" && info.version.trim()
			? info.version.trim()
			: "1.0.0";
	const docDescription =
		typeof info.description === "string" && info.description.trim()
			? redactString(info.description.trim())
			: `${title} API specification`;

	const specId = slugifySpecId(options.specId ?? title);
	const baseUrl = extractBaseUrl(parsedRaw, options.baseUrl);
	const auth = extractAuthPolicy(parsedRaw);

	const usedOpIds = new Set<string>();
	const operations: OperationSpec[] = [];

	for (const [rawPath, rawPathItem] of Object.entries(parsedRaw.paths)) {
		if (!isRecord(rawPathItem)) {
			continue;
		}
		const pathTemplate = rawPath.startsWith("/") ? rawPath : `/${rawPath}`;
		const pathLevelParams = Array.isArray(rawPathItem.parameters)
			? rawPathItem.parameters
			: [];

		for (const methodKey of HTTP_METHODS) {
			const rawOp = rawPathItem[methodKey];
			if (!isRecord(rawOp)) {
				continue;
			}
			const method = methodKey.toUpperCase() as OperationSpec["method"];
			const rawOpId =
				typeof rawOp.operationId === "string" && rawOp.operationId.trim()
					? rawOp.operationId.trim()
					: `${methodKey}_${pathTemplate}`;
			const opId = dedupeOpId(rawOpId, usedOpIds);

			if (
				!filterByIncludeExclude(
					pathTemplate,
					options.include,
					options.exclude,
				) &&
				!filterByIncludeExclude(opId, options.include, options.exclude)
			) {
				continue;
			}
			if (
				options.exclude &&
				(options.exclude.some(
					(pat) =>
						pathTemplate &&
						pat &&
						filterByIncludeExclude(pathTemplate, undefined, [pat]) === false,
				) ||
					options.exclude.some(
						(pat) => filterByIncludeExclude(opId, undefined, [pat]) === false,
					))
			) {
				continue;
			}

			const mergedParams = new Map<string, ParamSpec>();
			const opLevelParams = Array.isArray(rawOp.parameters)
				? rawOp.parameters
				: [];

			for (const rawParamItem of [...pathLevelParams, ...opLevelParams]) {
				const resolvedParam = deref(parsedRaw, rawParamItem, new Set());
				if (!isRecord(resolvedParam)) {
					continue;
				}
				const name =
					typeof resolvedParam.name === "string"
						? resolvedParam.name.trim()
						: "";
				const loc = String(resolvedParam.in ?? "query").toLowerCase();
				if (
					!name ||
					(loc !== "path" &&
						loc !== "query" &&
						loc !== "header" &&
						loc !== "cookie")
				) {
					continue;
				}
				if (
					loc === "header" &&
					SENSITIVE_HEADER_PARAMS.has(name.toLowerCase())
				) {
					continue;
				}
				const schemaObj: JsonSchemaObject = isRecord(resolvedParam.schema)
					? (resolvedParam.schema as JsonSchemaObject)
					: {
							type:
								typeof resolvedParam.type === "string"
									? resolvedParam.type
									: "string",
						};
				mergedParams.set(`${loc}:${name}`, {
					name,
					location: loc,
					required: loc === "path" ? true : Boolean(resolvedParam.required),
					description: redactString(
						typeof resolvedParam.description === "string" &&
							resolvedParam.description.trim()
							? resolvedParam.description.trim()
							: `${loc} parameter ${name}`,
					),
					schema: schemaObj,
				});
			}

			let requestBodySchema: JsonSchemaObject | undefined;
			if (isRecord(rawOp.requestBody)) {
				const resolvedBody = deref(parsedRaw, rawOp.requestBody, new Set());
				if (
					isRecord(resolvedBody) &&
					isRecord(resolvedBody.content) &&
					isRecord(resolvedBody.content["application/json"]) &&
					isRecord(resolvedBody.content["application/json"].schema)
				) {
					requestBodySchema = resolvedBody.content["application/json"]
						.schema as JsonSchemaObject;
				}
			} else {
				for (const rawParamItem of [...pathLevelParams, ...opLevelParams]) {
					const resolvedParam = deref(parsedRaw, rawParamItem, new Set());
					if (
						isRecord(resolvedParam) &&
						resolvedParam.in === "body" &&
						isRecord(resolvedParam.schema)
					) {
						requestBodySchema = resolvedParam.schema as JsonSchemaObject;
					}
				}
			}

			let responseSchema: JsonSchemaObject | undefined;
			if (isRecord(rawOp.responses)) {
				const successResp =
					rawOp.responses["200"] ??
					rawOp.responses["201"] ??
					rawOp.responses.default;
				const resolvedResp = deref(parsedRaw, successResp, new Set());
				if (isRecord(resolvedResp)) {
					if (
						isRecord(resolvedResp.content) &&
						isRecord(resolvedResp.content["application/json"]) &&
						isRecord(resolvedResp.content["application/json"].schema)
					) {
						responseSchema = resolvedResp.content["application/json"]
							.schema as JsonSchemaObject;
					} else if (isRecord(resolvedResp.schema)) {
						responseSchema = resolvedResp.schema as JsonSchemaObject;
					}
				}
			}

			const summaryRaw =
				typeof rawOp.summary === "string" && rawOp.summary.trim()
					? redactString(rawOp.summary.trim())
					: `${method} ${pathTemplate}`;
			const summary = summaryRaw.slice(0, 80);
			const description = buildDescription(
				typeof rawOp.description === "string" ? rawOp.description : summaryRaw,
				`${method} ${pathTemplate} operation`,
			);

			operations.push({
				opId,
				resource: deriveResourceFromPath(pathTemplate, rawOp.tags),
				action: deriveAction(method, pathTemplate),
				summary,
				description,
				method,
				pathTemplate,
				params: Array.from(mergedParams.values()),
				...(requestBodySchema ? { requestBodySchema } : {}),
				...(responseSchema ? { responseSchema } : {}),
				extraction: {
					rootPointer: "",
					compactFields: extractCompactFields(responseSchema),
				},
				annotations: defaultAnnotations(method, opId),
				examples: [],
			});
		}
	}

	const now = new Date().toISOString();
	const spec: GraftSpec = {
		schemaVersion: "1.0.0",
		specId,
		name: options.name ?? title,
		title,
		description: docDescription,
		version,
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "openapi",
			locator: options.locator ?? "openapi.yaml",
			contentHash: computeContentHash(rawContent),
		},
		baseUrl,
		auth,
		operations,
		toolGroups: buildToolGroups(operations),
	};

	return finalizeIngestedSpec(spec, options);
}
