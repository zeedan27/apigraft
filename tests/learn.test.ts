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
});
