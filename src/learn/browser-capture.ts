import { lookup } from "node:dns/promises";
import { isIP } from "node:net";
import { ApigraftError } from "../contracts/envelopes.js";
import type { AuthPolicy, OperationSpec } from "../contracts/graft-spec.js";
import { redactString, redactValue } from "../security/redaction.js";
import { type DnsLookupFn, isBlockedIp } from "../security/ssrf.js";
import {
	computeShapeHash,
	detectXssiPrefix,
	inferAuthPolicyFromHeaders,
	type NormalizedExchange,
	redactHeaderMap,
	sanitizeUrlAndQuery,
} from "./har.js";

export interface BrowserPageResponseLike {
	status(): number;
	url(): string;
	headers(): Record<string, string>;
	text(): Promise<string>;
}

export interface BrowserNetworkResponseLike {
	status(): number;
	url(): string;
	headers(): Record<string, string>;
	request(): {
		method(): string;
		headers(): Record<string, string>;
		postData(): string | null;
	};
	text(): Promise<string>;
}

export interface BrowserRouteLike {
	request(): { url(): string };
	continue(): Promise<void>;
	abort(errorCode?: string): Promise<void>;
}

export interface BrowserPageLike {
	on(event: "response", cb: (res: BrowserNetworkResponseLike) => void): void;
	route?(
		url: string,
		handler: (route: BrowserRouteLike) => Promise<void> | void,
	): Promise<void>;
	goto(
		url: string,
		options?: {
			waitUntil?: "load" | "domcontentloaded" | "networkidle";
			timeout?: number;
		},
	): Promise<BrowserPageResponseLike | null>;
	waitForTimeout?(ms: number): Promise<void>;
	evaluate?<T>(pageFunction: () => T | Promise<T>): Promise<T>;
	close(): Promise<void>;
}

export interface BrowserContextLike {
	newPage(): Promise<BrowserPageLike>;
	close(): Promise<void>;
}

export interface BrowserInstanceLike {
	newContext(): Promise<BrowserContextLike>;
	contexts?(): BrowserContextLike[];
	close(): Promise<void>;
}

export interface PlaywrightLike {
	chromium: {
		launch(options?: {
			headless?: boolean;
			channel?: string;
		}): Promise<BrowserInstanceLike>;
		connectOverCDP(endpointUrl: string): Promise<BrowserInstanceLike>;
	};
}

export type BrowserLoader = () => Promise<PlaywrightLike>;

export interface CaptureBrowserOptions {
	cdpUrl?: string;
	channel?: string;
	allowLocal?: boolean;
	timeoutMs?: number;
	settleMs?: number;
	lookupFn?: DnsLookupFn;
	loader?: BrowserLoader;
}

export interface ObservedModelContextTool {
	name: string;
	description?: string;
}

export interface BrowserCaptureResult {
	exchanges: NormalizedExchange[];
	authPolicy: AuthPolicy;
	baseUrl: string;
	pageBody?: string;
	pageStatus?: number;
	pageHeaders?: Record<string, string>;
	pageUrl?: string;
	modelContextTools?: ObservedModelContextTool[];
}

const MAX_CAPTURED_PAGE_BODY_CHARS = 10 * 1024 * 1024;
const MAX_MODEL_CONTEXT_TOOLS = 50;
const MAX_MODEL_CONTEXT_DESC_CHARS = 200;

function sanitizeObservedModelContextTools(
	raw: unknown,
): ObservedModelContextTool[] {
	if (!Array.isArray(raw)) {
		return [];
	}
	const out: ObservedModelContextTool[] = [];
	for (const item of raw) {
		if (out.length >= MAX_MODEL_CONTEXT_TOOLS) {
			break;
		}
		if (!item || typeof item !== "object" || Array.isArray(item)) {
			continue;
		}
		const rec = item as Record<string, unknown>;
		if (typeof rec.name !== "string" || !rec.name.trim()) {
			continue;
		}
		const name = redactString(rec.name.trim()).slice(0, 80);
		if (typeof rec.description === "string" && rec.description.trim()) {
			out.push({
				name,
				description: redactString(rec.description.trim()).slice(
					0,
					MAX_MODEL_CONTEXT_DESC_CHARS,
				),
			});
		} else {
			out.push({ name });
		}
	}
	return out;
}

