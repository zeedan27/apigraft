import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	scryptSync,
} from "node:crypto";
import { existsSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { ApigraftError, VaultEnvelopeSchema } from "../contracts/envelopes.js";
import { assertSafePath, resolveStateRoot } from "../storage/paths.js";
import { writeAtomicFile } from "../storage/spec-store.js";

const AUTH_REF_REGEX = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$/;

function resolveOrCreateLocalKey(stateRoot: string): string {
	const envKey = process.env.APIGRAFT_VAULT_KEY?.trim();
	if (envKey) {
		return envKey;
	}
	const keyPath = assertSafePath(stateRoot, "vault/.vault.key");
	if (existsSync(keyPath)) {
		const existing = readFileSync(keyPath, "utf8").trim();
		if (existing.length >= 32) {
			return existing;
		}
	}
	const generated = randomBytes(32).toString("base64");
	writeAtomicFile(keyPath, `${generated}\n`);
	return generated;
}

/** AES-256-GCM encrypted local credential vault keyed by opaque authRef. */
export class SealedVault {
	readonly stateRoot: string;
	private readonly passphraseOverride?: string;

	constructor(stateRoot: string = resolveStateRoot(), passphrase?: string) {
		this.stateRoot = stateRoot;
		this.passphraseOverride = passphrase;
	}

	private getPassphrase(): string {
		return this.passphraseOverride ?? resolveOrCreateLocalKey(this.stateRoot);
	}

	private assertValidRef(authRef: string): string {
		if (!AUTH_REF_REGEX.test(authRef)) {
			throw new ApigraftError(
				"PATH_VIOLATION",
				`Invalid authRef '${authRef}'.`,
				false,
				"Use alphanumeric, dot, underscore, or hyphen characters only.",
			);
		}
		return assertSafePath(this.stateRoot, `vault/${authRef}.enc.json`);
	}

	/** Encrypts and atomically persists a credential record under authRef. */
	set(authRef: string, payload: Record<string, string>): void {
		const targetPath = this.assertValidRef(authRef);
		const passphrase = this.getPassphrase();
		const salt = randomBytes(16);
		const iv = randomBytes(12);
		const key = scryptSync(passphrase, salt, 32);
		const cipher = createCipheriv("aes-256-gcm", key, iv);
		const plaintext = JSON.stringify(payload);
		const ciphertext = Buffer.concat([
			cipher.update(plaintext, "utf8"),
			cipher.final(),
		]);
		const authTag = cipher.getAuthTag();

		const envelope = VaultEnvelopeSchema.parse({
			schemaVersion: 1,
			kdf: "scrypt",
			cipher: "aes-256-gcm",
			salt: salt.toString("base64"),
			iv: iv.toString("base64"),
			authTag: authTag.toString("base64"),
			ciphertext: ciphertext.toString("base64"),
		});
		writeAtomicFile(targetPath, `${JSON.stringify(envelope, null, 2)}\n`);
	}

	/** Decrypts and returns the credential record stored under authRef. */
	get(authRef: string): Record<string, string> {
		const targetPath = this.assertValidRef(authRef);
		if (!existsSync(targetPath)) {
			throw new ApigraftError(
				"AUTH_REQUIRED",
				`Credential '${authRef}' not found in vault.`,
				false,
				`Store credentials for '${authRef}' before calling this operation.`,
			);
		}
		let parsedJson: unknown;
		try {
			parsedJson = JSON.parse(readFileSync(targetPath, "utf8"));
		} catch (error) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Vault entry '${authRef}' is not valid JSON.`,
				false,
				`Re-authenticate or replace '${authRef}' in vault.`,
				{ cause: error },
			);
		}
		const envelope = VaultEnvelopeSchema.safeParse(parsedJson);
		if (!envelope.success) {
			throw new ApigraftError(
				"VALIDATION_ERROR",
				`Vault entry '${authRef}' has an invalid or unsupported envelope.`,
				false,
				`Re-authenticate or replace '${authRef}' in vault.`,
			);
		}

		try {
			const passphrase = this.getPassphrase();
			const salt = Buffer.from(envelope.data.salt, "base64");
			const iv = Buffer.from(envelope.data.iv, "base64");
			const authTag = Buffer.from(envelope.data.authTag, "base64");
			const ciphertext = Buffer.from(envelope.data.ciphertext, "base64");
			const key = scryptSync(passphrase, salt, 32);
			const decipher = createDecipheriv("aes-256-gcm", key, iv);
			decipher.setAuthTag(authTag);
			const plaintext = Buffer.concat([
				decipher.update(ciphertext),
				decipher.final(),
			]).toString("utf8");
			const data = JSON.parse(plaintext) as unknown;
			if (!data || typeof data !== "object" || Array.isArray(data)) {
				throw new Error("Invalid vault payload shape");
			}
			const out: Record<string, string> = {};
			for (const [k, v] of Object.entries(data)) {
				if (typeof v === "string") {
					out[k] = v;
				}
			}
			return out;
		} catch (error) {
			throw new ApigraftError(
				"AUTH_REQUIRED",
				`Failed to decrypt vault entry '${authRef}'.`,
				false,
				"Verify APIGRAFT_VAULT_KEY or re-authenticate.",
				{ cause: error },
			);
		}
	}

	/** Removes a credential entry from the vault. */
	delete(authRef: string): void {
		const targetPath = this.assertValidRef(authRef);
		if (existsSync(targetPath)) {
			rmSync(targetPath, { force: true });
		}
	}

	/** Lists stored authRef identifiers. */
	list(): string[] {
		const vaultDir = join(this.stateRoot, "vault");
		if (!existsSync(vaultDir)) {
			return [];
		}
		return readdirSync(vaultDir, { withFileTypes: true })
			.filter((entry) => entry.isFile() && entry.name.endsWith(".enc.json"))
			.map((entry) => entry.name.slice(0, -".enc.json".length))
			.sort();
	}
}
