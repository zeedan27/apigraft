import { ApigraftError } from "../contracts/envelopes.js";
import type { GraftSpec } from "../contracts/graft-spec.js";

const SENSITIVE_KEY_REGEX =
	/^(authorization|proxy-authorization|cookie|set-cookie|x-api-key|x-auth-token|api[-_]?key|access[-_]?token|refresh[-_]?token|secret|password)$/i;

const SECRET_VALUE_PATTERNS: RegExp[] = [
	/\bBearer\s+[A-Za-z0-9._~+/=-]{8,}/gi,
	/\bBasic\s+[A-Za-z0-9+/=]{6,}/gi,
	/\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
	/\bsk-[A-Za-z0-9_-]{16,}\b/g,
	/\bgh[pousr]_[A-Za-z0-9]{16,}\b/g,
	/\bxox[baprs]-[A-Za-z0-9-]{10,}\b/g,
	/\bAKIA[0-9A-Z]{16}\b/g,
	/\b(?:x-api-key|x-auth-token|api[-_]?key|access[-_]?token)\s*[:=]\s*[A-Za-z0-9._~+/-]{8,}/gi,
	/\b(?:authorization|cookie)\s*:\s*[^\r\n;]{6,}/gi,
];

/** Returns true when text matches a known secret or credential pattern. */
export function containsSecret(text: string): boolean {
	for (const pattern of SECRET_VALUE_PATTERNS) {
		pattern.lastIndex = 0;
		if (pattern.test(text)) {
			return true;
		}
	}
	return false;
}

/** Redacts credential patterns inside a string, preserving non-secret context. */
export function redactString(input: string): string {
	let out = input;
	out = out.replace(
		/\b(Bearer|Basic)\s+[A-Za-z0-9._~+/=-]{6,}/gi,
		"$1 [REDACTED]",
	);
	out = out.replace(
		/\b(x-api-key|x-auth-token|api[-_]?key|access[-_]?token)(\s*[:=]\s*)([^\s&;"']+)/gi,
		"$1$2[REDACTED]",
	);
	out = out.replace(
		/\b(authorization|cookie)(\s*:\s*)([^\r\n;]+)/gi,
		"$1$2[REDACTED]",
	);
	for (const pattern of SECRET_VALUE_PATTERNS.slice(2, 7)) {
		pattern.lastIndex = 0;
		out = out.replace(pattern, "[REDACTED]");
	}
	return out;
}

/** Recursively redacts sensitive keys and secret-shaped string values. */
export function redactValue(value: unknown): unknown {
	if (typeof value === "string") {
		return redactString(value);
	}
	if (Array.isArray(value)) {
		return value.map((item) => redactValue(item));
	}
	if (value instanceof Error) {
		return {
			name: value.name,
			message: redactString(value.message),
			...(value.stack ? { stack: redactString(value.stack) } : {}),
		};
	}
	if (value instanceof Headers) {
		const out: Record<string, string> = {};
		value.forEach((v, k) => {
			out[k] = SENSITIVE_KEY_REGEX.test(k) ? "[REDACTED]" : redactString(v);
		});
		return out;
	}
	if (value && typeof value === "object") {
		const out: Record<string, unknown> = {};
		for (const [key, val] of Object.entries(value)) {
			if (SENSITIVE_KEY_REGEX.test(key)) {
				out[key] = "[REDACTED]";
			} else {
				out[key] = redactValue(val);
			}
		}
		return out;
	}
	return value;
}

function scanObjectForSecrets(value: unknown, path: string): string | null {
	if (typeof value === "string") {
		return containsSecret(value) ? path : null;
	}
	if (Array.isArray(value)) {
		for (let i = 0; i < value.length; i++) {
			const hit = scanObjectForSecrets(value[i], `${path}[${i}]`);
			if (hit) {
				return hit;
			}
		}
		return null;
	}
	if (value && typeof value === "object") {
		for (const [key, val] of Object.entries(value)) {
			const hit = scanObjectForSecrets(val, `${path}.${key}`);
			if (hit) {
				return hit;
			}
		}
	}
	return null;
}

/** Ensures no raw secrets or credentials leak into a Canonical GraftSpec. */
export function assertNoSecretsInSpec(spec: GraftSpec): void {
	const hit = scanObjectForSecrets(spec, "spec");
	if (hit) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Raw secret detected in GraftSpec at ${hit}.`,
			false,
			"Strip raw credentials and store them in the sealed vault via AuthRef.",
		);
	}
}