const CHALLENGE_BODY_PATTERNS: RegExp[] = [
	/cf-turnstile/i,
	/challenges\.cloudflare\.com/i,
	/just a moment\.\.\./i,
	/g-recaptcha/i,
	/h-captcha/i,
	/verify you are human/i,
];

/**
 * Inspects an HTTP response + body for anti-bot challenges or login walls.
 * Never attempts to solve or bypass challenges; returns the hard-stop error code.
 */
export function detectChallengeOrAuthWall(input: {
	status: number;
	url: string;
	headers: Record<string, string>;
	bodyText: string;
}): "CHALLENGE_BLOCKED" | "AUTH_REQUIRED" | null {
	const normalizedHeaders: Record<string, string> = {};
	for (const [k, v] of Object.entries(input.headers)) {
		normalizedHeaders[k.toLowerCase()] = v;
	}

	if (normalizedHeaders["cf-mitigated"]?.toLowerCase().includes("challenge")) {
		return "CHALLENGE_BLOCKED";
	}
	for (const pattern of CHALLENGE_BODY_PATTERNS) {
		if (pattern.test(input.bodyText)) {
			return "CHALLENGE_BLOCKED";
		}
	}

	if (input.status === 401 || normalizedHeaders["www-authenticate"]) {
		return "AUTH_REQUIRED";
	}
	try {
		const path = new URL(input.url).pathname.toLowerCase();
		if (
			/(?:^|\/)(?:login|signin|sign-in|sso|oauth\/authorize)(?:\/|$)/.test(path)
		) {
			return "AUTH_REQUIRED";
		}
	} catch {
		// Ignore malformed URL during wall check
	}

	return null;
}

