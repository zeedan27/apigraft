import {
	type GradeReport,
	GradeReportSchema,
	type GradeRuleId,
} from "../contracts/envelopes.js";
import { containsSecret } from "../security/redaction.js";

export interface McpToolAnnotations {
	readOnlyHint?: boolean;
	destructiveHint?: boolean;
	idempotentHint?: boolean;
	openWorldHint?: boolean;
}

export interface McpToolDefinition {
	name: string;
	description?: string;
	inputSchema?: Record<string, unknown>;
	annotations?: McpToolAnnotations;
}

export interface GradeOptions {
	target: string;
	minScore?: number;
}

type GradeFinding = GradeReport["findings"][number];

const TOOL_NAME_REGEX = /^[a-z][a-z0-9_]{1,63}$/;
const VAGUE_DESCRIPTIONS = new Set([
	"todo",
	"tbd",
	"none",
	"n/a",
	"api tool",
	"tool",
	"helper",
	"execute",
	"run",
]);
const PROSE_ENUM_REGEX =
	/\b(?:one of|must be one of|valid values|allowed values|options:|e\.g\.)\b|[a-z0-9_]+\s*\|\s*[a-z0-9_]+/i;
const DESTRUCTIVE_NAME_REGEX =
	/(?:^|_)(?:delete|remove|drop|destroy|purge)(?:_|$)/i;
const READONLY_NAME_REGEX =
	/(?:^|_)(?:get|list|search|fetch|read|find|show)(?:_|$)/i;
const CRUD_VERB_PREFIX_REGEX =
	/^(?:get|list|create|add|update|edit|patch|delete|remove|drop|find|search|fetch)_([a-z0-9_]+)$/;

function letterGradeForScore(score: number): GradeReport["letterGrade"] {
	if (score >= 95) return "A+";
	if (score >= 90) return "A";
	if (score >= 80) return "B";
	if (score >= 70) return "C";
	if (score >= 60) return "D";
	return "F";
}

function isRecord(val: unknown): val is Record<string, unknown> {
	return Boolean(val) && typeof val === "object" && !Array.isArray(val);
}

function tokenizeForSimilarity(tool: McpToolDefinition): Set<string> {
	const text = `${tool.name} ${tool.description ?? ""} ${JSON.stringify(tool.inputSchema ?? {})}`;
	const tokens = text
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((t) => t.length >= 2);
	return new Set(tokens);
}

function jaccard(a: Set<string>, b: Set<string>): number {
	if (a.size === 0 && b.size === 0) return 1;
	let intersection = 0;
	for (const item of a) {
		if (b.has(item)) intersection++;
	}
	const union = a.size + b.size - intersection;
	return union === 0 ? 0 : intersection / union;
}

function extractResourceStem(toolName: string): string | null {
	const match = toolName.match(CRUD_VERB_PREFIX_REGEX);
	if (!match?.[1]) return null;
	const stem = match[1];
	return stem.length > 3 && stem.endsWith("s") && !stem.endsWith("ss")
		? stem.slice(0, -1)
		: stem;
}

