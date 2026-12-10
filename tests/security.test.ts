import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApigraftError } from "../src/contracts/envelopes.js";
import type { GraftSpec } from "../src/contracts/graft-spec.js";
import { AiBudgetGuard, RuntimeLogger } from "../src/security/logger.js";
import {
	assertNoSecretsInSpec,
	containsSecret,
	redactString,
	redactValue,
} from "../src/security/redaction.js";
import { isBlockedIp, safeFetch } from "../src/security/ssrf.js";
import { SealedVault } from "../src/security/vault.js";

function makeCleanSpec(): GraftSpec {
	return {
		schemaVersion: "1.0.0",
		specId: "clean-api",
		name: "clean-api",
		title: "Clean API",
		description: "A clean API specification without secrets.",
		version: "1.0.0",
		revision: 1,
		createdAt: "2026-12-10T00:00:00.000Z",
		updatedAt: "2026-12-10T00:00:00.000Z",
		source: {
			kind: "openapi",
			locator: "./openapi.yaml",
			contentHash: "sha256:0123456789abcdef",
		},
		baseUrl: "https://api.example.com",
		auth: {
			kind: "bearer",
			authRef: "clean-api-token",
			headerName: "Authorization",
		},
		operations: [
			{
				opId: "getItem",
				resource: "item",
				action: "get",
				summary: "Get item",
				description: "Retrieve a single item by its public identifier.",
				method: "GET",
				pathTemplate: "/items/{id}",
				params: [
					{
						name: "id",
						location: "path",
						required: true,
						description: "Item ID",
						schema: { type: "string" },
					},
				],
				extraction: { rootPointer: "", compactFields: ["id"] },
				annotations: {
					readOnlyHint: true,
					destructiveHint: false,
					idempotentHint: true,
					openWorldHint: true,
				},
				examples: [
					{
						args: { id: "item-42" },
						expectedStatus: 200,
						expectedShapeHash: "sha256:abcdef0123456789",
					},
				],
			},
		],
		toolGroups: [
			{
				toolName: "get_item",
				resource: "item",
				grouped: false,
				operationIds: ["getItem"],
			},
		],
	};
}

