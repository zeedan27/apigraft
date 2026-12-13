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
	type SupportedClient,
	SupportedClientSchema,
} from "../contracts/envelopes.js";
import type { GraftSpec } from "../contracts/graft-spec.js";
import { compileMcpPy } from "./mcp-py.js";
import { compileMcpTs } from "./mcp-ts.js";
import { compileSdkPy } from "./sdk-py.js";
import { type CompileOptions, compileSdkTs } from "./sdk-ts.js";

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
const ENV_KEY_REGEX = /^[A-Za-z_][A-Za-z0-9_]*$/;
const FORBIDDEN_NAMES = new Set(["__proto__", "constructor", "prototype"]);

function hasControlChar(value: string): boolean {
	for (let i = 0; i < value.length; i++) {
		const code = value.charCodeAt(i);
		if (code < 0x20 || code === 0x7f) {
			return true;
		}
	}
	return false;
}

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
		case "gemini-cli":
			return join(home, ".gemini", "settings.json");
		case "codex":
			return join(home, ".codex", "config.toml");
		case "windsurf":
			return join(home, ".codeium", "windsurf", "mcp_config.json");
		case "cline":
			if (platform === "win32") {
				return join(
					process.env.APPDATA ?? join(home, "AppData", "Roaming"),
					"Code",
					"User",
					"globalStorage",
					"saoudrizwan.claude-dev",
					"settings",
					"cline_mcp_settings.json",
				);
			}
			if (platform === "darwin") {
				return join(
					home,
					"Library",
					"Application Support",
					"Code",
					"User",
					"globalStorage",
					"saoudrizwan.claude-dev",
					"settings",
					"cline_mcp_settings.json",
				);
			}
			return join(
				home,
				".config",
				"Code",
				"User",
				"globalStorage",
				"saoudrizwan.claude-dev",
				"settings",
				"cline_mcp_settings.json",
			);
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

function stripTomlComment(line: string): string {
	let inSingle = false;
	let inDouble = false;
	let escaped = false;
	for (let i = 0; i < line.length; i++) {
		const ch = line[i];
		if (escaped) {
			escaped = false;
			continue;
		}
		if (inDouble && ch === "\\") {
			escaped = true;
			continue;
		}
		if (ch === '"' && !inSingle) {
			inDouble = !inDouble;
			continue;
		}
		if (ch === "'" && !inDouble) {
			inSingle = !inSingle;
			continue;
		}
		if (ch === "#" && !inSingle && !inDouble) {
			return line.slice(0, i);
		}
	}
	return line;
}

function parseTomlStringValue(raw: string): string | undefined {
	const trimmed = raw.trim();
	if (trimmed.startsWith('"') && trimmed.endsWith('"')) {
		try {
			const parsed: unknown = JSON.parse(trimmed);
			return typeof parsed === "string" ? parsed : undefined;
		} catch {
			return undefined;
		}
	}
	if (trimmed.startsWith("'") && trimmed.endsWith("'")) {
		return trimmed.slice(1, -1);
	}
	return undefined;
}

function parseTomlStringArray(raw: string): string[] | undefined {
	const trimmed = raw.trim();
	if (!trimmed.startsWith("[") || !trimmed.endsWith("]")) {
		return undefined;
	}
	const out: string[] = [];
	let i = 1;
	const end = trimmed.length - 1;
	while (i < end) {
		while (i < end && /[\s,]/.test(trimmed[i] ?? "")) {
			i++;
		}
		if (i >= end) break;
		const quote = trimmed[i];
		if (quote !== '"' && quote !== "'") {
			return undefined;
		}
		let j = i + 1;
		let escaped = false;
		while (j < end) {
			const ch = trimmed[j];
			if (quote === '"' && escaped) {
				escaped = false;
				j++;
				continue;
			}
			if (quote === '"' && ch === "\\") {
				escaped = true;
				j++;
				continue;
			}
			if (ch === quote) {
				break;
			}
			j++;
		}
		if (j >= end || trimmed[j] !== quote) {
			return undefined;
		}
		const val = parseTomlStringValue(trimmed.slice(i, j + 1));
		if (val === undefined) {
			return undefined;
		}
		out.push(val);
		i = j + 1;
	}
	return out;
}