/** Deterministically grades an array of MCP tool definitions across rules G01-G16. */
export function gradeTools(
	tools: McpToolDefinition[],
	options: GradeOptions,
): GradeReport {
	const findings: GradeFinding[] = [];
	const capTotals = new Map<GradeRuleId, number>();

	const addFinding = (
		ruleId: GradeRuleId,
		severity: GradeFinding["severity"],
		rawDeduction: number,
		cap: number,
		message: string,
		remediation: string,
		toolName?: string,
	): void => {
		const used = capTotals.get(ruleId) ?? 0;
		const remaining = Math.max(0, cap - used);
		const applied = Math.min(rawDeduction, remaining);
		capTotals.set(ruleId, used + applied);
		findings.push({
			ruleId,
			severity,
			deduction: applied,
			...(toolName ? { toolName } : {}),
			message,
			remediation,
		});
	};

	// G01: Tool count bloat (>20: -5, >40: -12)
	if (tools.length > 40) {
		addFinding(
			"G01",
			"warning",
			12,
			12,
			`Tool count (${tools.length}) exceeds 40 tools.`,
			"Group related CRUD operations into manage_<resource> tools.",
		);
	} else if (tools.length > 20) {
		addFinding(
			"G01",
			"warning",
			5,
			12,
			`Tool count (${tools.length}) exceeds 20 tools.`,
			"Consolidate related operations to reduce context bloat.",
		);
	}

	// G02: Estimated token budget (>4,000: -5, >8,000: -12)
	const serializedChars = JSON.stringify(tools).length;
	const estimatedTokens = Math.ceil(serializedChars / 4);
	if (estimatedTokens > 8_000) {
		addFinding(
			"G02",
			"warning",
			12,
			12,
			`Estimated tool schema token budget (${estimatedTokens}) exceeds 8,000 tokens.`,
			"Trim verbose descriptions and group CRUD operations.",
		);
	} else if (estimatedTokens > 4_000) {
		addFinding(
			"G02",
			"warning",
			5,
			12,
			`Estimated tool schema token budget (${estimatedTokens}) exceeds 4,000 tokens.`,
			"Keep tool descriptions concise and consolidate parameters.",
		);
	}

	const resourceBuckets = new Map<string, string[]>();

	for (const tool of tools) {
		const desc = (tool.description ?? "").trim();

		// G03: Missing description (-8 per tool, cap 24)
		if (!desc) {
			addFinding(
				"G03",
				"critical",
				8,
				24,
				`Tool '${tool.name}' is missing a description.`,
				"Add a clear 15-300 char description explaining purpose and side effects.",
				tool.name,
			);
		} else {
			// G04: Vague or too-short description (-3 per tool, cap 15)
			if (desc.length < 15 || VAGUE_DESCRIPTIONS.has(desc.toLowerCase())) {
				addFinding(
					"G04",
					"warning",
					3,
					15,
					`Tool '${tool.name}' description is too short or vague (${desc.length} chars).`,
					"Provide a specific description (>= 15 chars) stating what the tool does.",
					tool.name,
				);
			}
			// G05: Overlong description (>400 chars, -2 per tool, cap 10)
			if (desc.length > 400) {
				addFinding(
					"G05",
					"info",
					2,
					10,
					`Tool '${tool.name}' description exceeds 400 chars (${desc.length}).`,
					"Shorten the tool description to <= 400 chars.",
					tool.name,
				);
			}
			// G16: Secret/credential leakage in tool description
			if (containsSecret(desc)) {
				addFinding(
					"G16",
					"critical",
					15,
					30,
					`Potential secret or raw credential detected in description of '${tool.name}'.`,
					"Remove all credentials from tool metadata and use AuthRef pointers.",
					tool.name,
				);
			}
		}

		// G09: Invalid tool naming (-4 per violation, cap 12)
		if (!TOOL_NAME_REGEX.test(tool.name)) {
			addFinding(
				"G09",
				"warning",
				4,
				12,
				`Tool name '${tool.name}' violates snake_case naming (^[a-z][a-z0-9_]{1,63}$).`,
				"Rename tool to lowercase snake_case.",
				tool.name,
			);
		}

		// Collect resource stems for G10
		const stem = extractResourceStem(tool.name);
		if (stem) {
			const list = resourceBuckets.get(stem) ?? [];
			list.push(tool.name);
			resourceBuckets.set(stem, list);
		}

		// G11: Destructive tool missing destructiveHint: true
		if (
			DESTRUCTIVE_NAME_REGEX.test(tool.name) &&
			tool.annotations?.destructiveHint !== true
		) {
			addFinding(
				"G11",
				"warning",
				4,
				12,
				`Destructive tool '${tool.name}' is missing annotations.destructiveHint: true.`,
				"Set annotations.destructiveHint to true on destructive operations.",
				tool.name,
			);
		}

		// G12: Read-only tool missing readOnlyHint: true
		if (
			READONLY_NAME_REGEX.test(tool.name) &&
			tool.annotations?.readOnlyHint !== true
		) {
			addFinding(
				"G12",
				"warning",
				3,
				12,
				`Read-only tool '${tool.name}' is missing annotations.readOnlyHint: true.`,
				"Set annotations.readOnlyHint to true on read-only operations.",
				tool.name,
			);
		}

		// G15: Missing or invalid inputSchema (type !== "object")
		const schema = tool.inputSchema;
		if (!isRecord(schema) || schema.type !== "object") {
			addFinding(
				"G15",
				"critical",
				10,
				30,
				`Tool '${tool.name}' has missing or invalid inputSchema (expected type: "object").`,
				'Provide a valid JSON Schema object with type: "object".',
				tool.name,
			);
			continue;
		}

		const auditProperties = (
			props: Record<string, unknown>,
			prefix: string,
		): void => {
			for (const [paramName, rawProp] of Object.entries(props)) {
				if (!isRecord(rawProp)) {
					continue;
				}
				const qualified = prefix ? `${prefix}.${paramName}` : paramName;
				const paramDesc =
					typeof rawProp.description === "string"
						? rawProp.description.trim()
						: "";

				// G06: Parameter missing description (-2 per param, cap 16)
				if (!paramDesc) {
					addFinding(
						"G06",
						"warning",
						2,
						16,
						`Parameter '${tool.name}.${qualified}' is missing a description.`,
						"Add a concise description to every parameter schema.",
						tool.name,
					);
				} else {
					// G14: Allowed values listed in prose instead of enum (-2 per param, cap 10)
					if (
						!Array.isArray(rawProp.enum) &&
						PROSE_ENUM_REGEX.test(paramDesc)
					) {
						addFinding(
							"G14",
							"info",
							2,
							10,
							`Parameter '${tool.name}.${qualified}' lists allowed values in prose instead of JSON Schema enum.`,
							"Use an explicit schema 'enum' array for finite allowed values.",
							tool.name,
						);
					}
					// G16: Secret in parameter description
					if (containsSecret(paramDesc)) {
						addFinding(
							"G16",
							"critical",
							15,
							30,
							`Potential secret detected in description of '${tool.name}.${qualified}'.`,
							"Strip raw secrets from parameter descriptions.",
							tool.name,
						);
					}
				}

				// G16: Secret in parameter default
				if (
					typeof rawProp.default === "string" &&
					containsSecret(rawProp.default)
				) {
					addFinding(
						"G16",
						"critical",
						15,
						30,
						`Potential secret detected in default value of '${tool.name}.${qualified}'.`,
						"Remove secret defaults from tool schemas.",
						tool.name,
					);
				}

				// G07: Parameter missing explicit type (-4 per param, cap 16)
				if (typeof rawProp.type !== "string" || !rawProp.type.trim()) {
					addFinding(
						"G07",
						"warning",
						4,
						16,
						`Parameter '${tool.name}.${qualified}' is missing an explicit JSON Schema 'type'.`,
						"Specify an explicit JSON Schema 'type' for every parameter.",
						tool.name,
					);
				} else if (rawProp.type === "object") {
					if (
						!isRecord(rawProp.properties) ||
						Object.keys(rawProp.properties).length === 0
					) {
						// G08: Opaque object parameter without properties (-3 per param, cap 12)
						addFinding(
							"G08",
							"warning",
							3,
							12,
							`Parameter '${tool.name}.${qualified}' is an opaque object without 'properties'.`,
							"Declare explicit 'properties' on object parameters.",
							tool.name,
						);
					} else {
						auditProperties(rawProp.properties, qualified);
					}
				}
			}
		};

		const props = isRecord(schema.properties) ? schema.properties : {};
		auditProperties(props, "");
	}

	// G10: Un-grouped CRUD sprawl (>= 3 tools on same resource, -5 per resource, cap 15)
	for (const [resource, names] of resourceBuckets.entries()) {
		if (names.length >= 3) {
			addFinding(
				"G10",
				"warning",
				5,
				15,
				`Un-grouped CRUD sprawl for resource '${resource}' (${names.length} tools: ${names.join(", ")}).`,
				`Consolidate into a single 'manage_${resource}' tool with an 'action' enum.`,
			);
		}
	}

	// G13: Near-duplicate tools (>= 0.85 Jaccard, -4 per pair, cap 12)
	const tokenSets = tools.map((t) => tokenizeForSimilarity(t));
	for (let i = 0; i < tools.length; i++) {
		for (let j = i + 1; j < tools.length; j++) {
			const a = tokenSets[i];
			const b = tokenSets[j];
			const toolA = tools[i];
			const toolB = tools[j];
			if (!a || !b || !toolA || !toolB) continue;
			if (jaccard(a, b) >= 0.85) {
				addFinding(
					"G13",
					"warning",
					4,
					12,
					`Tools '${toolA.name}' and '${toolB.name}' are near-duplicates.`,
					"Merge overlapping tools or differentiate their schemas and descriptions.",
					toolA.name,
				);
			}
		}
	}

	let totalDeduction = 0;
	for (const val of capTotals.values()) {
		totalDeduction += val;
	}
	const score = Math.max(0, Math.min(100, 100 - totalDeduction));
	const letterGrade = letterGradeForScore(score);
	const passedMinScore =
		options.minScore !== undefined ? score >= options.minScore : true;

	return GradeReportSchema.parse({
		schemaVersion: 1,
		target: options.target,
		score,
		letterGrade,
		toolCount: tools.length,
		estimatedTokens,
		passedMinScore,
		findings,
	});
}