describe("Slice 2: Security Containment", () => {
	const tempDirs: string[] = [];

	function makeTempDir(): string {
		const dir = mkdtempSync(join(tmpdir(), "apigraft-s2-"));
		tempDirs.push(dir);
		return dir;
	}

	afterEach(() => {
		while (tempDirs.length > 0) {
			const dir = tempDirs.pop();
			if (dir) {
				rmSync(dir, { recursive: true, force: true });
			}
		}
	});

	it("redacts sensitive headers and tokens and blocks specs containing raw secrets", () => {
		const jwt =
			"eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9.eyJzdWIiOiIxMjM0NTYifQ.SflKxwRJSMeKKF2QT4fwpMeJf36POk6yJV_adQssw5c";
		expect(redactString(`Bearer ${jwt}`)).toBe("Bearer [REDACTED]");
		expect(redactString("token=sk-proj-abcdef1234567890abcdef1234")).toContain(
			"[REDACTED]",
		);
		expect(redactString("Basic dXNlcjpwYXNz")).toBe("Basic [REDACTED]");
		expect(redactString("X-API-Key: raw_secret_123")).toBe(
			"X-API-Key: [REDACTED]",
		);
		expect(redactString("https://x.test?api_key=raw_secret_123")).toBe(
			"https://x.test?api_key=[REDACTED]",
		);
		expect(containsSecret("ghp_1234567890abcdefghijklmnopqrstuvwxyz")).toBe(
			true,
		);
		expect(containsSecret("X-API-Key: raw_secret_123")).toBe(true);
		expect(containsSecret("normal-search-query")).toBe(false);

		const scrubbed = redactValue({
			headers: {
				Authorization: "Bearer super-secret-token-12345",
				Cookie: "session=abc123",
				Accept: "application/json",
			},
			err: new Error("Failed with Bearer secret-token-9999"),
			webHeaders: new Headers({ "x-api-key": "top-secret-key" }),
			nested: [{ apiKey: "sk-1234567890abcdefghij" }],
		}) as Record<string, unknown>;

		const headers = scrubbed.headers as Record<string, string>;
		expect(headers.Authorization).toBe("[REDACTED]");
		expect(headers.Cookie).toBe("[REDACTED]");
		expect(headers.Accept).toBe("application/json");
		expect((scrubbed.err as { message: string }).message).toBe(
			"Failed with Bearer [REDACTED]",
		);
		expect((scrubbed.webHeaders as Record<string, string>)["x-api-key"]).toBe(
			"[REDACTED]",
		);
		expect((scrubbed.nested as Array<Record<string, string>>)[0]?.apiKey).toBe(
			"[REDACTED]",
		);

		const clean = makeCleanSpec();
		expect(() => assertNoSecretsInSpec(clean)).not.toThrow();

		const leaky = makeCleanSpec();
		const firstOp = leaky.operations[0];
		if (firstOp?.examples[0]) {
			firstOp.examples[0].args.token =
				"ghp_1234567890abcdefghijklmnopqrstuvwxyz";
		}
		expect(() => assertNoSecretsInSpec(leaky)).toThrowError(ApigraftError);

		const inlineLeaky = makeCleanSpec();
		inlineLeaky.source.locator =
			"https://api.example.com?api_key=raw_secret_123";
		expect(() => assertNoSecretsInSpec(inlineLeaky)).toThrowError(
			ApigraftError,
		);
	});

	it("seals, unseals, lists, revokes, and rejects tampered or traversal vault entries", () => {
		const stateRoot = makeTempDir();
		const vault = new SealedVault(stateRoot, "master-passphrase");

		vault.set("github-token", { header: "Bearer ghp_secret12345" });
		expect(vault.list()).toEqual(["github-token"]);
		expect(vault.get("github-token")).toEqual({
			header: "Bearer ghp_secret12345",
		});

		// Wrong passphrase fails with AUTH_REQUIRED
		const wrongVault = new SealedVault(stateRoot, "wrong-passphrase");
		expect(() => wrongVault.get("github-token")).toThrowError(ApigraftError);

		// Path traversal authRef rejected
		expect(() => vault.set("../evil", { a: "b" })).toThrowError(ApigraftError);

		// Tampered ciphertext fails loudly with AUTH_REQUIRED
		const encPath = join(stateRoot, "vault", "github-token.enc.json");
		const envelope = JSON.parse(readFileSync(encPath, "utf8")) as {
			schemaVersion: number;
			ciphertext: string;
		};
		envelope.ciphertext = "AAAA";
		writeFileSync(encPath, JSON.stringify(envelope), "utf8");
		expect(() => vault.get("github-token")).toThrowError(ApigraftError);

		// Invalid / unsupported schemaVersion fails loudly with VALIDATION_ERROR
		envelope.schemaVersion = 99;
		writeFileSync(encPath, JSON.stringify(envelope), "utf8");
		try {
			vault.get("github-token");
			expect.unreachable("Expected VALIDATION_ERROR");
		} catch (error) {
			expect(error).toBeInstanceOf(ApigraftError);
			expect((error as ApigraftError).code).toBe("VALIDATION_ERROR");
		}

		// Default local keyfile (no hardcoded passphrase) works seamlessly across instances
		const autoVault1 = new SealedVault(stateRoot);
		autoVault1.set("auto-ref", { apiKey: "k-123" });
		const autoVault2 = new SealedVault(stateRoot);
		expect(autoVault2.get("auto-ref")).toEqual({ apiKey: "k-123" });

		vault.delete("github-token");
		vault.delete("auto-ref");
		expect(vault.list()).toEqual([]);
	});

	it("blocks private/loopback/metadata IPs, embedded credentials, cross-origin auth redirects, and oversized bodies", async () => {
		expect(isBlockedIp("127.0.0.1")).toBe(true);
		expect(isBlockedIp("10.0.0.5")).toBe(true);
		expect(isBlockedIp("172.16.0.1")).toBe(true);
		expect(isBlockedIp("192.168.1.1")).toBe(true);
		expect(isBlockedIp("169.254.169.254")).toBe(true);
		expect(isBlockedIp("::1")).toBe(true);
		expect(isBlockedIp("fc00::1")).toBe(true);
		expect(isBlockedIp("fe80::1")).toBe(true);
		expect(isBlockedIp("::ffff:127.0.0.1")).toBe(true);
		expect(isBlockedIp("::ffff:7f00:1")).toBe(true);
		expect(isBlockedIp("0:0:0:0:0:0:0:1")).toBe(true);
		expect(isBlockedIp("93.184.216.34")).toBe(false);

		await expect(safeFetch("http://[::ffff:127.0.0.1]/")).rejects.toThrowError(
			ApigraftError,
		);
		await expect(
			safeFetch("http://[::ffff:169.254.169.254]/"),
		).rejects.toThrowError(ApigraftError);
		await expect(safeFetch("file:///etc/passwd")).rejects.toThrowError(
			ApigraftError,
		);
		await expect(
			safeFetch("https://user:pass@example.com/api"),
		).rejects.toThrowError(ApigraftError);

		// DNS resolves to metadata IP -> blocked before socket
		await expect(
			safeFetch("https://rebind.example.com/data", {
				lookupFn: async () => [{ address: "169.254.169.254", family: 4 }],
			}),
		).rejects.toThrowError(ApigraftError);

		// Real two-server loopback test: cross-origin redirect strips Authorization, Cookie, x-api-key, x-auth-token; 204 null body; DNS pinning
		let capturedAuthAtTarget: string | undefined;
		let capturedCookieAtTarget: string | undefined;
		let capturedApiKeyAtTarget: string | string[] | undefined;
		let capturedAuthTokenAtTarget: string | string[] | undefined;

		const targetServer = createServer((req, res) => {
			capturedAuthAtTarget = req.headers.authorization;
			capturedCookieAtTarget = req.headers.cookie;
			capturedApiKeyAtTarget = req.headers["x-api-key"];
			capturedAuthTokenAtTarget = req.headers["x-auth-token"];
			if (req.url === "/nocontent") {
				res.writeHead(204);
				res.end();
				return;
			}
			if (req.url === "/big") {
				res.writeHead(200, { "content-type": "text/plain" });
				res.end("x".repeat(4096));
				return;
			}
			res.writeHead(200, { "content-type": "application/json" });
			res.end(JSON.stringify({ ok: true }));
		});

		const redirectServer = createServer((req, res) => {
			const targetAddr = targetServer.address() as AddressInfo;
			if (req.url === "/bad-redirect") {
				res.writeHead(302, { location: "http://[::bad" });
				res.end();
				return;
			}
			res.writeHead(302, {
				location: `http://127.0.0.1:${targetAddr.port}/ok`,
			});
			res.end();
		});

		await new Promise<void>((r) => targetServer.listen(0, "127.0.0.1", r));
		await new Promise<void>((r) => redirectServer.listen(0, "127.0.0.1", r));

		try {
			const targetPort = (targetServer.address() as AddressInfo).port;
			const redirectPort = (redirectServer.address() as AddressInfo).port;

			const res = await safeFetch(`http://127.0.0.1:${redirectPort}/start`, {
				allowLocal: true,
				headers: {
					Authorization: "Bearer top-secret",
					Cookie: "sid=xyz",
					"X-API-Key": "secret-api-key",
					"X-Auth-Token": "secret-auth-token",
				},
			});
			expect(res.status).toBe(200);
			expect(await res.json()).toEqual({ ok: true });
			// Different port = different origin -> sensitive headers MUST be stripped
			expect(capturedAuthAtTarget).toBeUndefined();
			expect(capturedCookieAtTarget).toBeUndefined();
			expect(capturedApiKeyAtTarget).toBeUndefined();
			expect(capturedAuthTokenAtTarget).toBeUndefined();

			// 204 No Content succeeds without throwing
			const noContent = await safeFetch(
				`http://127.0.0.1:${targetPort}/nocontent`,
				{ allowLocal: true },
			);
			expect(noContent.status).toBe(204);

			// Pinned DNS prevents second lookup (TOCTOU)
			let lookupCalls = 0;
			const pinnedRes = await safeFetch(
				`http://pinned.local:${targetPort}/ok`,
				{
					allowLocal: true,
					lookupFn: async () => {
						lookupCalls += 1;
						if (lookupCalls > 1) {
							throw new Error("Unexpected second DNS lookup");
						}
						return [{ address: "127.0.0.1", family: 4 }];
					},
				},
			);
			expect(pinnedRes.status).toBe(200);
			expect(lookupCalls).toBe(1);

			// Malformed redirect Location wraps as VALIDATION_ERROR
			await expect(
				safeFetch(`http://127.0.0.1:${redirectPort}/bad-redirect`, {
					allowLocal: true,
				}),
			).rejects.toThrowError(ApigraftError);

			await expect(
				safeFetch(`http://127.0.0.1:${targetPort}/big`, {
					allowLocal: true,
					maxBytes: 128,
				}),
			).rejects.toThrowError(ApigraftError);
		} finally {
			await Promise.all([
				new Promise<void>((resolve) => targetServer.close(() => resolve())),
				new Promise<void>((resolve) => redirectServer.close(() => resolve())),
			]);
		}
	});

	it("writes pre-redacted JSONL logs and enforces two-tier AI budget caps", () => {
		const stateRoot = makeTempDir();
		const logger = new RuntimeLogger(stateRoot);

		logger.log({
			event: "call.error",
			opId: "getItem",
			message: "Failed with Authorization: Bearer secret-1234567890",
			latencyMs: 42,
		});
		const rawLog = readFileSync(
			join(stateRoot, "logs", "runtime.jsonl"),
			"utf8",
		);
		expect(rawLog).not.toContain("secret-1234567890");
		expect(rawLog).toContain("[REDACTED]");

		let nowMs = 1_000_000;
		const guard = new AiBudgetGuard(stateRoot, {
			perRunMaxSteps: 8,
			perRunMaxDurationMs: 60_000,
			perRunMaxCostUsd: 0.5,
			dailyMaxCostUsd: 1.0,
			nowFn: () => nowMs,
		});

		const run = guard.startRun("run-1");
		// 85% of $0.50 = $0.425; recording $0.43 triggers per-run ceiling on next step check
		guard.recordStep(run, {
			provider: "anthropic",
			model: "claude",
			costUsd: 0.43,
		});
		expect(() => guard.assertCanContinue(run)).toThrowError(ApigraftError);

		// Global 24h append-only ledger persists across runs; $0.43 + $0.60 > $1.00 daily cap
		const run2 = guard.startRun("run-2");
		guard.recordStep(run2, {
			provider: "anthropic",
			model: "claude",
			costUsd: 0.6,
		});
		const run3 = guard.startRun("run-3");
		expect(() => guard.assertCanContinue(run3)).toThrowError(ApigraftError);

		// Advancing clock by 25 hours ages out old ledger entries
		nowMs += 25 * 60 * 60 * 1000;
		expect(() =>
			guard.assertCanContinue(guard.startRun("run-4")),
		).not.toThrow();

		// NaN or negative costUsd rejected loudly
		const runBad = guard.startRun("run-bad");
		expect(() =>
			guard.recordStep(runBad, {
				provider: "anthropic",
				model: "claude",
				costUsd: Number.NaN,
			}),
		).toThrowError(ApigraftError);
		expect(() =>
			guard.recordStep(runBad, {
				provider: "anthropic",
				model: "claude",
				costUsd: -0.1,
			}),
		).toThrowError(ApigraftError);

		// Corrupted ledger line fails loudly instead of silently skipping
		writeFileSync(guard.ledgerPath, "{corrupted\n", "utf8");
		expect(() => guard.getRolling24hSpend()).toThrowError(ApigraftError);
	});
});
