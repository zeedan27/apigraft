import { randomBytes } from "node:crypto";
import {
	existsSync,
	mkdirSync,
	readdirSync,
	readFileSync,
	renameSync,
	rmSync,
	writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { ApigraftError } from "../contracts/envelopes.js";
import {
	type GraftSpec,
	GraftSpecSchema,
	SPEC_ID_REGEX,
} from "../contracts/graft-spec.js";
import { assertSafePath, resolveStateRoot } from "./paths.js";

/** Writes a file atomically via a sibling temp file with 0o600 permissions. */
export function writeAtomicFile(targetPath: string, content: string): void {
	const dir = dirname(targetPath);
	mkdirSync(dir, { recursive: true, mode: 0o700 });
	const tempPath = join(
		dir,
		`.tmp-${process.pid}-${randomBytes(6).toString("hex")}`,
	);
	try {
		writeFileSync(tempPath, content, { encoding: "utf8", mode: 0o600 });
		renameSync(tempPath, targetPath);
	} catch (error) {
		try {
			if (existsSync(tempPath)) {
				rmSync(tempPath, { force: true });
			}
		} catch {
			// Best-effort temp cleanup before rethrowing original write/rename failure.
		}
		throw error;
	}
}

/** Persistent, revisioned local store for Canonical GraftSpec documents. */
export class SpecStore {
	readonly stateRoot: string;

	constructor(stateRoot: string = resolveStateRoot()) {
		this.stateRoot = stateRoot;
	}

	private assertValidSpecId(specId: string): void {
		if (!SPEC_ID_REGEX.test(specId)) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Invalid specId '${specId}'.`,
				false,
				"Use lowercase alphanumeric slugs (3-64 chars, hyphens allowed).",
			);
		}
	}

	private specDir(specId: string): string {
		this.assertValidSpecId(specId);
		return assertSafePath(this.stateRoot, `specs/${specId}`);
	}

	private parseSpecFile(filePath: string, specId: string): GraftSpec {
		if (!existsSync(filePath)) {
			throw new ApigraftError(
				"SPEC_NOT_FOUND",
				`Spec '${specId}' was not found at ${filePath}.`,
				false,
				`Run 'apigraft ingest' or 'apigraft learn' to create '${specId}'.`,
			);
		}
		let rawJson: unknown;
		try {
			rawJson = JSON.parse(readFileSync(filePath, "utf8"));
		} catch (error) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Spec file for '${specId}' is not valid JSON.`,
				false,
				`Inspect or re-ingest '${specId}'.`,
				{ cause: error },
			);
		}
		const parsed = GraftSpecSchema.safeParse(rawJson);
		if (!parsed.success) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Spec '${specId}' failed schema validation: ${parsed.error.issues[0]?.message ?? "invalid format"}`,
				false,
				`Re-ingest or migrate '${specId}' to schemaVersion 1.0.0.`,
			);
		}
		return parsed.data;
	}

	/** Lists all valid specIds stored under stateRoot/specs. */
	list(): string[] {
		const specsRoot = join(this.stateRoot, "specs");
		if (!existsSync(specsRoot)) {
			return [];
		}
		return readdirSync(specsRoot, { withFileTypes: true })
			.filter((entry) => entry.isDirectory() && SPEC_ID_REGEX.test(entry.name))
			.map((entry) => entry.name)
			.sort();
	}

	/** Loads the active GraftSpec for specId. */
	load(specId: string): GraftSpec {
		const dir = this.specDir(specId);
		return this.parseSpecFile(join(dir, "spec.json"), specId);
	}

	/** Loads a specific immutable revision of a GraftSpec. */
	loadRevision(specId: string, revision: number): GraftSpec {
		if (!Number.isInteger(revision) || revision < 1) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Invalid revision number: ${revision}`,
				false,
				"Provide a positive integer revision.",
			);
		}
		const dir = this.specDir(specId);
		return this.parseSpecFile(
			join(dir, "revisions", `${revision}.json`),
			specId,
		);
	}

	/** Atomically saves a new revision of GraftSpec, preserving all prior revisions. */
	save(spec: GraftSpec): GraftSpec {
		const validated = GraftSpecSchema.safeParse(spec);
		if (!validated.success) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Cannot save invalid GraftSpec: ${validated.error.issues[0]?.message ?? "invalid format"}`,
				false,
				"Fix spec validation errors before saving.",
			);
		}

		const dir = this.specDir(validated.data.specId);
		const activePath = join(dir, "spec.json");
		let nextRevision = 1;
		if (existsSync(activePath)) {
			const current = this.parseSpecFile(activePath, validated.data.specId);
			nextRevision = current.revision + 1;
		}

		const nextSpec: GraftSpec = {
			...validated.data,
			revision: nextRevision,
			updatedAt: new Date().toISOString(),
		};
		const serialized = `${JSON.stringify(nextSpec, null, 2)}\n`;
		const revPath = assertSafePath(dir, `revisions/${nextRevision}.json`);
		writeAtomicFile(revPath, serialized);
		try {
			writeAtomicFile(activePath, serialized);
		} catch (error) {
			try {
				rmSync(revPath, { force: true });
			} catch {
				// Best-effort cleanup of uncommitted revision file before rethrowing.
			}
			throw error;
		}
		return nextSpec;
	}

	/** Rolls back by promoting an older revision's contents as a new incremented revision. */
	rollback(specId: string, targetRevision: number): GraftSpec {
		const historical = this.loadRevision(specId, targetRevision);
		return this.save(historical);
	}
}
