import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { extname, join, relative } from "node:path";
import { ApigraftError } from "../contracts/envelopes.js";
import type {
	GraftSpec,
	OperationSpec,
	ParamSpec,
} from "../contracts/graft-spec.js";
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

const SKIP_DIRS = new Set([
	"node_modules",
	".git",
	"dist",
	"build",
	"__pycache__",
	".venv",
	".tmp",
	".next",
]);
const SOURCE_EXTS = new Set([".ts", ".mts", ".js", ".mjs", ".py"]);

interface DiscoveredRoute {
	method: OperationSpec["method"];
	pathTemplate: string;
	fileRelPath: string;
}

function walkSourceFiles(rootDir: string): string[] {
	const files: string[] = [];
	const stack = [rootDir];
	while (stack.length > 0) {
		const dir = stack.pop();
		if (!dir) {
			continue;
		}
		const entries = readdirSync(dir, { withFileTypes: true }).sort((a, b) =>
			a.name.localeCompare(b.name),
		);
		for (const entry of entries) {
			if (entry.isDirectory()) {
				if (!SKIP_DIRS.has(entry.name)) {
					stack.push(join(dir, entry.name));
				}
			} else if (
				entry.isFile() &&
				SOURCE_EXTS.has(extname(entry.name).toLowerCase())
			) {
				files.push(join(dir, entry.name));
			}
		}
	}
	return files.sort();
}

function normalizePathTemplate(rawPath: string): string {
	let normalized = rawPath.trim();
	if (!normalized.startsWith("/")) {
		normalized = `/${normalized}`;
	}
	// Express :id -> {id}
	normalized = normalized.replace(/:([a-zA-Z_][a-zA-Z0-9_]*)/g, "{$1}");
	// Flask <int:id> or <id> -> {id}
	normalized = normalized.replace(
		/<(?:[a-zA-Z_]+:)?([a-zA-Z_][a-zA-Z0-9_]*)>/g,
		"{$1}",
	);
	// Next.js [...slug] or [id] -> {slug} or {id}
	normalized = normalized.replace(
		/\[\.\.\.([a-zA-Z_][a-zA-Z0-9_]*)\]/g,
		"{$1}",
	);
	normalized = normalized.replace(/\[([a-zA-Z_][a-zA-Z0-9_]*)\]/g, "{$1}");
	return normalized;
}

function extractPathParams(pathTemplate: string): ParamSpec[] {
	const params: ParamSpec[] = [];
	const seen = new Set<string>();
	const regex = /\{([a-zA-Z_][a-zA-Z0-9_]*)\}/g;
	for (const match of pathTemplate.matchAll(regex)) {
		const name = match[1];
		if (!name || seen.has(name)) {
			continue;
		}
		seen.add(name);
		params.push({
			name,
			location: "path",
			required: true,
			description: `Path parameter ${name}`,
			schema: { type: "string" },
		});
	}
	return params;
}

