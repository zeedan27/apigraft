import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { ApigraftError } from "../contracts/envelopes.js";
import {
	AuthPolicySchema,
	type GraftSpec,
	type OperationSpec,
	ParamSpecSchema,
	SPEC_ID_REGEX,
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

const BriefOperationSchema = z.object({
	opId: z.string().min(2),
	resource: z.string().min(1).optional(),
	action: z.string().min(1).optional(),
	summary: z.string().min(1).max(80).optional(),
	description: z.string().min(1).optional(),
	method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
	pathTemplate: z.string().startsWith("/"),
	params: z.array(ParamSpecSchema).optional(),
	requestBodySchema: z.record(z.string(), z.unknown()).optional(),
	responseSchema: z.record(z.string(), z.unknown()).optional(),
	rootPointer: z.string().optional(),
	compactFields: z.array(z.string()).optional(),
});

export const BriefSpecSchema = z.object({
	specId: z.string().regex(SPEC_ID_REGEX).optional(),
	name: z.string().min(1).optional(),
	title: z.string().min(1),
	description: z.string().min(1).optional(),
	version: z.string().min(1).optional(),
	baseUrl: z
		.string()
		.url()
		.refine((v) => {
			const p = new URL(v).protocol;
			return p === "http:" || p === "https:";
		}, "baseUrl must use http or https protocol"),
	auth: AuthPolicySchema.optional(),
	operations: z.array(BriefOperationSchema).min(1),
});

/** Deterministically ingests a declarative brief.yaml / brief.json into a GraftSpec. */
export function ingestBrief(
	rawContent: string,
	options: IngestOptions = {},
): GraftSpec {
	let rawParsed: unknown;
	try {
		rawParsed = parseYaml(rawContent);
	} catch (error) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Failed to parse brief YAML/JSON.",
			false,
			"Fix YAML/JSON syntax in the brief file.",
			{ cause: error },
		);
	}

	const briefResult = BriefSpecSchema.safeParse(rawParsed);
	if (!briefResult.success) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid brief specification: ${briefResult.error.issues[0]?.message ?? "schema mismatch"}`,
			false,
			"Ensure brief contains title, baseUrl, and at least one valid operation.",
		);
	}

	const brief = briefResult.data;
	const usedOpIds = new Set<string>();
	const operations: OperationSpec[] = [];

	for (const op of brief.operations) {
		const opId = dedupeOpId(op.opId, usedOpIds);
		if (
			!filterByIncludeExclude(op.pathTemplate, options.include, options.exclude)
		) {
			continue;
		}
		const resource = normalizeResource(op.resource ?? op.opId);
		const action = op.action ?? op.method.toLowerCase();
		const summary = redactString(
			op.summary ?? `${op.method} ${op.pathTemplate}`,
		).slice(0, 80);
		const description = buildDescription(
			op.description,
			`${op.method} ${op.pathTemplate} operation`,
		);
		operations.push({
			opId,
			resource,
			action,
			summary,
			description,
			method: op.method,
			pathTemplate: op.pathTemplate,
			params: op.params ?? [],
			...(op.requestBodySchema
				? { requestBodySchema: op.requestBodySchema }
				: {}),
			...(op.responseSchema ? { responseSchema: op.responseSchema } : {}),
			extraction: {
				rootPointer: op.rootPointer ?? "",
				compactFields: op.compactFields ?? [],
			},
			annotations: defaultAnnotations(op.method, opId),
			examples: [],
		});
	}

	const now = new Date().toISOString();
	const specId = slugifySpecId(options.specId ?? brief.specId ?? brief.title);
	const spec: GraftSpec = {
		schemaVersion: "1.0.0",
		specId,
		name: options.name ?? brief.name ?? brief.title,
		title: redactString(brief.title),
		description: redactString(
			brief.description ?? `${brief.title} declarative API brief`,
		),
		version: brief.version ?? "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "brief",
			locator: options.locator ?? "brief.yaml",
			contentHash: computeContentHash(rawContent),
		},
		baseUrl: (options.baseUrl ?? brief.baseUrl).replace(/\/+$/, ""),
		auth: brief.auth ?? { kind: "none", authRef: null },
		operations,
		toolGroups: buildToolGroups(operations),
	};

	return finalizeIngestedSpec(spec, options);
}
