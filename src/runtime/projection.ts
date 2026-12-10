import { randomBytes } from "node:crypto";
import {
	existsSync,
	readdirSync,
	readFileSync,
	rmSync,
	statSync,
} from "node:fs";
import { join } from "node:path";
import { z } from "zod";
import { ApigraftError } from "../contracts/envelopes.js";
import { SPEC_ID_REGEX } from "../contracts/graft-spec.js";
import { assertSafePath, resolveStateRoot } from "../storage/paths.js";
import { writeAtomicFile } from "../storage/spec-store.js";

const CURSOR_ID_REGEX = /^[a-zA-Z0-9_-]{8,64}$/;
const DEFAULT_MAX_BYTES = 32_768;
const DEFAULT_CURSOR_TTL_MS = 30 * 60 * 1000;
const DEFAULT_CURSOR_MAX_ENTRIES = 100;

const CursorEntrySchema = z.object({
	schemaVersion: z.literal(1),
	cursorId: z.string(),
	createdAtMs: z.number().finite(),
	expiresAtMs: z.number().finite(),
	data: z.unknown(),
});

/** Extracts a nested value using an RFC 6901 JSON Pointer (e.g. "/data/items"). */
export function extractByPointer(data: unknown, rootPointer: string): unknown {
	if (!rootPointer || rootPointer === "/") {
		return data;
	}
	if (!rootPointer.startsWith("/")) {
		return data;
	}
	const parts = rootPointer
		.slice(1)
		.split("/")
		.map((part) => part.replace(/~1/g, "/").replace(/~0/g, "~"));
	let current: unknown = data;
	for (const part of parts) {
		if (Array.isArray(current)) {
			const idx = Number(part);
			if (!Number.isInteger(idx) || idx < 0 || idx >= current.length) {
				return undefined;
			}
			current = current[idx];
		} else if (current && typeof current === "object") {
			current = (current as Record<string, unknown>)[part];
		} else {
			return undefined;
		}
	}
	return current;
}

const FORBIDDEN_DOT_KEYS = new Set(["__proto__", "constructor", "prototype"]);

function getDotValue(obj: Record<string, unknown>, path: string): unknown {
	const parts = path.split(".");
	let current: unknown = obj;
	for (const part of parts) {
		if (
			FORBIDDEN_DOT_KEYS.has(part) ||
			!current ||
			typeof current !== "object" ||
			Array.isArray(current) ||
			!Object.hasOwn(current, part)
		) {
			return undefined;
		}
		current = (current as Record<string, unknown>)[part];
	}
	return current;
}

function setDotValue(
	target: Record<string, unknown>,
	path: string,
	value: unknown,
): void {
	const parts = path.split(".");
	if (parts.some((p) => FORBIDDEN_DOT_KEYS.has(p))) {
		return;
	}
	let current = target;
	for (let i = 0; i < parts.length - 1; i++) {
		const part = parts[i] ?? "";
		const existing = Object.hasOwn(current, part) ? current[part] : undefined;
		if (!existing || typeof existing !== "object" || Array.isArray(existing)) {
			current[part] = {};
		}
		current = current[part] as Record<string, unknown>;
	}
	const last = parts[parts.length - 1] ?? "";
	current[last] = value;
}

function projectObject(
	obj: Record<string, unknown>,
	fields: string[],
): Record<string, unknown> {
	const out: Record<string, unknown> = {};
	for (const field of fields) {
		const val = getDotValue(obj, field);
		if (val !== undefined) {
			setDotValue(out, field, val);
		}
	}
	return out;
}

/** Projects top-level or dot-path fields on objects or arrays of objects. */
export function projectFields(data: unknown, fields?: string[]): unknown {
	if (!fields || fields.length === 0) {
		return data;
	}
	if (Array.isArray(data)) {
		return data.map((item) =>
			item && typeof item === "object" && !Array.isArray(item)
				? projectObject(item as Record<string, unknown>, fields)
				: item,
		);
	}
	if (data && typeof data === "object") {
		return projectObject(data as Record<string, unknown>, fields);
	}
	return data;
}

export interface CursorStoreOptions {
	ttlMs?: number;
	maxEntries?: number;
	nowFn?: () => number;
}

/** Bounded, TTL-enforced local continuation cache for capped responses (>32 KB). */
export class CursorStore {
	readonly stateRoot: string;
	private readonly ttlMs: number;
	private readonly maxEntries: number;
	private readonly nowFn: () => number;

	constructor(
		stateRoot: string = resolveStateRoot(),
		options: CursorStoreOptions = {},
	) {
		this.stateRoot = stateRoot;
		this.ttlMs = options.ttlMs ?? DEFAULT_CURSOR_TTL_MS;
		this.maxEntries = options.maxEntries ?? DEFAULT_CURSOR_MAX_ENTRIES;
		this.nowFn = options.nowFn ?? (() => Date.now());
	}