async function validateBrowserTargetUrl(
	rawUrl: string,
	allowLocal: boolean,
	lookupFn: DnsLookupFn,
): Promise<URL> {
	let parsed: URL;
	try {
		parsed = new URL(rawUrl);
	} catch (error) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid capture URL: ${rawUrl}`,
			false,
			"Provide a valid http:// or https:// URL.",
			{ cause: error },
		);
	}
	if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
		throw new ApigraftError(
			"SSRF_BLOCKED",
			`Unsupported URL protocol '${parsed.protocol}'.`,
			false,
			"Only http: and https: URLs are permitted.",
		);
	}
	const host = parsed.hostname.replace(/^\[|\]$/g, "");
	if (isIP(host) !== 0) {
		if (!allowLocal && isBlockedIp(host)) {
			throw new ApigraftError(
				"SSRF_BLOCKED",
				`Target IP '${host}' is in a blocked private/loopback/metadata range.`,
				false,
				"Pass --allow-local explicitly if capturing a local service.",
			);
		}
		return parsed;
	}

	const resolved = await lookupFn(host);
	if (!allowLocal) {
		for (const entry of resolved) {
			if (isBlockedIp(entry.address)) {
				throw new ApigraftError(
					"SSRF_BLOCKED",
					`Hostname '${host}' resolved to blocked IP '${entry.address}'.`,
					false,
					"Pass --allow-local explicitly if capturing a local service.",
				);
			}
		}
	}
	return parsed;
}

const FALLBACK_BROWSER_CHANNELS = ["msedge", "chrome"] as const;

const MISSING_BINARY_PATTERNS: RegExp[] = [
	/executable doesn't exist/i,
	/chromium distribution ['"][^'"]+['"] is not found/i,
	/please run the following command to download new browsers/i,
	/run ["']npx playwright install/i,
];

function isMissingPlaywrightPackageError(err: unknown): boolean {
	if (!(err instanceof Error)) {
		return false;
	}
	return /Cannot find (?:package|module)\s+['"]playwright-core['"]/i.test(
		err.message,
	);
}

function isMissingBrowserBinaryError(err: unknown): boolean {
	if (!(err instanceof Error)) {
		return false;
	}
	return MISSING_BINARY_PATTERNS.some((pattern) => pattern.test(err.message));
}

async function launchLocalBrowser(
	pw: PlaywrightLike,
	explicitChannel?: string,
): Promise<BrowserInstanceLike> {
	if (explicitChannel !== undefined && !explicitChannel.trim()) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Invalid empty browser channel.",
			false,
			"Pass a non-empty browser channel (e.g. 'msedge' or 'chrome').",
		);
	}
	const trimmedChannel = explicitChannel?.trim();
	if (trimmedChannel) {
		try {
			return await pw.chromium.launch({
				headless: true,
				channel: trimmedChannel,
			});
		} catch (err) {
			if (isMissingBrowserBinaryError(err)) {
				throw new ApigraftError(
					"PLAYWRIGHT_BROWSER_MISSING",
					`Playwright browser channel '${trimmedChannel}' is not installed or unavailable.`,
					false,
					"Run 'npx playwright install chromium', pass '--channel msedge' or '--channel chrome', or attach to a running browser with '--cdp http://127.0.0.1:9222'.",
					{ cause: err },
				);
			}
			throw err;
		}
	}

	let primaryErr: unknown;
	try {
		return await pw.chromium.launch({ headless: true });
	} catch (err) {
		if (!isMissingBrowserBinaryError(err)) {
			throw err;
		}
		primaryErr = err;
	}

	for (const channel of FALLBACK_BROWSER_CHANNELS) {
		try {
			return await pw.chromium.launch({ headless: true, channel });
		} catch (err) {
			if (!isMissingBrowserBinaryError(err)) {
				throw err;
			}
		}
	}

	throw new ApigraftError(
		"PLAYWRIGHT_BROWSER_MISSING",
		"No Playwright Chromium binary or system Edge/Chrome channel is available for headless launch.",
		false,
		"Run 'npx playwright install chromium', pass '--channel msedge' or '--channel chrome', or attach to a running browser with '--cdp http://127.0.0.1:9222'.",
		{ cause: primaryErr },
	);
}

const defaultBrowserLoader: BrowserLoader = async () => {
	const mod = (await import("playwright-core")) as unknown as PlaywrightLike;
	return mod;
};

function isSupportedMethod(method: string): method is OperationSpec["method"] {
	return (
		method === "GET" ||
		method === "POST" ||
		method === "PUT" ||
		method === "PATCH" ||
		method === "DELETE"
	);
}

/**
 * Lazy-loads playwright-core (or connects via --cdp) to record API traffic.
 * Enforces SSRF guard before launch and halts immediately on CHALLENGE_BLOCKED / AUTH_REQUIRED.
 */
export async function captureBrowserTraffic(
	targetUrl: string,
	options: CaptureBrowserOptions = {},
): Promise<BrowserCaptureResult> {
	if (options.channel !== undefined && !options.channel.trim()) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			"Invalid empty browser channel.",
			false,
			"Pass a non-empty browser channel (e.g. 'msedge' or 'chrome').",
		);
	}
	const allowLocal = options.allowLocal ?? false;
	const lookupFn: DnsLookupFn =
		options.lookupFn ?? ((hostname: string) => lookup(hostname, { all: true }));
	const parsedUrl = await validateBrowserTargetUrl(
		targetUrl,
		allowLocal,
		lookupFn,
	);

	const loader = options.loader ?? defaultBrowserLoader;
	let pw: PlaywrightLike;
	try {
		pw = await loader();
	} catch (err) {
		if (isMissingPlaywrightPackageError(err)) {
			throw new ApigraftError(
				"PLAYWRIGHT_BROWSER_MISSING",
				"The optional 'playwright-core' package is not installed.",
				false,
				"Install 'playwright-core' and run 'npx playwright install chromium', pass '--channel msedge' or '--channel chrome', or attach via '--cdp http://127.0.0.1:9222'.",
				{ cause: err },
			);
		}
		throw err;
	}
	const browser = options.cdpUrl
		? await pw.chromium.connectOverCDP(options.cdpUrl)
		: await launchLocalBrowser(pw, options.channel);

	let context: BrowserContextLike | undefined;
	let page: BrowserPageLike | undefined;
	const pendingReads: Promise<void>[] = [];
	const exchanges: NormalizedExchange[] = [];
	const rawHeaderLists: Array<Array<{ name: string; value: string }>> = [];
	let wallError: ApigraftError | undefined;
	let ssrfError: ApigraftError | undefined;

	try {
		context = options.cdpUrl
			? (browser.contexts?.()[0] ?? (await browser.newContext()))
			: await browser.newContext();
		page = await context.newPage();

		if (page.route) {
			await page.route("**/*", async (route) => {
				const reqUrl = route.request().url();
				if (/^https?:\/\//i.test(reqUrl)) {
					try {
						await validateBrowserTargetUrl(reqUrl, allowLocal, lookupFn);
					} catch (err) {
						if (err instanceof ApigraftError && !ssrfError) {
							ssrfError = err;
						}
						await route.abort("blockedbyclient").catch(() => {});
						return;
					}
				}
				await route.continue().catch(() => {});
			});
		}

		page.on("response", (res) => {
			const job = (async () => {
				const headers = res.headers();
				const bodyText = await res.text().catch(() => "");
				const wall = detectChallengeOrAuthWall({
					status: res.status(),
					url: res.url(),
					headers,
					bodyText,
				});
				if (wall === "CHALLENGE_BLOCKED" && !wallError) {
					wallError = new ApigraftError(
						"CHALLENGE_BLOCKED",
						`Anti-bot challenge detected at ${res.url()}.`,
						false,
						"Do not bypass challenges; use an authorized API spec or authenticated user session.",
					);
					return;
				}
				if (wall === "AUTH_REQUIRED" && !wallError) {
					wallError = new ApigraftError(
						"AUTH_REQUIRED",
						`Authentication required at ${res.url()}.`,
						false,
						"Authenticate via 'apigraft vault set' or '--cdp' in a user-logged-in browser.",
					);
					return;
				}
				const contentType = (headers["content-type"] ?? "").toLowerCase();
				if (!contentType.includes("json")) {
					return;
				}
				const req = res.request();
				const methodUpper = req.method().toUpperCase();
				if (!isSupportedMethod(methodUpper)) {
					return;
				}
				if (res.status() < 100 || res.status() > 599) {
					return;
				}
				const reqHeadersRaw = Object.entries(req.headers()).map(
					([name, value]) => ({
						name,
						value,
					}),
				);
				rawHeaderLists.push(reqHeadersRaw);
				const { cleanUrl, queryParams } = sanitizeUrlAndQuery(res.url());
				const { prefix, cleaned } = detectXssiPrefix(bodyText);
				let responseBody: unknown = redactString(cleaned);
				try {
					responseBody = redactValue(JSON.parse(cleaned));
				} catch {
					// Keep redacted string when response isn't valid JSON
				}
				let requestBody: unknown;
				const postData = req.postData();
				if (postData) {
					try {
						requestBody = redactValue(JSON.parse(postData));
					} catch {
						requestBody = redactString(postData);
					}
				}
				exchanges.push({
					method: methodUpper,
					url: cleanUrl,
					requestHeaders: redactHeaderMap(reqHeadersRaw),
					queryParams,
					...(requestBody !== undefined ? { requestBody } : {}),
					responseStatus: res.status(),
					responseHeaders: redactHeaderMap(
						Object.entries(headers).map(([name, value]) => ({ name, value })),
					),
					responseBody,
					...(prefix ? { xssiPrefix: prefix } : {}),
					expectedShapeHash: computeShapeHash(responseBody),
				});
			})();
			pendingReads.push(job);
		});

		const navRes = await page.goto(parsedUrl.toString(), {
			waitUntil: "networkidle",
			timeout: options.timeoutMs ?? 15_000,
		});
		if (ssrfError) {
			throw ssrfError;
		}
		let pageBody: string | undefined;
		let pageStatus: number | undefined;
		let pageHeaders: Record<string, string> | undefined;
		let pageUrl: string | undefined;
		if (navRes) {
			const navBody = await navRes.text().catch(() => "");
			const navHeaders = navRes.headers();
			const wall = detectChallengeOrAuthWall({
				status: navRes.status(),
				url: navRes.url(),
				headers: navHeaders,
				bodyText: navBody,
			});
			if (wall === "CHALLENGE_BLOCKED") {
				throw new ApigraftError(
					"CHALLENGE_BLOCKED",
					`Anti-bot challenge detected at ${navRes.url()}.`,
					false,
					"Do not bypass challenges; use an authorized API spec or authenticated user session.",
				);
			}
			if (wall === "AUTH_REQUIRED") {
				throw new ApigraftError(
					"AUTH_REQUIRED",
					`Authentication required at ${navRes.url()}.`,
					false,
					"Authenticate via 'apigraft vault set' or '--cdp' in a user-logged-in browser.",
				);
			}
			pageStatus = navRes.status();
			try {
				pageUrl = sanitizeUrlAndQuery(navRes.url()).cleanUrl;
			} catch {
				pageUrl = redactString(navRes.url());
			}
			pageHeaders = redactHeaderMap(
				Object.entries(navHeaders).map(([name, value]) => ({ name, value })),
			);
			pageBody = navBody.slice(0, MAX_CAPTURED_PAGE_BODY_CHARS);
		}

		let modelContextTools: ObservedModelContextTool[] = [];
		if (page.evaluate) {
			try {
				const rawTools = await page.evaluate(async () => {
					const g = globalThis as {
						document?: { modelContext?: Record<string, unknown> };
						navigator?: { modelContext?: Record<string, unknown> };
					};
					const ctx = g.document?.modelContext ?? g.navigator?.modelContext;
					if (!ctx || typeof ctx !== "object") {
						return [];
					}
					const source = Array.isArray(ctx.tools)
						? ctx.tools
						: typeof ctx.listTools === "function"
							? await (ctx.listTools as () => unknown)()
							: typeof ctx.getTools === "function"
								? await (ctx.getTools as () => unknown)()
								: [];
					return Array.isArray(source) ? source : [];
				});
				modelContextTools = sanitizeObservedModelContextTools(rawTools);
			} catch {
				// Passive observation must never fail capture if modelContext throws
				modelContextTools = [];
			}
		}

		if (page.waitForTimeout) {
			await page.waitForTimeout(options.settleMs ?? 250);
		}
		await Promise.allSettled(pendingReads);
		if (ssrfError) {
			throw ssrfError;
		}
		if (wallError) {
			throw wallError;
		}

		return {
			exchanges,
			authPolicy: inferAuthPolicyFromHeaders(rawHeaderLists),
			baseUrl: `${parsedUrl.protocol}//${parsedUrl.host}`,
			...(pageBody !== undefined ? { pageBody } : {}),
			...(pageStatus !== undefined ? { pageStatus } : {}),
			...(pageHeaders !== undefined ? { pageHeaders } : {}),
			...(pageUrl !== undefined ? { pageUrl } : {}),
			...(modelContextTools.length > 0 ? { modelContextTools } : {}),
		};
	} finally {
		if (page) {
			await page.close().catch(() => {});
		}
		if (context && !options.cdpUrl) {
			await context.close().catch(() => {});
		}
		await browser.close().catch(() => {});
	}
}
