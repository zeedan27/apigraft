import { z } from "zod";

export const SPEC_ID_REGEX = /^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$/;
export const SHA256_PREFIXED_REGEX = /^sha256:[a-f0-9]{16,64}$/;

export const JsonSchemaObjectSchema = z.record(z.string(), z.unknown());

export const SourceKindSchema = z.enum([
	"web-learn",
	"har-capture",
	"html-extract",
	"openapi",
	"graphql",
	"codebase",
	"brief",
]);

export const HtmlSourceKindSchema = z.enum([
	"next-data",
	"nuxt-data",
	"json-ld",
	"html-table",
]);

export const HtmlSourceSpecSchema = z.object({
	kind: HtmlSourceKindSchema,
	selectorIndex: z.number().int().nonnegative().optional(),
});

export const AuthKindSchema = z.enum([
	"none",
	"bearer",
	"api-key",
	"cookie-vault",
	"custom-header",
]);

export const AuthPolicySchema = z.object({
	kind: AuthKindSchema,
	authRef: z.string().min(1).nullable(),
	headerName: z.string().min(1).optional(),
	cookieDomain: z.string().min(1).optional(),
});

export const ParamLocationSchema = z.enum([
	"path",
	"query",
	"header",
	"cookie",
]);

export const ParamSpecSchema = z.object({
	name: z.string().min(1),
	location: ParamLocationSchema,
	required: z.boolean(),
	description: z.string().min(1),
	schema: JsonSchemaObjectSchema,
});

export const OperationExampleSchema = z.object({
	args: z.record(z.string(), z.union([z.string(), z.number(), z.boolean()])),
	expectedStatus: z.number().int().min(100).max(599),
	expectedShapeHash: z.string().regex(SHA256_PREFIXED_REGEX),
});

export const OperationSpecSchema = z.object({
	opId: z.string().regex(/^[a-zA-Z][a-zA-Z0-9_]{1,63}$/),
	resource: z.string().min(1).max(64),
	action: z.string().min(1).max(64),
	summary: z.string().min(1).max(80),
	description: z.string().min(15).max(300),
	method: z.enum(["GET", "POST", "PUT", "PATCH", "DELETE"]),
	pathTemplate: z.string().startsWith("/"),
	params: z.array(ParamSpecSchema),
	requestBodySchema: JsonSchemaObjectSchema.optional(),
	responseSchema: JsonSchemaObjectSchema.optional(),
	extraction: z.object({
		rootPointer: z.string(),
		compactFields: z.array(z.string()),
		xssiPrefix: z.string().optional(),
		htmlSource: HtmlSourceSpecSchema.optional(),
	}),
	annotations: z.object({
		readOnlyHint: z.boolean(),
		destructiveHint: z.boolean(),
		idempotentHint: z.boolean(),
		openWorldHint: z.boolean(),
	}),
	warnings: z.array(z.string().min(1).max(240)).max(10).optional(),
	examples: z.array(OperationExampleSchema),
	healMeta: z
		.object({
			triggerUrlTemplate: z.string().min(1),
			lastVerifiedAt: z.string().min(1),
			lastHealAt: z.string().min(1).optional(),
			consecutiveFailures: z.number().int().nonnegative(),
		})
		.optional(),
});

export const ToolGroupSpecSchema = z.object({
	toolName: z.string().regex(/^[a-z][a-z0-9_]{1,63}$/),
	resource: z.string().min(1),
	grouped: z.boolean(),
	operationIds: z.array(z.string().min(1)).min(1),
});

export const GraftSpecSchema = z.object({
	schemaVersion: z.literal("1.0.0"),
	specId: z.string().regex(SPEC_ID_REGEX),
	name: z.string().min(1),
	title: z.string().min(1),
	description: z.string().min(1),
	version: z.string().min(1),
	revision: z.number().int().positive(),
	createdAt: z.iso.datetime(),
	updatedAt: z.iso.datetime(),
	source: z.object({
		kind: SourceKindSchema,
		locator: z.string().min(1),
		contentHash: z.string().regex(SHA256_PREFIXED_REGEX),
	}),
	baseUrl: z
		.string()
		.url()
		.refine((value) => {
			const protocol = new URL(value).protocol;
			return protocol === "http:" || protocol === "https:";
		}, "baseUrl must use http or https protocol"),
	auth: AuthPolicySchema,
	operations: z.array(OperationSpecSchema),
	toolGroups: z.array(ToolGroupSpecSchema),
});

export type JsonSchemaObject = z.infer<typeof JsonSchemaObjectSchema>;
export type SourceKind = z.infer<typeof SourceKindSchema>;
export type HtmlSourceKind = z.infer<typeof HtmlSourceKindSchema>;
export type HtmlSourceSpec = z.infer<typeof HtmlSourceSpecSchema>;
export type AuthPolicy = z.infer<typeof AuthPolicySchema>;
export type ParamSpec = z.infer<typeof ParamSpecSchema>;
export type OperationExample = z.infer<typeof OperationExampleSchema>;
export type OperationSpec = z.infer<typeof OperationSpecSchema>;
export type ToolGroupSpec = z.infer<typeof ToolGroupSpecSchema>;
export type GraftSpec = z.infer<typeof GraftSpecSchema>;