function scanJsTsRoutes(content: string, relPath: string): DiscoveredRoute[] {
	const routes: DiscoveredRoute[] = [];
	// Express / Fastify / Hono: app.get("/path", ...) or router.post('/path', ...)
	const expressRegex =
		/\b(?:app|router|fastify|hono)\.(get|post|put|patch|delete)\(\s*["'`]([^"'`]+)["'`]/gi;
	for (const match of content.matchAll(expressRegex)) {
		const method = (match[1] ?? "GET").toUpperCase() as OperationSpec["method"];
		const rawPath = match[2];
		if (rawPath) {
			routes.push({
				method,
				pathTemplate: normalizePathTemplate(rawPath),
				fileRelPath: relPath,
			});
		}
	}

	// Next.js App Router: app/.../route.{ts,js,mts,mjs}
	const posixRel = relPath.replace(/\\/g, "/");
	const nextMatch = posixRel.match(
		/(?:^|\/)app\/(.+?)\/route\.(?:ts|js|mts|mjs)$/,
	);
	if (nextMatch?.[1]) {
		const routePath = normalizePathTemplate(`/${nextMatch[1]}`);
		const handlerRegex =
			/export\s+(?:async\s+)?(?:function|const)\s+(GET|POST|PUT|PATCH|DELETE)\b/g;
		for (const match of content.matchAll(handlerRegex)) {
			const method = match[1] as OperationSpec["method"];
			routes.push({
				method,
				pathTemplate: routePath,
				fileRelPath: relPath,
			});
		}
	}
	return routes;
}

function scanPythonRoutes(content: string, relPath: string): DiscoveredRoute[] {
	const routes: DiscoveredRoute[] = [];
	// FastAPI: @app.get("/path") / @router.delete("/items/{item_id}")
	const fastApiRegex =
		/@(?:app|router)\.(get|post|put|patch|delete)\(\s*["']([^"']+)["']/gi;
	for (const match of content.matchAll(fastApiRegex)) {
		const method = (match[1] ?? "GET").toUpperCase() as OperationSpec["method"];
		const rawPath = match[2];
		if (rawPath) {
			routes.push({
				method,
				pathTemplate: normalizePathTemplate(rawPath),
				fileRelPath: relPath,
			});
		}
	}

	// Flask: @app.route("/health", methods=["GET", "POST"])
	const flaskRegex =
		/@(?:app|bp|blueprint)\.route\(\s*["']([^"']+)["']([^)]*)\)/gi;
	for (const match of content.matchAll(flaskRegex)) {
		const rawPath = match[1];
		const args = match[2] ?? "";
		if (!rawPath) {
			continue;
		}
		const methodsMatch = args.match(/methods\s*=\s*\[([^\]]+)\]/i);
		const methodsList = methodsMatch?.[1]
			? Array.from(
					methodsMatch[1].matchAll(/["'](GET|POST|PUT|PATCH|DELETE)["']/gi),
				).map((m) => (m[1] ?? "GET").toUpperCase() as OperationSpec["method"])
			: (["GET"] as OperationSpec["method"][]);
		for (const method of methodsList) {
			routes.push({
				method,
				pathTemplate: normalizePathTemplate(rawPath),
				fileRelPath: relPath,
			});
		}
	}
	return routes;
}

/** Deterministically scans a TypeScript/JavaScript/Python codebase for HTTP routes. */
export function ingestCodebase(
	rootDir: string,
	options: IngestOptions = {},
): GraftSpec {
	if (!existsSync(rootDir) || !statSync(rootDir).isDirectory()) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Codebase path is not an existing directory: ${rootDir}`,
			false,
			"Provide an existing local directory path.",
		);
	}

	const files = walkSourceFiles(rootDir);
	const discovered: DiscoveredRoute[] = [];
	let hashAccumulator = "";

	for (const fullPath of files) {
		const relPath = relative(rootDir, fullPath).replace(/\\/g, "/");
		if (!filterByIncludeExclude(relPath, options.include, options.exclude)) {
			continue;
		}
		const content = readFileSync(fullPath, "utf8");
		hashAccumulator += `${relPath}\n${content}\n`;
		const ext = extname(fullPath).toLowerCase();
		if (ext === ".py") {
			discovered.push(...scanPythonRoutes(content, relPath));
		} else {
			discovered.push(...scanJsTsRoutes(content, relPath));
		}
	}

	const usedOpIds = new Set<string>();
	const seenRoutes = new Set<string>();
	const operations: OperationSpec[] = [];

	for (const route of discovered) {
		const routeKey = `${route.method} ${route.pathTemplate}`;
		if (seenRoutes.has(routeKey)) {
			continue;
		}
		seenRoutes.add(routeKey);

		const segments = route.pathTemplate
			.split("/")
			.filter(
				(s) => s && !s.startsWith("{") && !/^v\d+$/i.test(s) && s !== "api",
			);
		const resource = normalizeResource(segments[0] ?? "route");
		const action =
			route.method === "GET"
				? route.pathTemplate.includes("{")
					? "get"
					: "list"
				: route.method === "POST"
					? "create"
					: route.method === "DELETE"
						? "delete"
						: "update";
		const opId = dedupeOpId(
			`${route.method.toLowerCase()}_${route.pathTemplate}`,
			usedOpIds,
		);

		operations.push({
			opId,
			resource,
			action,
			summary: `${route.method} ${route.pathTemplate}`.slice(0, 80),
			description: buildDescription(
				undefined,
				`${route.method} ${route.pathTemplate} discovered in ${route.fileRelPath}`,
			),
			method: route.method,
			pathTemplate: route.pathTemplate,
			params: extractPathParams(route.pathTemplate),
			extraction: {
				rootPointer: "",
				compactFields: [],
			},
			annotations: defaultAnnotations(route.method, opId),
			examples: [],
		});
	}

	const specId = slugifySpecId(options.specId ?? "codebase-api");
	const title = options.name ?? "Codebase API";
	const now = new Date().toISOString();
	const spec: GraftSpec = {
		schemaVersion: "1.0.0",
		specId,
		name: title,
		title,
		description: `Routes scanned deterministically from ${options.locator ?? rootDir}`,
		version: "1.0.0",
		revision: 1,
		createdAt: now,
		updatedAt: now,
		source: {
			kind: "codebase",
			locator: options.locator ?? "codebase",
			contentHash: computeContentHash(hashAccumulator || rootDir),
		},
		baseUrl: (options.baseUrl ?? "https://api.example.com").replace(/\/+$/, ""),
		auth: { kind: "none", authRef: null },
		operations,
		toolGroups: buildToolGroups(operations),
	};

	return finalizeIngestedSpec(spec, options);
}
