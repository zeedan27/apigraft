import { randomUUID } from "node:crypto";
import {
	copyFileSync,
	existsSync,
	mkdirSync,
	readFileSync,
	renameSync,
	writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import {
	ApigraftError,
	type CompileManifest,
	type CompileTarget,
} from "../contracts/envelopes.js";
import type { GraftSpec } from "../contracts/graft-spec.js";
import { compileMcpPy } from "./mcp-py.js";
import { compileMcpTs } from "./mcp-ts.js";
import { compileSdkPy } from "./sdk-py.js";
import { type CompileOptions, compileSdkTs } from "./sdk-ts.js";

export type SupportedClient =
	| "claude-code"
	| "claude-desktop"
	| "cursor"
	| "vscode";

export interface InstallClientOptions {
	client: SupportedClient;
	serverName: string;
	command: string;
	args?: string[];
	env?: Record<string, string>;
	configPath?: string;
	homeDir?: string;
	platform?: NodeJS.Platform;
}

export interface InstallClientResult {
	client: SupportedClient;
	configPath: string;
	backupPath: string | null;
	changed: boolean;
}

const SERVER_NAME_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/;
const FORBIDDEN_NAMES = new Set(["__proto__", "constructor", "prototype"]);

/** Compiles a GraftSpec to the requested SDK or MCP target. */
export function compileSpec(
	spec: GraftSpec,
	target: CompileTarget,
	options: CompileOptions,
): CompileManifest {
	switch (target) {
		case "sdk-ts":
			return compileSdkTs(spec, options);
		case "sdk-py":
			return compileSdkPy(spec, options);
		case "mcp-ts":
			return compileMcpTs(spec, options);
		case "mcp-py":
			return compileMcpPy(spec, options);
	}
}

function resolveDefaultClientConfigPath(
	client: SupportedClient,
	home: string,
	platform: NodeJS.Platform,
): string {
	switch (client) {
		case "claude-code":
			return join(home, ".claude.json");
		case "cursor":
			return join(home, ".cursor", "mcp.json");
		case "vscode":
			return join(home, ".vscode", "mcp.json");
		case "claude-desktop":
			if (platform === "win32") {
				return join(
					process.env.APPDATA ?? join(home, "AppData", "Roaming"),
					"Claude",
					"claude_desktop_config.json",
				);
			}
			if (platform === "darwin") {
				return join(
					home,
					"Library",
					"Application Support",
					"Claude",
					"claude_desktop_config.json",
				);
			}
			return join(home, ".config", "Claude", "claude_desktop_config.json");
	}
}

function stableEntryEquals(
	existing: unknown,
	next: { command: string; args: string[]; env?: Record<string, string> },
): boolean {
	if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
		return false;
	}
	const rec = existing as Record<string, unknown>;
	if (rec.command !== next.command) return false;
	const existingArgs = Array.isArray(rec.args) ? rec.args : [];
	if (JSON.stringify(existingArgs) !== JSON.stringify(next.args)) return false;
	const existingEnv =
		rec.env && typeof rec.env === "object" && !Array.isArray(rec.env)
			? (rec.env as Record<string, unknown>)
			: {};
	const nextEnv = next.env ?? {};
	const existingKeys = Object.keys(existingEnv).sort();
	const nextKeys = Object.keys(nextEnv).sort();
	if (existingKeys.length !== nextKeys.length) return false;
	return existingKeys.every(
		(k, i) => k === nextKeys[i] && existingEnv[k] === nextEnv[k],
	);
}

/**
 * Idempotently installs or updates an MCP server entry in a client configuration file,
 * creating a .bak backup before mutating existing files and writing atomically.
 */
export function installMcpClientConfig(
	options: InstallClientOptions,
): InstallClientResult {
	if (
		!SERVER_NAME_REGEX.test(options.serverName) ||
		FORBIDDEN_NAMES.has(options.serverName)
	) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid serverName '${options.serverName}'.`,
			false,
			"Use 1-64 alphanumeric, dash, or underscore characters.",
		);
	}
	if (!options.command.trim()) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"MCP server command must be non-empty.",
			false,
			"Provide a valid executable command.",
		);
	}

	const configPath =
		options.configPath ??
		resolveDefaultClientConfigPath(
			options.client,
			options.homeDir ?? homedir(),
			options.platform ?? process.platform,
		);

	const rootKey = options.client === "vscode" ? "servers" : "mcpServers";
	let doc: Record<string, unknown> = {};
	const fileExists = existsSync(configPath);

	if (fileExists) {
		const raw = readFileSync(configPath, "utf8");
		let parsed: unknown;
		try {
			parsed = JSON.parse(raw);
		} catch (error) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Failed to parse existing client config JSON at '${configPath}'.`,
				false,
				"Fix JSON syntax errors in the client config file before installing.",
				{ cause: error },
			);
		}
		if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Client config at '${configPath}' must be a JSON object.`,
				false,
				"Ensure the config file root is a JSON object.",
			);
		}
		doc = parsed as Record<string, unknown>;
	}

	const existingBucket = doc[rootKey];
	const bucket: Record<string, unknown> =
		existingBucket &&
		typeof existingBucket === "object" &&
		!Array.isArray(existingBucket)
			? { ...(existingBucket as Record<string, unknown>) }
			: {};

	const entry: {
		command: string;
		args: string[];
		env?: Record<string, string>;
	} = {
		command: options.command,
		args: options.args ?? [],
		...(options.env && Object.keys(options.env).length > 0
			? { env: options.env }
			: {}),
	};

	if (stableEntryEquals(bucket[options.serverName], entry)) {
		return {
			client: options.client,
			configPath,
			backupPath: null,
			changed: false,
		};
	}

	let backupPath: string | null = null;
	if (fileExists) {
		backupPath = `${configPath}.bak`;
		copyFileSync(configPath, backupPath);
	} else {
		mkdirSync(dirname(configPath), { recursive: true });
	}

	bucket[options.serverName] = entry;
	const nextDoc = {
		...doc,
		[rootKey]: bucket,
	};

	const tmpPath = `${configPath}.${randomUUID()}.tmp`;
	writeFileSync(tmpPath, `${JSON.stringify(nextDoc, null, 2)}\n`, "utf8");
	renameSync(tmpPath, configPath);

	return {
		client: options.client,
		configPath,
		backupPath,
		changed: true,
	};
}
