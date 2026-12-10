import {
	ApigraftError,
	type SpecDiffReport,
	SpecDiffReportSchema,
} from "../contracts/envelopes.js";
import type { GraftSpec, OperationSpec } from "../contracts/graft-spec.js";

type DiffItem = SpecDiffReport["breaking"][number];

function paramType(schema: Record<string, unknown>): string {
	return typeof schema.type === "string" ? schema.type : "unknown";
}

function compareOperations(
	fromOp: OperationSpec,
	toOp: OperationSpec,
	breaking: DiffItem[],
	nonBreaking: DiffItem[],
): boolean {
	let changed = false;

	if (fromOp.method !== toOp.method) {
		changed = true;
		breaking.push({
			opId: fromOp.opId,
			change: "method_changed",
			detail: `HTTP method changed from ${fromOp.method} to ${toOp.method}`,
		});
	}

	if (fromOp.pathTemplate !== toOp.pathTemplate) {
		changed = true;
		breaking.push({
			opId: fromOp.opId,
			change: "path_changed",
			detail: `Path changed from ${fromOp.pathTemplate} to ${toOp.pathTemplate}`,
		});
	}

	const fromParams = new Map(fromOp.params.map((p) => [p.name, p]));
	const toParams = new Map(toOp.params.map((p) => [p.name, p]));

	for (const [name, toP] of toParams.entries()) {
		const fromP = fromParams.get(name);
		if (!fromP) {
			changed = true;
			if (toP.required) {
				breaking.push({
					opId: toOp.opId,
					change: "required_param_added",
					detail: `Added required ${toP.location} parameter '${toP.name}'`,
				});
			} else {
				nonBreaking.push({
					opId: toOp.opId,
					change: "optional_param_added",
					detail: `Added optional ${toP.location} parameter '${toP.name}'`,
				});
			}
			continue;
		}

		if (fromP.location !== toP.location) {
			changed = true;
			breaking.push({
				opId: toOp.opId,
				change: "param_location_changed",
				detail: `Parameter '${toP.name}' moved from '${fromP.location}' to '${toP.location}'`,
			});
		}

		if (!fromP.required && toP.required) {
			changed = true;
			breaking.push({
				opId: toOp.opId,
				change: "param_became_required",
				detail: `Parameter '${toP.name}' became required`,
			});
		} else if (fromP.required && !toP.required) {
			changed = true;
			nonBreaking.push({
				opId: toOp.opId,
				change: "param_relaxed_optional",
				detail: `Parameter '${toP.name}' became optional`,
			});
		}

		const fromT = paramType(fromP.schema);
		const toT = paramType(toP.schema);
		if (fromT !== toT) {
			changed = true;
			breaking.push({
				opId: toOp.opId,
				change: "param_type_changed",
				detail: `Parameter '${toP.name}' type changed from '${fromT}' to '${toT}'`,
			});
		}
	}

	for (const [name, fromP] of fromParams.entries()) {
		if (!toParams.has(name)) {
			changed = true;
			nonBreaking.push({
				opId: fromOp.opId,
				change: "param_removed",
				detail: `Removed ${fromP.location} parameter '${fromP.name}'`,
			});
		}
	}

	if (fromOp.summary !== toOp.summary) {
		changed = true;
		nonBreaking.push({
			opId: toOp.opId,
			change: "summary_updated",
			detail: `Updated summary for '${toOp.opId}'`,
		});
	}

	if (fromOp.description !== toOp.description) {
		changed = true;
		nonBreaking.push({
			opId: toOp.opId,
			change: "description_updated",
			detail: `Updated description for '${toOp.opId}'`,
		});
	}

	return changed;
}

/** Compares two GraftSpec revisions and classifies breaking vs. non-breaking drift. */
export function diffSpecs(
	fromSpec: GraftSpec,
	toSpec: GraftSpec,
): SpecDiffReport {
	const breaking: DiffItem[] = [];
	const nonBreaking: DiffItem[] = [];
	let unchangedCount = 0;

	const fromMap = new Map(fromSpec.operations.map((o) => [o.opId, o]));
	const toMap = new Map(toSpec.operations.map((o) => [o.opId, o]));

	for (const [opId, fromOp] of fromMap.entries()) {
		const toOp = toMap.get(opId);
		if (!toOp) {
			breaking.push({
				opId,
				change: "op_removed",
				detail: `Removed ${fromOp.method} ${fromOp.pathTemplate}`,
			});
			continue;
		}
		const changed = compareOperations(fromOp, toOp, breaking, nonBreaking);
		if (!changed) {
			unchangedCount++;
		}
	}

	for (const [opId, toOp] of toMap.entries()) {
		if (!fromMap.has(opId)) {
			nonBreaking.push({
				opId,
				change: "op_added",
				detail: `Added ${toOp.method} ${toOp.pathTemplate}`,
			});
		}
	}

	return SpecDiffReportSchema.parse({
		schemaVersion: 1,
		fromRevision: fromSpec.revision,
		toRevision: toSpec.revision,
		breaking,
		nonBreaking,
		unchangedCount,
	});
}

/** Throws ApigraftError("BREAKING_DIFF") (exit code 3) if any breaking changes exist. */
export function assertNoBreakingDiff(report: SpecDiffReport): void {
	if (report.breaking.length > 0) {
		throw new ApigraftError(
			"BREAKING_DIFF",
			`Detected ${report.breaking.length} breaking contract change(s) between revisions ${report.fromRevision} and ${report.toRevision}.`,
			false,
			"Review breaking changes and update downstream clients or specs.",
		);
	}
}