function parseTomlInlineTable(raw: string): Record<string, string> | undefined {
	const trimmed = raw.trim();
	if (!trimmed.startsWith("{") || !trimmed.endsWith("}")) {
		return undefined;
	}
	const inner = trimmed.slice(1, -1).trim();
	if (!inner) return {};
	const out: Record<string, string> = {};
	for (const part of inner.split(",")) {
		const eqIdx = part.indexOf("=");
		if (eqIdx === -1) return undefined;
		const k = part
			.slice(0, eqIdx)
			.trim()
			.replace(/^["']|["']$/g, "");
		const v = parseTomlStringValue(part.slice(eqIdx + 1));
		if (!k || v === undefined) return undefined;
		out[k] = v;
	}
	return out;
}

function renderCodexTomlSection(
	serverName: string,
	entry: { command: string; args: string[]; env?: Record<string, string> },
): string {
	const lines: string[] = [
		`[mcp_servers.${serverName}]`,
		`command = ${JSON.stringify(entry.command)}`,
		`args = [${entry.args.map((a) => JSON.stringify(a)).join(", ")}]`,
	];
	if (entry.env && Object.keys(entry.env).length > 0) {
		lines.push("", `[mcp_servers.${serverName}.env]`);
		for (const key of Object.keys(entry.env).sort()) {
			lines.push(`${key} = ${JSON.stringify(entry.env[key])}`);
		}
	}
	return lines.join("\n");
}

function installCodexTomlConfig(
	configPath: string,
	serverName: string,
	entry: { command: string; args: string[]; env?: Record<string, string> },
): InstallClientResult {
	const fileExists = existsSync(configPath);
	const serverHeader = `[mcp_servers.${serverName}]`;
	const envHeader = `[mcp_servers.${serverName}.env]`;

	const preservedLines: string[] = [];
	if (fileExists) {
		const raw = readFileSync(configPath, "utf8");
		const lines = raw.replace(/\r\n/g, "\n").split("\n");
		let currentSection = "";
		let foundCommand: string | undefined;
		let foundArgs: string[] = [];
		const foundEnv: Record<string, string> = {};
		let hasServerSection = false;

		for (const line of lines) {
			const clean = stripTomlComment(line).trim();
			if (
				clean.startsWith("[") &&
				!clean.endsWith("]") &&
				!clean.endsWith(",")
			) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Malformed TOML table header in '${configPath}': ${clean}`,
					false,
					"Fix TOML syntax errors in the Codex config file before installing.",
				);
			}
			if (
				clean.startsWith("[[") &&
				!/^\[\[[^[\]]+\]\]$/.test(clean) &&
				!clean.endsWith(",")
			) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Malformed TOML table header in '${configPath}': ${clean}`,
					false,
					"Fix TOML syntax errors in the Codex config file before installing.",
				);
			}
			if (/^\[\[[^[\]]+\]\]$/.test(clean) || /^\[[^[\]]+\]$/.test(clean)) {
				currentSection = clean;
				if (currentSection === serverHeader) {
					hasServerSection = true;
					continue;
				}
				if (currentSection === envHeader) {
					continue;
				}
				preservedLines.push(line);
				continue;
			}

			if (currentSection === serverHeader) {
				const eqIdx = clean.indexOf("=");
				if (eqIdx !== -1) {
					const key = clean.slice(0, eqIdx).trim();
					const val = clean.slice(eqIdx + 1).trim();
					if (key === "command") {
						foundCommand = parseTomlStringValue(val);
					} else if (key === "args") {
						foundArgs = parseTomlStringArray(val) ?? [];
					} else if (key === "env") {
						const inlineEnv = parseTomlInlineTable(val);
						if (inlineEnv) {
							Object.assign(foundEnv, inlineEnv);
						}
					}
				}
				continue;
			}

			if (currentSection === envHeader) {
				const eqIdx = clean.indexOf("=");
				if (eqIdx !== -1) {
					const key = clean
						.slice(0, eqIdx)
						.trim()
						.replace(/^["']|["']$/g, "");
					const val = parseTomlStringValue(clean.slice(eqIdx + 1));
					if (key && val !== undefined) {
						foundEnv[key] = val;
					}
				}
				continue;
			}

			preservedLines.push(line);
		}

		if (
			hasServerSection &&
			foundCommand !== undefined &&
			stableEntryEquals(
				{
					command: foundCommand,
					args: foundArgs,
					...(Object.keys(foundEnv).length > 0 ? { env: foundEnv } : {}),
				},
				entry,
			)
		) {
			return {
				client: "codex",
				configPath,
				backupPath: null,
				changed: false,
			};
		}
	}

	while (
		preservedLines.length > 0 &&
		preservedLines[preservedLines.length - 1]?.trim() === ""
	) {
		preservedLines.pop();
	}

	const renderedSection = renderCodexTomlSection(serverName, entry);
	const nextContent =
		preservedLines.length > 0
			? `${preservedLines.join("\n")}\n\n${renderedSection}\n`
			: `${renderedSection}\n`;

	let backupPath: string | null = null;
	if (fileExists) {
		backupPath = `${configPath}.bak`;
		copyFileSync(configPath, backupPath);
	} else {
		mkdirSync(dirname(configPath), { recursive: true });
	}

	const tmpPath = `${configPath}.${randomUUID()}.tmp`;
	writeFileSync(tmpPath, nextContent, "utf8");
	renameSync(tmpPath, configPath);

	return {
		client: "codex",
		configPath,
		backupPath,
		changed: true,
	};
}

/**
 * Idempotently installs or updates an MCP server entry in a client configuration file,
 * creating a .bak backup before mutating existing files and writing atomically.
 */
export function installMcpClientConfig(
	options: InstallClientOptions,
): InstallClientResult {
	const parsedClient = SupportedClientSchema.safeParse(options.client);
	if (!parsedClient.success) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Unsupported MCP client '${String(options.client)}'.`,
			false,
			`Use one of: ${SupportedClientSchema.options.join(", ")}.`,
		);
	}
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
	if (hasControlChar(options.command)) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"MCP server command contains invalid control characters.",
			false,
			"Remove control characters or newlines from command.",
		);
	}
	for (const arg of options.args ?? []) {
		if (hasControlChar(arg)) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				"MCP server argument contains invalid control characters.",
				false,
				"Remove control characters or newlines from args.",
			);
		}
	}
	if (options.env) {
		for (const [k, v] of Object.entries(options.env)) {
			if (!ENV_KEY_REGEX.test(k) || FORBIDDEN_NAMES.has(k)) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Invalid env key '${k}'.`,
					false,
					"Use valid environment variable names matching ^[A-Za-z_][A-Za-z0-9_]*$.",
				);
			}
			if (hasControlChar(v)) {
				throw new ApigraftError(
					"VALIDATION_ERROR",
					`Env value for '${k}' contains invalid control characters.`,
					false,
					"Remove control characters or newlines from env values.",
				);
			}
		}
	}

	const configPath =
		options.configPath ??
		resolveDefaultClientConfigPath(
			parsedClient.data,
			options.homeDir ?? homedir(),
			options.platform ?? process.platform,
		);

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

	if (parsedClient.data === "codex") {
		return installCodexTomlConfig(configPath, options.serverName, entry);
	}

	const rootKey = parsedClient.data === "vscode" ? "servers" : "mcpServers";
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
