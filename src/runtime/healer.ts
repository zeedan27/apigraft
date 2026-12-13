import { ApigraftError } from "../contracts/envelopes.js";
import {
	type GraftSpec,
	GraftSpecSchema,
	type HtmlSourceSpec,
	type OperationSpec,
} from "../contracts/graft-spec.js";
import { extractHtmlBlocks } from "../ingest/html.js";
import {
	type BrowserLoader,
	captureBrowserTraffic,
	clusterExchangesToOperations,
	detectChallengeOrAuthWall,
} from "../learn/index.js";
import { assertNoSecretsInSpec } from "../security/redaction.js";
import { type DnsLookupFn, safeFetch } from "../security/ssrf.js";
import type { SpecStore } from "../storage/spec-store.js";

export interface HealOptions {
	store: SpecStore;
	maxTier?: 1 | 2 | 3;
	allowLocal?: boolean;
	timeoutMs?: number;
	headers?: Record<string, string>;
	lookupFn?: DnsLookupFn;
	browserLoader?: BrowserLoader;
	browserChannel?: string;
	cdpUrl?: string;
}

export interface HealOutcome {
	spec: GraftSpec;
	operation: OperationSpec;
	strategy: "tier2-rescan" | "tier3-browser";
	previousRevision: number;
	newRevision: number;
	probedData: unknown;
}

