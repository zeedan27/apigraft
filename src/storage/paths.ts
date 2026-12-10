import { existsSync, lstatSync, realpathSync } from "node:fs";
import { homedir } from "node:os";
import { isAbsolute, join, relative, resolve, win32 } from "node:path";
import { ApigraftError } from "../contracts/envelopes.js";

const WINDOWS_RESERVED_NAME = /^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i;

/** Resolves the apigraft state directory from APIGRAFT_HOME or ~/.apigraft. */
export function resolveStateRoot(env: NodeJS.ProcessEnv = process.env): string {
	const override = env.APIGRAFT_HOME?.trim();
	if (override) {
		return resolve(override);
	}
	return join(homedir(), ".apigraft");
}

function isWithinBase(resolvedBase: string, candidate: string): boolean {
	const rel = relative(resolvedBase, candidate);
	return rel === "" || (!rel.startsWith("..") && !isAbsolute(rel));
}

function assertNoEscapingSymlinks(
	resolvedBase: string,
	realBase: string,
	segments: string[],
): void {
	let current = resolvedBase;
	for (const segment of segments) {
		current = join(current, segment);
		let stat: ReturnType<typeof lstatSync>;
		try {
			stat = lstatSync(current);
		} catch (error) {
			const code =
				error && typeof error === "object" && "code" in error
					? String((error as { code?: unknown }).code)
					: "";
			if (code === "ENOENT") {
				return;
			}
			throw error;
		}
		if (stat.isSymbolicLink()) {
			let realTarget: string;
			try {
				realTarget = realpathSync(current);
			} catch (error) {
				throw new ApigraftError(
					"PATH_VIOLATION",
					`Dangling or unreadable symlink in path: ${current}`,
					false,
					"Remove broken symlinks inside the target directory.",
					{ cause: error },
				);
			}
			if (!isWithinBase(realBase, realTarget)) {
				throw new ApigraftError(
					"PATH_VIOLATION",
					`Symlink target escapes base directory: ${current}`,
					false,
					"Remove symlinks pointing outside the target directory.",
				);
			}
		}
	}
}

/**
 * Validates and resolves an untrusted relative path strictly inside baseDir.
 * Rejects absolute paths, traversal, sibling-prefix escapes, symlink escapes,
 * Windows reserved device names, trailing dots/spaces, and colons.
 */
export function assertSafePath(
	baseDir: string,
	untrustedRelPath: string,
): string {
	const trimmed = untrustedRelPath;
	if (!trimmed || trimmed.includes("\0")) {
		throw new ApigraftError(
			"PATH_VIOLATION",
			"Path must be non-empty and free of null bytes.",
			false,
			"Provide a clean relative path inside the target directory.",
		);
	}

	if (
		isAbsolute(trimmed) ||
		win32.isAbsolute(trimmed) ||
		trimmed.startsWith("/") ||
		trimmed.startsWith("\\") ||
		trimmed.includes(":")
	) {
		throw new ApigraftError(
			"PATH_VIOLATION",
			`Absolute paths, drive letters, and ADS colons are prohibited: ${trimmed}`,
			false,
			"Use a relative path without drive letters or colons.",
		);
	}

	const segments = trimmed.split(/[/\\]+/).filter((s) => s.length > 0);
	if (segments.length === 0) {
		throw new ApigraftError(
			"PATH_VIOLATION",
			"Path contains no valid segments.",
			false,
			"Provide a relative file path.",
		);
	}

	for (const segment of segments) {
		if (segment === "." || segment === "..") {
			throw new ApigraftError(
				"PATH_VIOLATION",
				`Path traversal segment '${segment}' is prohibited.`,
				false,
				"Remove '.' and '..' segments from the path.",
			);
		}
		if (segment.endsWith(".") || segment.endsWith(" ")) {
			throw new ApigraftError(
				"PATH_VIOLATION",
				`Trailing dot or space in path segment '${segment}' is prohibited.`,
				false,
				"Use clean alphanumeric segment names.",
			);
		}
		if (WINDOWS_RESERVED_NAME.test(segment)) {
			throw new ApigraftError(
				"PATH_VIOLATION",
				`Reserved device filename '${segment}' is prohibited.`,
				false,
				"Rename the file or resource to avoid reserved OS device names.",
			);
		}
	}

	const resolvedBase = resolve(baseDir);
	const candidate = resolve(resolvedBase, ...segments);
	if (!isWithinBase(resolvedBase, candidate)) {
		throw new ApigraftError(
			"PATH_VIOLATION",
			`Resolved path escapes base directory: ${candidate}`,
			false,
			"Ensure target path stays within the base directory.",
		);
	}

	if (existsSync(resolvedBase)) {
		const realBase = realpathSync(resolvedBase);
		assertNoEscapingSymlinks(resolvedBase, realBase, segments);
	}

	return candidate;
}
