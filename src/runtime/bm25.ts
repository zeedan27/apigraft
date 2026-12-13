import {
	ApigraftError,
	type OperationSearchMatch,
	type OperationSearchReport,
	OperationSearchReportSchema,
} from "../contracts/envelopes.js";
import type { GraftSpec, OperationSpec } from "../contracts/graft-spec.js";

export const BM25_K1 = 1.5;
export const BM25_B = 0.75;

/** Splits identifiers (including camelCase/PascalCase) into lowercase alphanumeric BM25 tokens. */
export function tokenizeBm25(text: string): string[] {
	return text
		.replace(/([a-z0-9])([A-Z])/g, "$1 $2")
		.toLowerCase()
		.split(/[^a-z0-9]+/)
		.filter((token) => token.length > 0);
}

interface IndexedOperation {
	specId: string;
	op: OperationSpec;
	tokens: string[];
	tf: Map<string, number>;
}

function buildIndexedDoc(specId: string, op: OperationSpec): IndexedOperation {
	const parts = [
		specId,
		op.opId,
		op.resource,
		op.action,
		op.method,
		op.pathTemplate,
		op.summary,
		op.description,
		...op.params.flatMap((p) => [p.name, p.description ?? ""]),
	];
	const tokens = tokenizeBm25(parts.join(" "));
	const tf = new Map<string, number>();
	for (const token of tokens) {
		tf.set(token, (tf.get(token) ?? 0) + 1);
	}
	return { specId, op, tokens, tf };
}

/**
 * Ranks operations across one or more GraftSpecs using zero-dependency Okapi BM25
 * (k1 = 1.5, b = 0.75) with non-negative IDF, strict score > 0 floor, deterministic
 * tie-breaking by specId/opId, and an explicit emptyReason when zero matches survive.
 */
export function searchOperationsBm25(
	specs: GraftSpec[],
	query: string,
	limit = 10,
): OperationSearchReport {
	if (!Number.isInteger(limit) || limit < 1) {
		throw new ApigraftError(
			"VALIDATION_ERROR",
			`Invalid BM25 search limit '${String(limit)}'.`,
			false,
			"Pass a positive integer (>= 1) for limit.",
		);
	}

	const docs: IndexedOperation[] = [];
	for (const spec of specs) {
		for (const op of spec.operations) {
			docs.push(buildIndexedDoc(spec.specId, op));
		}
	}

	const totalIndexedOperations = docs.length;
	if (totalIndexedOperations === 0) {
		return OperationSearchReportSchema.parse({
			query,
			totalIndexedOperations: 0,
			matches: [],
			emptyReason: "No operations are indexed in the current spec store.",
		});
	}

	const queryTokens = Array.from(new Set(tokenizeBm25(query)));
	if (queryTokens.length === 0) {
		return OperationSearchReportSchema.parse({
			query,
			totalIndexedOperations,
			matches: [],
			emptyReason: "Query must contain at least one searchable keyword.",
		});
	}

	const avgDocLen =
		docs.reduce((sum, doc) => sum + doc.tokens.length, 0) /
		totalIndexedOperations;

	const docFreq = new Map<string, number>();
	for (const term of queryTokens) {
		let count = 0;
		for (const doc of docs) {
			if (doc.tf.has(term)) count += 1;
		}
		docFreq.set(term, count);
	}

	const scored: OperationSearchMatch[] = [];
	for (const doc of docs) {
		let score = 0;
		const dl = doc.tokens.length;
		const norm =
			avgDocLen > 0 ? BM25_K1 * (1 - BM25_B + BM25_B * (dl / avgDocLen)) : 0;

		for (const term of queryTokens) {
			const f = doc.tf.get(term) ?? 0;
			if (f === 0) continue;
			const df = docFreq.get(term) ?? 0;
			const idf = Math.log(
				1 + (totalIndexedOperations - df + 0.5) / (df + 0.5),
			);
			const denom = f + norm;
			if (denom > 0) {
				score += idf * ((f * (BM25_K1 + 1)) / denom);
			}
		}

		const rounded = Math.round(score * 1_000_000) / 1_000_000;
		if (rounded > 0) {
			scored.push({
				specId: doc.specId,
				opId: doc.op.opId,
				resource: doc.op.resource,
				action: doc.op.action,
				method: doc.op.method,
				pathTemplate: doc.op.pathTemplate,
				summary: doc.op.summary,
				readOnlyHint: doc.op.annotations.readOnlyHint,
				score: rounded,
			});
		}
	}

	scored.sort((a, b) => {
		if (b.score !== a.score) return b.score - a.score;
		if (a.specId !== b.specId) return a.specId < b.specId ? -1 : 1;
		return a.opId === b.opId ? 0 : a.opId < b.opId ? -1 : 1;
	});

	const matches = scored.slice(0, limit);
	const emptyReason =
		matches.length === 0
			? `No indexed operations matched query "${query.trim()}".`
			: undefined;

	return OperationSearchReportSchema.parse({
		query,
		totalIndexedOperations,
		matches,
		...(emptyReason ? { emptyReason } : {}),
	});
}
