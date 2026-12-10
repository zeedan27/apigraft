import {
	type DocumentNode,
	type FieldDefinitionNode,
	type InputObjectTypeDefinitionNode,
	Kind,
	parse as parseGraphql,
	type TypeNode,
} from "graphql";
import { ApigraftError } from "../contracts/envelopes.js";
import type {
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
	filterByIncludeExclude,
	finalizeIngestedSpec,
	type IngestOptions,
	normalizeResource,
	slugifySpecId,
} from "./index.js";

function mapGraphqlScalar(name: string): JsonSchemaObject {
	switch (name) {
		case "Int":
			return { type: "integer" };
		case "Float":
			return { type: "number" };
		case "Boolean":
			return { type: "boolean" };
		case "ID":
		case "String":
			return { type: "string" };
		default:
			return { type: "string" };
	}
}

function unwrapType(
	typeNode: TypeNode,
	enums: Map<string, string[]>,
	inputs: Map<string, JsonSchemaObject>,
): { required: boolean; schema: JsonSchemaObject } {
	let required = false;
	let current: TypeNode = typeNode;
	if (current.kind === Kind.NON_NULL_TYPE) {
		required = true;
		current = current.type;
	}
	if (current.kind === Kind.LIST_TYPE) {
		const inner = unwrapType(current.type, enums, inputs);
		return {
			required,
			schema: { type: "array", items: inner.schema },
		};
	}
	const typeName = current.name.value;
	const enumValues = enums.get(typeName);
	if (enumValues) {
		return {
			required,
			schema: { type: "string", enum: enumValues },
		};
	}
	const inputSchema = inputs.get(typeName);
	if (inputSchema) {
		return { required, schema: inputSchema };
	}
	return { required, schema: mapGraphqlScalar(typeName) };
}

function deriveResourceFromField(fieldName: string): string {
	const stripped = fieldName.replace(
		/^(get|list|create|update|delete|remove|find|search|fetch)_?/i,
		"",
	);
	return normalizeResource(stripped || fieldName);
}

