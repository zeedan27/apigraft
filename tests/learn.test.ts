import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApigraftError } from "../src/contracts/envelopes.js";
import { GraftSpecSchema } from "../src/contracts/graft-spec.js";
import {
	type BrowserLoader,
	type BrowserNetworkResponseLike,
	type BrowserRouteLike,
	captureAndLearn,
	captureBrowserTraffic,
	clusterExchangesToOperations,
	computeShapeHash,
	detectChallengeOrAuthWall,
	learnFromHar,
	learnOperationFromExamples,
	type NormalizedExchange,
	parseHar,
} from "../src/learn/index.js";
import { assertNoSecretsInSpec } from "../src/security/redaction.js";
import { SpecStore } from "../src/storage/spec-store.js";

const tempDirs: string[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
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

function makeExchange(
	url: string,
	responseBody: unknown,
	overrides: Partial<NormalizedExchange> = {},
): NormalizedExchange {
	return {
		method: "GET",
		url,
		requestHeaders: {},
		queryParams: {},
		responseStatus: 200,
		responseHeaders: { "content-type": "application/json" },
		responseBody,
		expectedShapeHash: computeShapeHash(responseBody),
		...overrides,
	};
}

describe("Slice 4: Web Traffic Learning & HAR/Browser Capture", () => {
	it("parses HAR 1.2, skips static assets, strips XSSI prefix, redacts secrets, and infers AuthPolicy", () => {
		const rawHar = JSON.stringify({
			log: {
				version: "1.2",
				entries: [
					{
						request: {
							method: "GET",
							url: "https://api.example.com/assets/app.js",
							headers: [],
						},
						response: {
							status: 200,
							headers: [
								{ name: "content-type", value: "application/javascript" },
							],
							content: {
								text: "console.log('hi')",
								mimeType: "application/javascript",
							},
						},
					},
					{
						request: {
							method: "GET",
							url: "https://api.example.com/v1/items?limit=10",
							headers: [
								{
									name: "Authorization",
									value: "Bearer secret_jwt_token_123456",
								},
								{ name: "Cookie", value: "session=supersecretcookievalue" },
							],
						},
						response: {
							status: 200,
							headers: [{ name: "content-type", value: "application/json" }],
							content: {
								text: ')]}\',\n{"data":{"items":[{"id":"1","title":"Alpha"}]}}',
								mimeType: "application/json",
							},
						},
					},
				],
			},
		});

		const parsed = parseHar(rawHar);
		expect(parsed.exchanges).toHaveLength(1);
		const ex = parsed.exchanges[0];
		expect(ex?.url).toBe("https://api.example.com/v1/items?limit=10");
		expect(ex?.xssiPrefix).toBe(")]}',\n");
		expect(ex?.requestHeaders.authorization).toBe("[REDACTED]");
		expect(ex?.requestHeaders.cookie).toBe("[REDACTED]");
		expect(JSON.stringify(parsed.exchanges)).not.toContain(
			"secret_jwt_token_123456",
		);
		expect(JSON.stringify(parsed.exchanges)).not.toContain(
			"supersecretcookievalue",
		);
		expect(parsed.authPolicy).toEqual({
			kind: "bearer",
			authRef: "default_bearer",
			headerName: "Authorization",
		});
		expect(ex?.responseBody).toEqual({
			data: { items: [{ id: "1", title: "Alpha" }] },
		});
	});

	it("requires >= 3 examples, parameterizes path/query, infers rootPointer, and validates held-out example", () => {
		const ex1 = makeExchange(
			"https://api.example.com/api/v1/items/101?limit=10",
			{
				data: { items: [{ id: "101", name: "One", score: 5 }] },
			},
		);
		const ex2 = makeExchange(
			"https://api.example.com/api/v1/items/202?limit=25",
			{
				data: { items: [{ id: "202", name: "Two", score: 8 }] },
			},
		);
		const verifyOk = makeExchange(
			"https://api.example.com/api/v1/items/303?limit=5",
			{
				data: { items: [{ id: "303", name: "Three", score: 9 }] },
			},
		);

		expect(() => learnOperationFromExamples([ex1, ex2])).toThrowError(
			ApigraftError,
		);

		const learned = learnOperationFromExamples([ex1, ex2, verifyOk]);
		expect(learned.pathTemplate).toBe("/api/v1/items/{param1}");
		expect(learned.resource).toBe("item");
		expect(learned.opId).toBe("get_item");
		expect(learned.extraction.rootPointer).toBe("/data/items");
		expect(learned.extraction.compactFields).toEqual(["id", "name", "score"]);
		expect(learned.params).toEqual(
			expect.arrayContaining([
				expect.objectContaining({
					name: "param1",
					location: "path",
					required: true,
				}),
				expect.objectContaining({
					name: "limit",
					location: "query",
					schema: { type: "integer" },
				}),
			]),
		);

		const badShapeVerify = makeExchange(
			"https://api.example.com/api/v1/items/404?limit=5",
			{ unexpected: "shape" },
		);
		expect(() =>
			learnOperationFromExamples([ex1, ex2, badShapeVerify]),
		).toThrowError(ApigraftError);
	});

	it("detects CHALLENGE_BLOCKED and AUTH_REQUIRED walls deterministically", () => {
		expect(
			detectChallengeOrAuthWall({
				status: 403,
				url: "https://example.com/",
				headers: { "cf-mitigated": "challenge" },
				bodyText: "<html><title>Just a moment...</title></html>",
			}),
		).toBe("CHALLENGE_BLOCKED");

		expect(
			detectChallengeOrAuthWall({
				status: 200,
				url: "https://example.com/verify",
				headers: {},
				bodyText: '<div class="cf-turnstile" data-sitekey="abc"></div>',
			}),
		).toBe("CHALLENGE_BLOCKED");

		expect(
			detectChallengeOrAuthWall({
				status: 401,
				url: "https://example.com/api/me",
				headers: { "www-authenticate": "Bearer" },
				bodyText: '{"error":"unauthorized"}',
			}),
		).toBe("AUTH_REQUIRED");

		expect(
			detectChallengeOrAuthWall({
				status: 200,
				url: "https://example.com/login?next=/dashboard",
				headers: {},
				bodyText: "<form>Sign in</form>",
			}),
		).toBe("AUTH_REQUIRED");

		expect(
			detectChallengeOrAuthWall({
				status: 200,
				url: "https://example.com/api/items",
				headers: { "content-type": "application/json" },
				bodyText: '{"items":[]}',
			}),
		).toBeNull();
	});

	it("enforces SSRF guard, CHALLENGE_BLOCKED/AUTH_REQUIRED hard stops, and clean browser teardown", async () => {
		await expect(
			captureBrowserTraffic("http://127.0.0.1:8080/dashboard"),
		).rejects.toMatchObject({ code: "SSRF_BLOCKED" });

		let closedCount = 0;
		const makeFakeLoader = (
			scenario: "challenge" | "auth" | "clean",
		): BrowserLoader => {
			return async () => ({
				chromium: {
					launch: async () => ({
						newContext: async () => ({
							newPage: async () => {
								const handlers: Record<
									string,
									Array<(res: BrowserNetworkResponseLike) => void>
								> = {};
								return {
									on: (
										event: "response",
										cb: (res: BrowserNetworkResponseLike) => void,
									) => {
										handlers[event] = handlers[event] ?? [];
										handlers[event].push(cb);
									},
									goto: async (targetUrl: string) => {
										if (scenario === "challenge") {
											return {
												status: () => 403,
												url: () => targetUrl,
												headers: () => ({ "cf-mitigated": "challenge" }),
												text: async () => "Just a moment...",
											};
										}
										if (scenario === "auth") {
											return {
												status: () => 401,
												url: () => targetUrl,
												headers: () => ({ "www-authenticate": "Bearer" }),
												text: async () => "Unauthorized",
											};
										}
										for (const cb of handlers.response ?? []) {
											cb({
												status: () => 200,
												url: () => "https://example.com/api/items?page=1",
												headers: () => ({ "content-type": "application/json" }),
												request: () => ({
													method: () => "GET",
													headers: () => ({
														authorization: "Bearer raw_browser_secret_token",
													}),
													postData: () => null,
												}),
												text: async () => '{"items":[{"id":1}]}',
											});
										}
										return {
											status: () => 200,
											url: () => targetUrl,
											headers: () => ({ "content-type": "text/html" }),
											text: async () => "<html><body>OK</body></html>",
										};
									},
									waitForTimeout: async () => {},
									close: async () => {
										closedCount++;
									},
								};
							},
							close: async () => {
								closedCount++;
							},
						}),
						close: async () => {
							closedCount++;
						},
					}),
					connectOverCDP: async () => {
						throw new Error("unused");
					},
				},
			});
		};

		const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

		await expect(
			captureBrowserTraffic("https://example.com", {
				loader: makeFakeLoader("challenge"),
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({ code: "CHALLENGE_BLOCKED", exitCode: 4 });
		expect(closedCount).toBe(3);

		closedCount = 0;
		await expect(
			captureBrowserTraffic("https://example.com", {
				loader: makeFakeLoader("auth"),
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({ code: "AUTH_REQUIRED", exitCode: 4 });
		expect(closedCount).toBe(3);

		closedCount = 0;
		const captured = await captureBrowserTraffic("https://example.com", {
			loader: makeFakeLoader("clean"),
			lookupFn: publicLookup,
		});
		expect(closedCount).toBe(3);
		expect(captured.exchanges).toHaveLength(1);
		expect(captured.exchanges[0]?.requestHeaders.authorization).toBe(
			"[REDACTED]",
		);
		expect(JSON.stringify(captured)).not.toContain("raw_browser_secret_token");
	});

	it("learns a schema-valid secret-free GraftSpec from HAR and persists atomically to SpecStore", () => {
		const entries = [101, 202, 303].map((id) => ({
			request: {
				method: "GET",
				url: `https://api.example.com/v1/users/${id}?include=profile`,
				headers: [
					{ name: "X-API-Key", value: "sk-1234567890abcdef1234567890" },
				],
			},
			response: {
				status: 200,
				headers: [{ name: "content-type", value: "application/json" }],
				content: {
					text: JSON.stringify({
						data: { id: String(id), name: `User ${id}`, role: "member" },
					}),
					mimeType: "application/json",
				},
			},
		}));

		const stateRoot = makeTempDir("apigraft-learn-state-");
		const store = new SpecStore(stateRoot);
		const spec = learnFromHar(
			JSON.stringify({ log: { version: "1.2", entries } }),
			{
				specId: "users-learned",
				persist: true,
				store,
			},
		);

		expect(() => GraftSpecSchema.parse(spec)).not.toThrow();
		expect(() => assertNoSecretsInSpec(spec)).not.toThrow();
		expect(spec.revision).toBe(1);
		expect(spec.source.kind).toBe("har-capture");
		expect(spec.auth.kind).toBe("api-key");
		expect(spec.operations).toHaveLength(1);
		expect(spec.operations[0]?.pathTemplate).toBe("/v1/users/{param1}");
		expect(store.load("users-learned").revision).toBe(1);
	});

	it("filters aborted HAR status 0, keeps query asset names, handles mixed status buckets, and enforces XHR/redirect guards", async () => {
		const rawHar = JSON.stringify({
			log: {
				version: "1.2",
				entries: [
					{
						request: {
							method: "GET",
							url: "https://api.example.com/v1/aborted",
							headers: [],
						},
						response: { status: 0, headers: [], content: { text: "" } },
					},
					{
						request: {
							method: "GET",
							url: "https://api.example.com/v1/search?file=avatar.png",
							headers: [],
						},
						response: {
							status: 200,
							headers: [{ name: "content-type", value: "application/json" }],
							content: { text: '{"ok":true}', mimeType: "application/json" },
						},
					},
				],
			},
		});
		const parsed = parseHar(rawHar);
		expect(parsed.exchanges).toHaveLength(1);
		expect(parsed.exchanges[0]?.queryParams.file).toBe("avatar.png");

		const mixedOps = clusterExchangesToOperations([
			makeExchange(
				"https://api.example.com/v1/orders/1",
				{ id: 1 },
				{ responseStatus: 200 },
			),
			makeExchange(
				"https://api.example.com/v1/orders/2",
				{ id: 2 },
				{ responseStatus: 200 },
			),
			makeExchange(
				"https://api.example.com/v1/orders/3",
				{ error: "not found" },
				{ responseStatus: 404 },
			),
		]);
		expect(mixedOps).toHaveLength(1);
		expect(mixedOps[0]?.opId).toBe("get_order");

		const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
		const makeEdgeLoader = (
			mode: "xhr-auth" | "redirect-ssrf" | "cdp-ok",
		): BrowserLoader => {
			return async () => {
				const makeBrowser = () => ({
					newContext: async () => ({
						newPage: async () => {
							const handlers: Record<
								string,
								Array<(res: BrowserNetworkResponseLike) => void>
							> = {};
							let routeHandler:
								| ((route: BrowserRouteLike) => Promise<void> | void)
								| undefined;
							return {
								on: (
									event: "response",
									cb: (res: BrowserNetworkResponseLike) => void,
								) => {
									handlers[event] = handlers[event] ?? [];
									handlers[event].push(cb);
								},
								route: async (
									_pat: string,
									handler: (route: BrowserRouteLike) => Promise<void> | void,
								) => {
									routeHandler = handler;
								},
								goto: async (targetUrl: string) => {
									if (mode === "redirect-ssrf" && routeHandler) {
										let aborted = false;
										await routeHandler({
											request: () => ({
												url: () => "http://127.0.0.1:9000/secret",
											}),
											continue: async () => {},
											abort: async () => {
												aborted = true;
											},
										});
										expect(aborted).toBe(true);
									}
									for (const cb of handlers.response ?? []) {
										if (mode === "xhr-auth") {
											cb({
												status: () => 401,
												url: () => "https://example.com/api/private",
												headers: () => ({ "www-authenticate": "Bearer" }),
												request: () => ({
													method: () => "GET",
													headers: () => ({}),
													postData: () => null,
												}),
												text: async () => '{"error":"unauthorized"}',
											});
										} else if (mode === "cdp-ok") {
											cb({
												status: () => 200,
												url: () => "https://example.com/api/feed?limit=5",
												headers: () => ({ "content-type": "application/json" }),
												request: () => ({
													method: () => "GET",
													headers: () => ({}),
													postData: () => null,
												}),
												text: async () => '{"items":[{"id":1}]}',
											});
										}
									}
									return {
										status: () => 200,
										url: () => targetUrl,
										headers: () => ({ "content-type": "text/html" }),
										text: async () => "<html><body>Shell</body></html>",
									};
								},
								close: async () => {},
							};
						},
						close: async () => {},
					}),
					contexts: () => [],
					close: async () => {},
				});
				return {
					chromium: {
						launch: async () => makeBrowser(),
						connectOverCDP: async () => makeBrowser(),
					},
				};
			};
		};

		await expect(
			captureBrowserTraffic("https://example.com", {
				loader: makeEdgeLoader("xhr-auth"),
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({ code: "AUTH_REQUIRED" });

		await expect(
			captureBrowserTraffic("https://example.com", {
				loader: makeEdgeLoader("redirect-ssrf"),
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({ code: "SSRF_BLOCKED" });

		const cdpSpec = await captureAndLearn("https://example.com", {
			specId: "cdp-learned",
			cdpUrl: "http://127.0.0.1:9222",
			loader: makeEdgeLoader("cdp-ok"),
			lookupFn: publicLookup,
		});
		expect(cdpSpec.source.kind).toBe("web-learn");
		expect(cdpSpec.operations).toHaveLength(1);
	});

	it("parameterizes single-sample ID-like path segments and derives semantic opIds from full normalized paths", () => {
		const singleHar = JSON.stringify({
			log: {
				version: "1.2",
				entries: [
					{
						request: {
							method: "POST",
							url: "https://mail.example.com/api/generate-email",
							headers: [],
						},
						response: {
							status: 200,
							headers: [{ name: "content-type", value: "application/json" }],
							content: {
								text: '{"email":"alice@example.com"}',
								mimeType: "application/json",
							},
						},
					},
					{
						request: {
							method: "POST",
							url: "https://mail.example.com/api/message-list",
							headers: [],
						},
						response: {
							status: 200,
							headers: [{ name: "content-type", value: "application/json" }],
							content: {
								text: '{"messages":[{"id":"1"}]}',
								mimeType: "application/json",
							},
						},
					},
					{
						request: {
							method: "GET",
							url: "https://mail.example.com/api/message/MTkwZjM4YzItM2E0",
							headers: [],
						},
						response: {
							status: 200,
							headers: [{ name: "content-type", value: "application/json" }],
							content: {
								text: '{"id":"MTkwZjM4YzItM2E0","subject":"Hello"}',
								mimeType: "application/json",
							},
						},
					},
				],
			},
		});

		const spec = learnFromHar(singleHar, { specId: "mail-single" });
		expect(spec.operations).toHaveLength(3);

		const genOp = spec.operations.find(
			(o) => o.pathTemplate === "/api/generate-email",
		);
		expect(genOp).toMatchObject({
			pathTemplate: "/api/generate-email",
			params: [],
			opId: "generate_email",
			resource: "email",
		});

		const listOp = spec.operations.find(
			(o) => o.pathTemplate === "/api/message-list",
		);
		expect(listOp).toMatchObject({
			pathTemplate: "/api/message-list",
			params: [],
			opId: "list_messages",
			resource: "message",
		});

		const getOp = spec.operations.find(
			(o) => o.pathTemplate === "/api/message/{id}",
		);
		expect(getOp).toMatchObject({
			pathTemplate: "/api/message/{id}",
			opId: "get_message",
			resource: "message",
			params: [
				expect.objectContaining({
					name: "id",
					location: "path",
					required: true,
					schema: { type: "string" },
				}),
			],
		});
		expect(getOp?.examples[0]?.args).toEqual({ id: "MTkwZjM4YzItM2E0" });

		// Edge cases: UUID, 24-char ObjectId, multi-integer path, and lowercase kebab-case slug preservation
		const edgeOps = clusterExchangesToOperations([
			makeExchange(
				"https://api.example.com/api/items/550e8400-e29b-41d4-a716-446655440000",
				{ ok: true },
			),
			makeExchange(
				"https://api.example.com/api/docs/507f1f77bcf86cd799439011",
				{ ok: true },
			),
			makeExchange("https://api.example.com/api/users/42/posts/99", {
				ok: true,
			}),
			makeExchange("https://api.example.com/api/user-profile-settings", {
				ok: true,
			}),
		]);

		const uuidOp = edgeOps.find((o) => o.pathTemplate === "/api/items/{id}");
		expect(uuidOp).toMatchObject({
			opId: "get_item",
			resource: "item",
			params: [
				expect.objectContaining({
					name: "id",
					location: "path",
					required: true,
					schema: { type: "string" },
				}),
			],
		});

		const objectIdOp = edgeOps.find((o) => o.pathTemplate === "/api/docs/{id}");
		expect(objectIdOp).toMatchObject({
			opId: "get_doc",
			resource: "doc",
			params: [
				expect.objectContaining({
					name: "id",
					location: "path",
					required: true,
					schema: { type: "string" },
				}),
			],
		});

		const multiIntOp = edgeOps.find(
			(o) => o.pathTemplate === "/api/users/{id}/posts/{id2}",
		);
		expect(multiIntOp).toMatchObject({
			opId: "get_user_post",
			params: [
				expect.objectContaining({
					name: "id",
					location: "path",
					required: true,
					schema: { type: "integer" },
				}),
				expect.objectContaining({
					name: "id2",
					location: "path",
					required: true,
					schema: { type: "integer" },
				}),
			],
		});

		const slugOp = edgeOps.find(
			(o) => o.pathTemplate === "/api/user-profile-settings",
		);
		expect(slugOp).toBeDefined();
		expect(slugOp?.params).toEqual([]);

		// Regression tests for review findings #1–#6:
		// 1. Dotted single-segment path & deep >64-char path produce schema-valid opIds
		const dottedAndDeep = clusterExchangesToOperations([
			makeExchange("https://api.example.com/api/get-items.json", { ok: true }),
			makeExchange(
				"https://api.example.com/api/organization/department/workspace/environment/deployment/configuration",
				{ ok: true },
			),
		]);
		for (const op of dottedAndDeep) {
			expect(op.opId).toMatch(/^[a-zA-Z][a-zA-Z0-9_]{1,63}$/);
		}
		const learnedDotted = learnOperationFromExamples([
			makeExchange("https://api.example.com/api/get-items.json", { ok: true }),
			makeExchange("https://api.example.com/api/get-items.json", { ok: true }),
			makeExchange("https://api.example.com/api/get-items.json", { ok: true }),
		]);
		expect(learnedDotted.opId).toMatch(/^[a-zA-Z][a-zA-Z0-9_]{1,63}$/);

		// 2. Unsafe integer (> Number.MAX_SAFE_INTEGER) stays string and unrounded
		const snowflakeOps = clusterExchangesToOperations([
			makeExchange("https://api.example.com/api/tweets/1234567890123456789", {
				ok: true,
			}),
		]);
		expect(snowflakeOps[0]).toMatchObject({
			pathTemplate: "/api/tweets/{id}",
			params: [
				expect.objectContaining({
					name: "id",
					location: "path",
					required: true,
					schema: { type: "string" },
				}),
			],
		});
		expect(snowflakeOps[0]?.examples[0]?.args).toEqual({
			id: "1234567890123456789",
		});

		// 3. Trailing/interior version segment is preserved in opId
		const versionedOps = clusterExchangesToOperations([
			makeExchange("https://api.example.com/api/schema/v2", { ok: true }),
		]);
		expect(versionedOps[0]?.opId).toBe("list_schema_v2");

		// 4. Repeated identical IDs across >= 3 exchanges still parameterize
		const repeatedIdOps = clusterExchangesToOperations([
			makeExchange("https://api.example.com/api/users/42", { id: 42 }),
			makeExchange("https://api.example.com/api/users/42", { id: 42 }),
			makeExchange("https://api.example.com/api/users/42", { id: 42 }),
		]);
		expect(repeatedIdOps[0]).toMatchObject({
			pathTemplate: "/api/users/{param1}",
			opId: "get_user",
			resource: "user",
		});

		// 5. Lowercase digit-bearing kebab-case slug stays static
		const digitSlugOps = clusterExchangesToOperations([
			makeExchange("https://api.example.com/api/migrate-v1-to-v2-3", {
				ok: true,
			}),
		]);
		expect(digitSlugOps[0]?.pathTemplate).toBe("/api/migrate-v1-to-v2-3");
		expect(digitSlugOps[0]?.params).toEqual([]);
	});

	it("maps missing playwright-core/browser binaries to PLAYWRIGHT_BROWSER_MISSING and falls back through msedge then chrome", async () => {
		const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
		const makeOkBrowser = () => ({
			newContext: async () => ({
				newPage: async () => ({
					on: () => {},
					goto: async (targetUrl: string) => ({
						status: () => 200,
						url: () => targetUrl,
						headers: () => ({ "content-type": "text/html" }),
						text: async () => "<html><body>OK</body></html>",
					}),
					close: async () => {},
				}),
				close: async () => {},
			}),
			close: async () => {},
		});

		// 1. Missing playwright-core package (preserves cause)
		const missingPkgErr = Object.assign(
			new Error("Cannot find package 'playwright-core'"),
			{ code: "ERR_MODULE_NOT_FOUND" },
		);
		const missingPkgLoader: BrowserLoader = async () => {
			throw missingPkgErr;
		};
		await expect(
			captureBrowserTraffic("https://example.com", {
				loader: missingPkgLoader,
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({
			code: "PLAYWRIGHT_BROWSER_MISSING",
			exitCode: 1,
			retryable: false,
			cause: missingPkgErr,
			nextStep: expect.stringMatching(/playwright-core|playwright install/i),
		});

		// 1b. Missing transitive dependency inside playwright-core is NOT misclassified
		const transitiveErr = Object.assign(
			new Error(
				"Cannot find package 'missing-subdep' imported from /node_modules/playwright-core/index.mjs",
			),
			{ code: "ERR_MODULE_NOT_FOUND" },
		);
		await expect(
			captureBrowserTraffic("https://example.com", {
				loader: async () => {
					throw transitiveErr;
				},
				lookupFn: publicLookup,
			}),
		).rejects.toBe(transitiveErr);

		// 2. Default Chromium missing -> falls back to msedge
		const msedgeCalls: Array<{ headless?: boolean; channel?: string }> = [];
		const msedgeFallbackLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async (opts = {}) => {
					msedgeCalls.push(opts);
					if (!opts.channel) {
						throw new Error("Executable doesn't exist at /tmp/chromium");
					}
					return makeOkBrowser();
				},
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});
		const msedgeRes = await captureBrowserTraffic("https://example.com", {
			loader: msedgeFallbackLoader,
			lookupFn: publicLookup,
		});
		expect(msedgeRes.baseUrl).toBe("https://example.com");
		expect(msedgeCalls).toEqual([
			{ headless: true },
			{ headless: true, channel: "msedge" },
		]);

		// 3. Default + msedge missing -> falls back to chrome
		const chromeCalls: Array<{ headless?: boolean; channel?: string }> = [];
		const chromeFallbackLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async (opts = {}) => {
					chromeCalls.push(opts);
					if (!opts.channel) {
						throw new Error("Executable doesn't exist at /tmp/chromium");
					}
					if (opts.channel === "msedge") {
						throw new Error("Chromium distribution 'msedge' is not found");
					}
					return makeOkBrowser();
				},
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});
		const chromeRes = await captureBrowserTraffic("https://example.com", {
			loader: chromeFallbackLoader,
			lookupFn: publicLookup,
		});
		expect(chromeRes.baseUrl).toBe("https://example.com");
		expect(chromeCalls).toEqual([
			{ headless: true },
			{ headless: true, channel: "msedge" },
			{ headless: true, channel: "chrome" },
		]);

		// 4. Default + msedge + chrome all missing -> PLAYWRIGHT_BROWSER_MISSING with cause & next steps
		const primaryMissingErr = new Error(
			"Executable doesn't exist at /tmp/chromium",
		);
		const allMissingLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async (opts = {}) => {
					if (!opts.channel) {
						throw primaryMissingErr;
					}
					throw new Error(
						`Chromium distribution '${opts.channel}' is not found`,
					);
				},
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});
		await expect(
			captureBrowserTraffic("https://example.com", {
				loader: allMissingLoader,
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({
			code: "PLAYWRIGHT_BROWSER_MISSING",
			exitCode: 1,
			retryable: false,
			cause: primaryMissingErr,
			nextStep: expect.stringMatching(
				/npx playwright install chromium[\s\S]*--channel[\s\S]*--cdp/i,
			),
		});

		// 5. Explicit channel missing -> no fallback, preserves cause
		const explicitCalls: Array<{ headless?: boolean; channel?: string }> = [];
		const explicitMissingErr = new Error(
			"Chromium distribution 'chrome' is not found",
		);
		const explicitMissingLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async (opts = {}) => {
					explicitCalls.push(opts);
					throw explicitMissingErr;
				},
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});
		await expect(
			captureBrowserTraffic("https://example.com", {
				channel: "chrome",
				loader: explicitMissingLoader,
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({
			code: "PLAYWRIGHT_BROWSER_MISSING",
			exitCode: 1,
			retryable: false,
			cause: explicitMissingErr,
		});
		expect(explicitCalls).toEqual([{ headless: true, channel: "chrome" }]);

		// 5b. Whitespace-only explicit channel on library call -> VALIDATION_ERROR
		await expect(
			captureBrowserTraffic("https://example.com", {
				channel: "   ",
				loader: explicitMissingLoader,
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({
			code: "VALIDATION_ERROR",
			exitCode: 2,
		});

		// 6. Non-missing-browser launch error -> rethrows unchanged without fallback
		const sandboxCalls: Array<{ headless?: boolean; channel?: string }> = [];
		const sandboxError = new Error("Sandbox permission denied");
		const sandboxFailLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async (opts = {}) => {
					sandboxCalls.push(opts);
					throw sandboxError;
				},
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});
		await expect(
			captureBrowserTraffic("https://example.com", {
				loader: sandboxFailLoader,
				lookupFn: publicLookup,
			}),
		).rejects.toBe(sandboxError);
		expect(sandboxCalls).toEqual([{ headless: true }]);

		// 7. connectOverCDP error propagates unchanged
		const cdpErr = new Error("connect ECONNREFUSED 127.0.0.1:9222");
		const cdpFailLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async () => {
					throw new Error("should not call launch");
				},
				connectOverCDP: async () => {
					throw cdpErr;
				},
			},
		});
		await expect(
			captureBrowserTraffic("https://example.com", {
				cdpUrl: "http://127.0.0.1:9222",
				loader: cdpFailLoader,
				lookupFn: publicLookup,
			}),
		).rejects.toBe(cdpErr);
	});

	it("keeps digit-bearing lowercase snake_case static slugs static (B-010) and prevents path/query param collisions (B-011)", () => {
		// B-010: digit-bearing lowercase snake_case slugs stay static
		const snakeOps = clusterExchangesToOperations([
			makeExchange("https://api.example.com/api/export_v2_report", {
				ok: true,
			}),
			makeExchange("https://api.example.com/api/export_v1_to_v2_3", {
				ok: true,
			}),
			makeExchange(
				"https://api.example.com/api/items/550e8400-e29b-41d4-a716-446655440000",
				{ ok: true },
			),
		]);
		const snake1 = snakeOps.find(
			(o) => o.pathTemplate === "/api/export_v2_report",
		);
		const snake2 = snakeOps.find(
			(o) => o.pathTemplate === "/api/export_v1_to_v2_3",
		);
		const uuidOp = snakeOps.find((o) => o.pathTemplate === "/api/items/{id}");
		expect(snake1?.params).toEqual([]);
		expect(snake2?.params).toEqual([]);
		expect(uuidOp?.params).toHaveLength(1);

		// B-011: single-example path/query collision guard
		const singleCollision = clusterExchangesToOperations([
			makeExchange(
				"https://api.example.com/api/items/42?id=foo&limit=10",
				{ id: 42 },
				{ queryParams: { id: "foo", limit: "10" } },
			),
		]);
		expect(singleCollision[0]?.pathTemplate).toBe("/api/items/{id}");
		expect(singleCollision[0]?.params.filter((p) => p.name === "id")).toEqual([
			expect.objectContaining({
				name: "id",
				location: "path",
				required: true,
			}),
		]);
		expect(
			singleCollision[0]?.params.filter((p) => p.name === "limit"),
		).toEqual([
			expect.objectContaining({
				name: "limit",
				location: "query",
			}),
		]);
		expect(singleCollision[0]?.examples[0]?.args).toEqual({
			id: 42,
			limit: "10",
		});

		// B-011: multi-example path/query collision guard
		const learnedCollision = learnOperationFromExamples([
			makeExchange(
				"https://api.example.com/api/items/101?param1=foo&limit=10",
				{ id: "101" },
				{ queryParams: { param1: "foo", limit: "10" } },
			),
			makeExchange(
				"https://api.example.com/api/items/202?param1=bar&limit=20",
				{ id: "202" },
				{ queryParams: { param1: "bar", limit: "20" } },
			),
			makeExchange(
				"https://api.example.com/api/items/303?param1=baz&limit=30",
				{ id: "303" },
				{ queryParams: { param1: "baz", limit: "30" } },
			),
		]);
		expect(learnedCollision.pathTemplate).toBe("/api/items/{param1}");
		expect(learnedCollision.params.filter((p) => p.name === "param1")).toEqual([
			expect.objectContaining({
				name: "param1",
				location: "path",
				required: true,
			}),
		]);
		expect(learnedCollision.params.filter((p) => p.name === "limit")).toEqual([
			expect.objectContaining({
				name: "limit",
				location: "query",
			}),
		]);
		expect(learnedCollision.examples[0]?.args.param1).toBe("101");
		expect(learnedCollision.examples[0]?.args.limit).toBe("10");
	});

	it("emits redacted observational warnings for signing headers, rotating headers, and GraphQL persisted queries", () => {
		const rawSig = "hmac-sig-9f8e7d6c5b4a3210abcdef1234567890";
		const rawHash =
			"a1b2c3d4e5f60718293a4b5c6d7e8f9011223344556677889900aabbccddeeff";
		const rawRot1 = "Xk9mP2qR7tV4wZ8bN1cF5hJ3kL6nQ0sU";
		const rawRot2 = "Ab3Cd5Ef7Gh9Ij1Kl3Mn5Op7Qr9St1Uv";

		const ops = clusterExchangesToOperations([
			makeExchange(
				"https://api.example.com/graphql",
				{ data: { ok: true } },
				{
					method: "POST",
					requestHeaders: {
						"x-signature": rawSig,
						"x-hmac-sha256": rawSig,
						"x-hub-signature-256": rawSig,
						"x-nonce": "nonce-111",
						"x-timestamp": "1730000000",
						"x-amz-signature": "amz-secret-sig-111",
						"x-csrf-token": "csrf-secret-111",
						"x-client-proof": rawRot1,
						"x-static-header": "fixed-value-1234567890abcdef",
					},
					requestBody: {
						extensions: {
							persistedQuery: {
								sha256Hash: rawHash,
							},
						},
					},
				},
			),
			makeExchange(
				"https://api.example.com/graphql",
				{ data: { ok: true } },
				{
					method: "POST",
					requestHeaders: {
						"x-signature": rawSig,
						"x-client-proof": rawRot2,
						"x-static-header": "fixed-value-1234567890abcdef",
					},
					queryParams: {
						extensions: JSON.stringify({
							persistedQuery: { sha256Hash: rawHash },
						}),
					},
				},
			),
		]);

		expect(ops).toHaveLength(1);
		const warnings = ops[0]?.warnings ?? [];
		expect(warnings.length).toBeGreaterThanOrEqual(4);
		expect(warnings.length).toBeLessThanOrEqual(10);
		const joined = warnings.join("\n");
		expect(joined).toMatch(/x-signature/i);
		expect(joined).toMatch(/x-client-proof/i);
		expect(joined).toMatch(/persistedQuery|sha256Hash/i);
		expect(joined).not.toMatch(/x-static-header/i);
		// Zero raw secret/token values leaked into warnings
		expect(joined).not.toContain(rawSig);
		expect(joined).not.toContain(rawHash);
		expect(joined).not.toContain(rawRot1);
		expect(joined).not.toContain(rawRot2);
		expect(joined).not.toContain("amz-secret-sig-111");
		expect(joined).not.toContain("csrf-secret-111");

		// Capped at <= 10 warnings even with >10 signing headers
		const manyHeaders: Record<string, string> = {};
		for (let i = 0; i < 14; i++) {
			manyHeaders[`x-hmac-key-${i}`] = `secret-hmac-val-${i}`;
		}
		const cappedOps = clusterExchangesToOperations([
			makeExchange(
				"https://api.example.com/api/signed",
				{ ok: true },
				{ requestHeaders: manyHeaders },
			),
		]);
		expect(cappedOps[0]?.warnings?.length).toBe(10);
	});

	it("validates channel before cdpUrl (B-012) and captures page metadata plus passive modelContext tools", async () => {
		const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
		let cdpCalled = false;
		const cdpSpyLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async () => {
					throw new Error("should not call launch");
				},
				connectOverCDP: async () => {
					cdpCalled = true;
					throw new Error("should not call connectOverCDP");
				},
			},
		});

		await expect(
			captureBrowserTraffic("https://example.com", {
				cdpUrl: "http://127.0.0.1:9222",
				channel: "   ",
				loader: cdpSpyLoader,
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({
			code: "VALIDATION_ERROR",
			exitCode: 2,
		});
		expect(cdpCalled).toBe(false);

		const prevDocument = (globalThis as Record<string, unknown>).document;
		const htmlPage =
			'<html><head><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"ok":true}}}</script></head><body>Hi</body></html>';
		const metaLoader: BrowserLoader = async () => ({
			chromium: {
				launch: async () => ({
					newContext: async () => ({
						newPage: async () => ({
							on: () => {},
							goto: async (targetUrl: string) => ({
								status: () => 200,
								url: () => `${targetUrl}?token=super_secret_url_token`,
								headers: () => ({
									"content-type": "text/html; charset=utf-8",
									"set-cookie": "session=supersecretcookie",
								}),
								text: async () => htmlPage,
							}),
							evaluate: async <T>(pageFn: () => T | Promise<T>) =>
								await pageFn(),
							close: async () => {},
						}),
						close: async () => {},
					}),
					close: async () => {},
				}),
				connectOverCDP: async () => {
					throw new Error("unused");
				},
			},
		});

		(globalThis as Record<string, unknown>).document = {
			modelContext: {
				listTools: async () => [
					{
						name: "search_docs",
						description: "Search docs with Bearer sk-1234567890abcdef12345",
					},
				],
			},
		};
		try {
			const captured = await captureBrowserTraffic("https://example.com/docs", {
				loader: metaLoader,
				lookupFn: publicLookup,
			});
			expect(captured.pageStatus).toBe(200);
			expect(captured.pageUrl).toBe(
				"https://example.com/docs?token=%5BREDACTED%5D",
			);
			expect(captured.pageBody).toBe(htmlPage);
			expect(captured.pageHeaders?.["set-cookie"]).toBe("[REDACTED]");
			expect(captured.modelContextTools).toEqual([
				{
					name: "search_docs",
					description: "Search docs with Bearer [REDACTED]",
				},
			]);
			expect(JSON.stringify(captured)).not.toContain("supersecretcookie");
			expect(JSON.stringify(captured)).not.toContain("super_secret_url_token");
			expect(JSON.stringify(captured)).not.toContain(
				"sk-1234567890abcdef12345",
			);
		} finally {
			if (prevDocument === undefined) {
				delete (globalThis as Record<string, unknown>).document;
			} else {
				(globalThis as Record<string, unknown>).document = prevDocument;
			}
		}
	});

	it("falls back to deterministic HTML extraction when captureBrowserTraffic sees zero XHR exchanges", async () => {
		const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];
		const makeHtmlOnlyLoader =
			(bodyHtml: string, withModelCtx: boolean): BrowserLoader =>
			async () => ({
				chromium: {
					launch: async () => ({
						newContext: async () => ({
							newPage: async () => ({
								on: () => {},
								goto: async (targetUrl: string) => ({
									status: () => 200,
									url: () => targetUrl,
									headers: () => ({
										"content-type": "text/html; charset=utf-8",
									}),
									text: async () => bodyHtml,
								}),
								evaluate: async <T>() =>
									(withModelCtx
										? [
												{
													name: "lookup_price",
													description: "Lookup plan price",
												},
											]
										: []) as unknown as T,
								close: async () => {},
							}),
							close: async () => {},
						}),
						close: async () => {},
					}),
					connectOverCDP: async () => {
						throw new Error("unused");
					},
				},
			});

		const ssrHtml =
			'<!doctype html><html><head><script id="__NEXT_DATA__" type="application/json">{"props":{"pageProps":{"items":[{"id":1,"name":"Plan A"}]}}}</script></head><body>Hi</body></html>';
		const fallbackSpec = await captureAndLearn("https://example.com/pricing", {
			specId: "zero-xhr-html",
			loader: makeHtmlOnlyLoader(ssrHtml, true),
			lookupFn: publicLookup,
		});
		expect(() => GraftSpecSchema.parse(fallbackSpec)).not.toThrow();
		expect(fallbackSpec.source.kind).toBe("html-extract");
		expect(fallbackSpec.operations[0]?.extraction.htmlSource).toEqual({
			kind: "next-data",
			selectorIndex: 0,
		});
		expect(fallbackSpec.operations[0]?.warnings?.join(" ")).toMatch(
			/modelContext|lookup_price/i,
		);

		await expect(
			captureAndLearn("https://example.com/plain", {
				specId: "zero-xhr-empty",
				loader: makeHtmlOnlyLoader(
					"<html><body><p>No structured data here.</p></body></html>",
					false,
				),
				lookupFn: publicLookup,
			}),
		).rejects.toMatchObject({ code: "VALIDATION_ERROR", exitCode: 2 });
	});
});
