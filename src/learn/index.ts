import { ApigraftError } from "../contracts/envelopes.js";
import { type GraftSpec, GraftSpecSchema } from "../contracts/graft-spec.js";
import { ingestHtml } from "../ingest/html.js";
import { assertNoSecretsInSpec, redactString } from "../security/redaction.js";
import {
	type CaptureBrowserOptions,
	captureBrowserTraffic,
} from "./browser-capture.js";
import { type LearnOptions, learnSpecFromExchanges } from "./diff-learner.js";
import { parseHar } from "./har.js";

function finalizeLearnedSpec(
	spec: GraftSpec,
	options: LearnOptions,
): GraftSpec {
	assertNoSecretsInSpec(spec);
	const parsed = GraftSpecSchema.safeParse(spec);
	if (!parsed.success) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Learned spec failed validation: ${parsed.error.issues[0]?.message ?? "invalid format"}`,
			false,
			"Verify learned specId, baseUrl, and operations.",
		);
	}
	if (options.persist && options.store) {
		return options.store.save(parsed.data);
	}
	return parsed.data;
}

/** Parses a HAR 1.2 document, learns operations, validates, and optionally persists. */
export function learnFromHar(
	rawHarJson: string,
	options: LearnOptions = {},
): GraftSpec {
	const parsed = parseHar(rawHarJson);
	const spec = learnSpecFromExchanges(
		parsed.exchanges,
		"har-capture",
		rawHarJson,
		{
			...options,
			baseUrl: options.baseUrl ?? parsed.baseUrl,
			auth: options.auth ?? parsed.authPolicy,
		},
	);
	return finalizeLearnedSpec(spec, options);
}

/** Captures live browser traffic via Playwright/CDP and learns a validated GraftSpec. */
export async function captureAndLearn(
	targetUrl: string,
	options: LearnOptions & CaptureBrowserOptions = {},
): Promise<GraftSpec> {
	const captured = await captureBrowserTraffic(targetUrl, options);
	const isOkStatus =
		captured.pageStatus === undefined ||
		(captured.pageStatus >= 200 && captured.pageStatus < 300);

	let spec: GraftSpec;
	if (captured.exchanges.length === 0 && captured.pageBody && isOkStatus) {
		spec = ingestHtml(captured.pageBody, {
			specId: options.specId,
			name: options.name,
			baseUrl: options.baseUrl ?? captured.baseUrl,
			auth: options.auth ?? captured.authPolicy,
			locator: options.locator ?? captured.pageUrl ?? targetUrl,
			responseStatus: captured.pageStatus,
			responseHeaders: captured.pageHeaders,
			responseUrl: captured.pageUrl ?? targetUrl,
		});
		if (
			captured.modelContextTools &&
			captured.modelContextTools.length > 0 &&
			spec.operations[0]
		) {
			const toolNames = captured.modelContextTools
				.map((t) => t.name)
				.slice(0, 8)
				.join(", ");
			const warning = redactString(
				`Observed page modelContext tool(s): ${toolNames} (passive metadata only).`,
			).slice(0, 240);
			const existing = spec.operations[0].warnings ?? [];
			if (existing.length < 10) {
				spec.operations[0].warnings = [...existing, warning];
			}
		}
	} else {
		spec = learnSpecFromExchanges(
			captured.exchanges,
			"web-learn",
			JSON.stringify(captured.exchanges),
			{
				...options,
				baseUrl: options.baseUrl ?? captured.baseUrl,
				auth: options.auth ?? captured.authPolicy,
				locator: options.locator ?? targetUrl,
			},
		);
	}
	return finalizeLearnedSpec(spec, options);
}

export {
	type BrowserCaptureResult,
	type BrowserContextLike,
	type BrowserInstanceLike,
	type BrowserLoader,
	type BrowserNetworkResponseLike,
	type BrowserPageLike,
	type BrowserPageResponseLike,
	type BrowserRouteLike,
	type CaptureBrowserOptions,
	captureBrowserTraffic,
	detectChallengeOrAuthWall,
	type ObservedModelContextTool,
	type PlaywrightLike,
} from "./browser-capture.js";
export {
	clusterExchangesToOperations,
	type LearnOptions,
	learnOperationFromExamples,
	learnSpecFromExchanges,
} from "./diff-learner.js";
export {
	computeShapeHash,
	detectXssiPrefix,
	HarEntrySchema,
	HarHeaderSchema,
	HarLogSchema,
	inferAuthPolicyFromHeaders,
	type NormalizedExchange,
	type ParsedHarResult,
	parseHar,
	redactHeaderMap,
	sanitizeUrlAndQuery,
} from "./har.js";