	private cursorPath(cursorId: string): string {
		if (!CURSOR_ID_REGEX.test(cursorId)) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Invalid cursorId '${cursorId}'.`,
				false,
				"Pass a valid cursorId returned by a truncated call.",
			);
		}
		return assertSafePath(this.stateRoot, `cursors/${cursorId}.json`);
	}

	private pruneIfNeeded(): void {
		const dir = join(this.stateRoot, "cursors");
		if (!existsSync(dir)) {
			return;
		}
		const files = readdirSync(dir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
			.map((entry) => {
				const full = join(dir, entry.name);
				return { full, mtimeMs: statSync(full).mtimeMs };
			})
			.sort((a, b) => a.mtimeMs - b.mtimeMs);
		while (files.length >= this.maxEntries) {
			const oldest = files.shift();
			if (oldest) {
				rmSync(oldest.full, { force: true });
			}
		}
	}

	/** Caps payload to maxBytes; when exceeded, persists full payload locally and returns cursorId. */
	capAndStore(
		data: unknown,
		maxBytes: number = DEFAULT_MAX_BYTES,
	): { data: unknown; truncated: boolean; cursorId: string | null } {
		const serialized = JSON.stringify(data) ?? "null";
		if (Buffer.byteLength(serialized, "utf8") <= maxBytes) {
			return { data, truncated: false, cursorId: null };
		}

		this.pruneIfNeeded();
		const cursorId = `cur_${randomBytes(8).toString("hex")}`;
		const now = this.nowFn();
		const entry = CursorEntrySchema.parse({
			schemaVersion: 1,
			cursorId,
			createdAtMs: now,
			expiresAtMs: now + this.ttlMs,
			data,
		});
		writeAtomicFile(this.cursorPath(cursorId), `${JSON.stringify(entry)}\n`);

		let preview: unknown = data;
		if (Array.isArray(data)) {
			const slice: unknown[] = [];
			for (const item of data) {
				const candidate = [...slice, item];
				if (Buffer.byteLength(JSON.stringify(candidate), "utf8") > maxBytes) {
					break;
				}
				slice.push(item);
			}
			preview = slice;
		} else if (typeof serialized === "string") {
			preview = serialized.slice(0, Math.min(maxBytes, 512));
		}

		return { data: preview, truncated: true, cursorId };
	}

	/** Reads a stored cursor payload locally without network calls. */
	readCursor(cursorId: string): unknown {
		const filePath = this.cursorPath(cursorId);
		if (!existsSync(filePath)) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Cursor '${cursorId}' not found or expired.`,
				false,
				"Re-run the original call to obtain a fresh cursorId.",
			);
		}
		let raw: unknown;
		try {
			raw = JSON.parse(readFileSync(filePath, "utf8"));
		} catch (error) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Cursor '${cursorId}' is corrupted.`,
				false,
				"Re-run the original call.",
				{ cause: error },
			);
		}
		const parsed = CursorEntrySchema.safeParse(raw);
		if (!parsed.success) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Cursor '${cursorId}' failed validation.`,
				false,
				"Re-run the original call.",
			);
		}
		if (this.nowFn() > parsed.data.expiresAtMs) {
			rmSync(filePath, { force: true });
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Cursor '${cursorId}' has expired.`,
				false,
				"Re-run the original call to fetch fresh data.",
			);
		}
		return parsed.data.data;
	}
}

export interface SnapshotChanges {
	added: unknown[];
	removed: unknown[];
	modified: Array<{ key: string; before: unknown; after: unknown }>;
}

function deepEqual(a: unknown, b: unknown): boolean {
	return JSON.stringify(a) === JSON.stringify(b);
}

/** Persists last response snapshots per (specId, opId) and computes --changes diffs. */
export class SnapshotStore {
	readonly stateRoot: string;

	constructor(stateRoot: string = resolveStateRoot()) {
		this.stateRoot = stateRoot;
	}

	private snapshotPath(specId: string, opId: string): string {
		if (!SPEC_ID_REGEX.test(specId) || !/^[a-zA-Z0-9_]{1,64}$/.test(opId)) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				"Invalid specId or opId for snapshot.",
				false,
				"Use valid specId and opId identifiers.",
			);
		}
		return assertSafePath(this.stateRoot, `snapshots/${specId}.${opId}.json`);
	}

	diffAndSave(
		specId: string,
		opId: string,
		currentData: unknown,
	): SnapshotChanges {
		const path = this.snapshotPath(specId, opId);
		let previous: unknown;
		let hasPrevious = false;
		if (existsSync(path)) {
			try {
				previous = JSON.parse(readFileSync(path, "utf8"));
				hasPrevious = true;
			} catch {
				hasPrevious = false;
			}
		}

		writeAtomicFile(path, `${JSON.stringify(currentData) ?? "null"}\n`);

		if (!hasPrevious) {
			return { added: [], removed: [], modified: [] };
		}

		const added: unknown[] = [];
		const removed: unknown[] = [];
		const modified: Array<{ key: string; before: unknown; after: unknown }> =
			[];

		if (
			previous &&
			currentData &&
			typeof previous === "object" &&
			typeof currentData === "object" &&
			!Array.isArray(previous) &&
			!Array.isArray(currentData)
		) {
			const prevObj = previous as Record<string, unknown>;
			const currObj = currentData as Record<string, unknown>;
			for (const key of Object.keys(currObj)) {
				if (!(key in prevObj)) {
					added.push({ key, value: currObj[key] });
				} else if (!deepEqual(prevObj[key], currObj[key])) {
					modified.push({
						key,
						before: prevObj[key],
						after: currObj[key],
					});
				}
			}
			for (const key of Object.keys(prevObj)) {
				if (!(key in currObj)) {
					removed.push({ key, value: prevObj[key] });
				}
			}
		} else if (!deepEqual(previous, currentData)) {
			modified.push({ key: "$root", before: previous, after: currentData });
		}

		return { added, removed, modified };
	}
}