/** Deterministically ingests a GraphQL SDL schema into a GraftSpec. */
export function ingestGraphql(
	sdlContent: string,
	options: IngestOptions = {},
): GraftSpec {
	let doc: DocumentNode;
	try {
		doc = parseGraphql(sdlContent);
	} catch (error) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Failed to parse GraphQL SDL.",
			false,
			"Verify the GraphQL schema syntax is valid SDL.",
			{ cause: error },
		);
	}

	const enums = new Map<string, string[]>();
	const inputNodes = new Map<string, InputObjectTypeDefinitionNode>();
	const inputs = new Map<string, JsonSchemaObject>();
	const objectFields = new Map<string, string[]>();
	const queryFields: FieldDefinitionNode[] = [];
	const mutationFields: FieldDefinitionNode[] = [];

	for (const def of doc.definitions) {
		if (def.kind === Kind.ENUM_TYPE_DEFINITION && def.values) {
			enums.set(
				def.name.value,
				def.values.map((v) => v.name.value),
			);
		} else if (def.kind === Kind.INPUT_OBJECT_TYPE_DEFINITION) {
			inputNodes.set(def.name.value, def);
		} else if (def.kind === Kind.OBJECT_TYPE_DEFINITION && def.fields) {
			objectFields.set(
				def.name.value,
				def.fields.map((f) => f.name.value),
			);
		}
	}

	const resolveInput = (
		name: string,
		visiting: Set<string>,
	): JsonSchemaObject | undefined => {
		const cached = inputs.get(name);
		if (cached) {
			return cached;
		}
		if (visiting.has(name)) {
			return { type: "object" };
		}
		const node = inputNodes.get(name);
		if (!node?.fields) {
			return undefined;
		}
		const nextVisiting = new Set(visiting);
		nextVisiting.add(name);
		const properties: Record<string, unknown> = {};
		const requiredFields: string[] = [];
		for (const field of node.fields) {
			const mapped = unwrapInputFieldType(field.type, nextVisiting);
			properties[field.name.value] = mapped.schema;
			if (mapped.required) {
				requiredFields.push(field.name.value);
			}
		}
		const schema: JsonSchemaObject = {
			type: "object",
			properties,
			...(requiredFields.length > 0 ? { required: requiredFields } : {}),
		};
		inputs.set(name, schema);
		return schema;
	};

	const unwrapInputFieldType = (
		typeNode: TypeNode,
		visiting: Set<string>,
	): { required: boolean; schema: JsonSchemaObject } => {
		let required = false;
		let current: TypeNode = typeNode;
		if (current.kind === Kind.NON_NULL_TYPE) {
			required = true;
			current = current.type;
		}
		if (current.kind === Kind.LIST_TYPE) {
			const inner = unwrapInputFieldType(current.type, visiting);
			return { required, schema: { type: "array", items: inner.schema } };
		}
		const typeName = current.name.value;
		const enumValues = enums.get(typeName);
		if (enumValues) {
			return { required, schema: { type: "string", enum: enumValues } };
		}
		const resolvedInput = resolveInput(typeName, visiting);
		if (resolvedInput) {
			return { required, schema: resolvedInput };
		}
		return { required, schema: mapGraphqlScalar(typeName) };
	};

	for (const inputName of inputNodes.keys()) {
		resolveInput(inputName, new Set());
	}

	for (const def of doc.definitions) {
		if (
			(def.kind === Kind.OBJECT_TYPE_DEFINITION ||
				def.kind === Kind.OBJECT_TYPE_EXTENSION) &&
			def.fields
		) {
			if (def.name.value === "Query") {
				queryFields.push(...def.fields);
			} else if (def.name.value === "Mutation") {
				mutationFields.push(...def.fields);
			}
		}
	}

	const endpointPath = options.endpointPath?.startsWith("/")
		? options.endpointPath
		: `/${options.endpointPath ?? "graphql"}`;
	const usedOpIds = new Set<string>();
	const operations: OperationSpec[] = [];

	const addFieldOp = (
		field: FieldDefinitionNode,
		isMutation: boolean,
	): void => {
		const fieldName = field.name.value;
		const opId = dedupeOpId(fieldName, usedOpIds);
		if (!filterByIncludeExclude(opId, options.include, options.exclude)) {
			return;
		}

		const params: ParamSpec[] = [];
		const argProps: Record<string, unknown> = {};
		const requiredArgs: string[] = [];

		for (const arg of field.arguments ?? []) {
			const mapped = unwrapType(arg.type, enums, inputs);
			const argName = arg.name.value;
			const argDesc = redactString(
				arg.description?.value?.trim() || `GraphQL argument ${argName}`,
			);
			params.push({
				name: argName,
				location: "query",
				required: mapped.required,
				description: argDesc,
				schema: mapped.schema,
			});
			argProps[argName] = mapped.schema;
			if (mapped.required) {
				requiredArgs.push(argName);
			}
		}

		const isDestructive =
			isMutation && /^(delete|remove|drop|destroy|purge)/i.test(fieldName);

		let returnTypeName = "";
		let ret: TypeNode = field.type;
		while (ret.kind === Kind.NON_NULL_TYPE || ret.kind === Kind.LIST_TYPE) {
			ret = ret.type;
		}
		if (ret.kind === Kind.NAMED_TYPE) {
			returnTypeName = ret.name.value;
		}
		const compactFields = (objectFields.get(returnTypeName) ?? []).slice(0, 8);

		const rawDesc = field.description?.value?.trim();
		const summary = redactString(rawDesc || `GraphQL ${fieldName}`).slice(
			0,
			80,
		);
		const description = buildDescription(
			rawDesc,
			`Execute GraphQL ${isMutation ? "mutation" : "query"} ${fieldName}`,
		);

		operations.push({
			opId,
			resource: deriveResourceFromField(fieldName),
			action: isMutation ? "mutate" : "query",
			summary,
			description,
			method: "POST",
			pathTemplate: endpointPath,
			params,
			requestBodySchema: {
				type: "object",
				properties: {
					query: { type: "string" },
					variables: {
						type: "object",
						properties: argProps,
						...(requiredArgs.length > 0 ? { required: requiredArgs } : {}),
					},
				},
				required: ["query"],
			},
			extraction: {
				rootPointer: `/data/${fieldName}`,
				compactFields,
			},
			annotations: {
				readOnlyHint: !isMutation,
				destructiveHint: isDestructive,
				idempotentHint: !isMutation,
				openWorldHint: true,
			},
			examples: [],
		});
	};

	for (const field of queryFields) {
		addFieldOp(field, false);
	}
	for (const field of mutationFields) {
		addFieldOp(field, true);
	}

	const specId = slugifySpecId(options.specId ?? "graphql-api");
	const title = options.name ?? "GraphQL API";
	const now = new Date().toISOString();
	const spec: GraftSpec = {
		schemaVersion: "1.0.0",
		specId,
		name: title,
		title,
		description: `GraphQL API ingested from ${options.locator ?? "schema.graphql"}`,
		version: "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "graphql",
			locator: options.locator ?? "schema.graphql",
			contentHash: computeContentHash(sdlContent),
		},
		baseUrl: (options.baseUrl ?? "https://api.example.com").replace(/\/+$/, ""),
		auth: { kind: "none", authRef: null },
		operations,
		toolGroups: buildToolGroups(operations),
	};

	return finalizeIngestedSpec(spec, options);
}