function extractCandidatePaths(html: string, resource: string): string[] {
	const found = new Set<string>();
	const regex =
		/["'`](\/(?:api|v\d+|[a-zA-Z0-9_-]+)(?:\/[a-zA-Z0-9_{}.-]+)*)["'`]/g;
	for (const match of html.matchAll(regex)) {
		const candidate = match[1];
		if (!candidate || candidate.length < 2) {
			continue;
		}
		if (/\.(?:js|css|png|jpg|svg|ico|woff2?)$/i.test(candidate)) {
			continue;
		}
		found.add(candidate);
	}
	const list = Array.from(found);
	const resLower = resource.toLowerCase();
	return list.sort((a, b) => {
		const aScore = a.toLowerCase().includes(resLower) ? 1 : 0;
		const bScore = b.toLowerCase().includes(resLower) ? 1 : 0;
		return bScore - aScore;
	});
}

function parseJsonWithXssi(rawText: string, xssiPrefix?: string): unknown {
	let text = rawText;
	if (xssiPrefix && text.startsWith(xssiPrefix)) {
		text = text.slice(xssiPrefix.length);
	} else {
		for (const prefix of [")]}',\n", ")]}',\r\n", "while(1);"]) {
			if (text.startsWith(prefix)) {
				text = text.slice(prefix.length);
				break;
			}
		}
	}
	return JSON.parse(text);
}

function promoteHealedSpec(
	spec: GraftSpec,
	opId: string,
	newPathTemplate: string,
	store: SpecStore,
	extractionUpdate?: { htmlSource?: HtmlSourceSpec; rootPointer?: string },
): GraftSpec {
	const now = new Date().toISOString();
	const normalizedBase = spec.baseUrl.replace(/\/+$/, "");
	const updatedOps = spec.operations.map((item) => {
		if (item.opId !== opId) {
			return item;
		}
		return {
			...item,
			pathTemplate: newPathTemplate,
			...(extractionUpdate
				? {
						extraction: {
							...item.extraction,
							...(extractionUpdate.htmlSource !== undefined
								? { htmlSource: extractionUpdate.htmlSource }
								: {}),
							...(extractionUpdate.rootPointer !== undefined
								? { rootPointer: extractionUpdate.rootPointer }
								: {}),
						},
					}
				: {}),
			healMeta: {
				triggerUrlTemplate: `${normalizedBase}${newPathTemplate}`,
				lastVerifiedAt: now,
				lastHealAt: now,
				consecutiveFailures: 0,
			},
		};
	});
	const candidate: GraftSpec = {
		...spec,
		operations: updatedOps,
		updatedAt: now,
	};
	assertNoSecretsInSpec(candidate);
	const validated = GraftSpecSchema.parse(candidate);
	return store.save(validated);
}

/**
 * Attempts Tier 2 (browserless HTML/bundle rescan) and Tier 3 (lazy browser recapture)
 * self-healing for a drifted read-only operation, atomically promoting a new SpecStore revision.
 */
export async function healOperation(
	spec: GraftSpec,
	op: OperationSpec,
	options: HealOptions,
): Promise<HealOutcome> {
	if (!op.annotations.readOnlyHint) {
		throw new ApigraftError(
			"HEAL_FAILED",
			`Refusing to auto-heal mutating operation '${op.opId}'.`,
			false,
			"Re-ingest or update mutating operations explicitly.",
		);
	}

	const maxTier = options.maxTier ?? 3;
	if (maxTier < 2) {
		throw new ApigraftError(
			"HEAL_FAILED",
			`Self-healing disabled by maxTier=${maxTier}.`,
			false,
			"Re-run with --max-tier 2 or 3.",
		);
	}

	const allowLocal = options.allowLocal ?? false;
	const timeoutMs = options.timeoutMs ?? 15_000;
	const previousRevision = spec.revision;

	// Tier 2: Browserless rescan
	const normalizedBase = spec.baseUrl.replace(/\/+$/, "");
	const scanUrl = op.extraction.htmlSource
		? `${normalizedBase}${op.pathTemplate}`
		: spec.baseUrl;
	try {
		const pageRes = await safeFetch(scanUrl, {
			method: "GET",
			headers: op.extraction.htmlSource
				? {
						accept: "text/html,application/xhtml+xml",
						...options.headers,
					}
				: options.headers,
			allowLocal,
			timeoutMs,
			lookupFn: options.lookupFn,
		});
		const html = await pageRes.text();
		const wall = detectChallengeOrAuthWall({
			status: pageRes.status,
			url: scanUrl,
			headers: Object.fromEntries(pageRes.headers.entries()),
			bodyText: html,
		});
		if (wall === "CHALLENGE_BLOCKED") {
			throw new ApigraftError(
				"CHALLENGE_BLOCKED",
				`Anti-bot challenge detected while rescanning '${scanUrl}'.`,
				false,
				"Do not bypass challenges; update the spec from an authorized source.",
			);
		}
		if (wall === "AUTH_REQUIRED") {
			throw new ApigraftError(
				"AUTH_REQUIRED",
				`Authentication required while rescanning '${scanUrl}'.`,
				false,
				"Refresh vault credentials before retrying.",
			);
		}

		if (op.extraction.htmlSource) {
			if (!pageRes.ok) {
				throw new ApigraftError(
					"HEAL_FAILED",
					`Tier 2 HTML rescan received HTTP ${pageRes.status} from '${scanUrl}'.`,
					pageRes.status >= 500,
					"Verify the target HTML page is reachable and returns 200 OK.",
				);
			}
			const currentHtmlSource = op.extraction.htmlSource;
			const currentPointer = op.extraction.rootPointer;
			const blocks = extractHtmlBlocks(html, { redact: false });
			const resolvesFullPointer = (data: unknown): boolean => {
				if (!currentPointer) {
					return false;
				}
				const segments = currentPointer
					.split("/")
					.slice(1)
					.map((s) => s.replace(/~1/g, "/").replace(/~0/g, "~"));
				if (segments.length === 0) {
					return false;
				}
				let cursor: unknown = data;
				for (const seg of segments) {
					if (cursor === null || typeof cursor !== "object") {
						return false;
					}
					if (Array.isArray(cursor)) {
						const idx = Number(seg);
						if (!Number.isInteger(idx) || idx < 0 || idx >= cursor.length) {
							return false;
						}
						cursor = cursor[idx];
					} else if (Object.hasOwn(cursor, seg)) {
						cursor = (cursor as Record<string, unknown>)[seg];
					} else {
						return false;
					}
				}
				return cursor !== undefined;
			};
			const sameKind = blocks.filter(
				(b) => b.htmlSource.kind === currentHtmlSource.kind,
			);
			const best =
				sameKind.find((b) => resolvesFullPointer(b.data)) ??
				sameKind.find(
					(b) =>
						b.htmlSource.selectorIndex !==
						(currentHtmlSource.selectorIndex ?? 0),
				) ??
				blocks[0];
			if (best) {
				const newRootPointer =
					currentPointer && resolvesFullPointer(best.data)
						? currentPointer
						: "";
				const savedSpec = promoteHealedSpec(
					spec,
					op.opId,
					op.pathTemplate,
					options.store,
					{
						htmlSource: best.htmlSource,
						rootPointer: newRootPointer,
					},
				);
				const updatedOp =
					savedSpec.operations.find((o) => o.opId === op.opId) ?? op;
				return {
					spec: savedSpec,
					operation: updatedOp,
					strategy: "tier2-rescan",
					previousRevision,
					newRevision: savedSpec.revision,
					probedData: best.data,
				};
			}
		}

		const candidates = extractCandidatePaths(html, op.resource);
		for (const candidatePath of candidates) {
			if (candidatePath === op.pathTemplate) {
				continue;
			}
			const probeUrl = `${normalizedBase}${candidatePath}`;
			const probeRes = await safeFetch(probeUrl, {
				method: "GET",
				headers: options.headers,
				allowLocal,
				timeoutMs,
				lookupFn: options.lookupFn,
			});
			if (!probeRes.ok) {
				continue;
			}
			const text = await probeRes.text();
			try {
				const parsedBody = parseJsonWithXssi(text, op.extraction.xssiPrefix);
				const savedSpec = promoteHealedSpec(
					spec,
					op.opId,
					candidatePath,
					options.store,
				);
				const updatedOp =
					savedSpec.operations.find((o) => o.opId === op.opId) ?? op;
				return {
					spec: savedSpec,
					operation: updatedOp,
					strategy: "tier2-rescan",
					previousRevision,
					newRevision: savedSpec.revision,
					probedData: parsedBody,
				};
			} catch {
				// Candidate did not return valid JSON
			}
		}
	} catch (err) {
		if (
			err instanceof ApigraftError &&
			(err.code === "CHALLENGE_BLOCKED" ||
				err.code === "AUTH_REQUIRED" ||
				err.code === "SSRF_BLOCKED")
		) {
			throw err;
		}
		// Fall through to Tier 3 if Tier 2 rescan fails
	}

	if (maxTier < 3) {
		throw new ApigraftError(
			"HEAL_FAILED",
			`Tier 2 browserless rescan could not restore '${op.opId}'.`,
			false,
			"Re-run with --max-tier 3 or re-ingest the spec.",
		);
	}

	// Tier 3: Lazy browser recapture
	const captured = await captureBrowserTraffic(spec.baseUrl, {
		allowLocal,
		timeoutMs,
		lookupFn: options.lookupFn,
		loader: options.browserLoader,
		channel: options.browserChannel,
		cdpUrl: options.cdpUrl,
	});
	const learnedOps = clusterExchangesToOperations(captured.exchanges);
	const resLower = op.resource.toLowerCase();
	const match =
		learnedOps.find(
			(candidate) =>
				candidate.method === op.method &&
				candidate.resource.toLowerCase() === resLower,
		) ?? learnedOps.find((candidate) => candidate.method === op.method);

	const matchRegex = match
		? new RegExp(`^${match.pathTemplate.replace(/\{[^}]+\}/g, "[^/]+")}$`)
		: null;
	const matchingExchange = match
		? captured.exchanges.find((ex) => {
				if (
					ex.method !== op.method ||
					ex.responseStatus < 200 ||
					ex.responseStatus >= 300
				) {
					return false;
				}
				try {
					return matchRegex ? matchRegex.test(new URL(ex.url).pathname) : false;
				} catch {
					return false;
				}
			})
		: undefined;

	if (!match || !matchingExchange) {
		throw new ApigraftError(
			"HEAL_FAILED",
			`Tier 3 browser capture found no replacement endpoint for '${op.opId}'.`,
			false,
			"Inspect the target site manually or re-run 'apigraft capture'.",
		);
	}

	const savedSpec = promoteHealedSpec(
		spec,
		op.opId,
		match.pathTemplate,
		options.store,
	);
	const updatedOp = savedSpec.operations.find((o) => o.opId === op.opId) ?? op;
	return {
		spec: savedSpec,
		operation: updatedOp,
		strategy: "tier3-browser",
		previousRevision,
		newRevision: savedSpec.revision,
		probedData: matchingExchange.responseBody,
	};
}
