import type { GradeReport } from "../contracts/envelopes.js";

function escapeXml(value: string): string {
	return value
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;")
		.replace(/"/g, "&quot;")
		.replace(/'/g, "&apos;");
}

function badgeColor(score: number): string {
	if (score >= 90) return "brightgreen";
	if (score >= 80) return "green";
	if (score >= 70) return "yellow";
	if (score >= 60) return "orange";
	return "red";
}

function badgeHexColor(score: number): string {
	if (score >= 90) return "#2ea44f";
	if (score >= 80) return "#4c1";
	if (score >= 70) return "#dfb317";
	if (score >= 60) return "#fe7d37";
	return "#e05d44";
}

/** Formats a GradeReport as pretty-printed JSON. */
export function formatGradeJson(report: GradeReport): string {
	return `${JSON.stringify(report, null, 2)}\n`;
}

/** Formats a GradeReport as a concise Markdown summary and findings table. */
export function formatGradeMarkdown(report: GradeReport): string {
	const lines: string[] = [
		`# MCP Grade Report: ${report.score}/100 (${report.letterGrade})`,
		"",
		`- **Target:** \`${report.target}\``,
		`- **Tools:** ${report.toolCount} (~${report.estimatedTokens} tokens)`,
		`- **Min Score Passed:** ${report.passedMinScore ? "Yes" : "No"}`,
		"",
	];

	if (report.findings.length === 0) {
		lines.push("No findings — all 16 rules passed.");
		return `${lines.join("\n")}\n`;
	}

	lines.push("| Rule | Severity | Deduction | Tool | Message |");
	lines.push("| --- | --- | --- | --- | --- |");
	for (const f of report.findings) {
		lines.push(
			`| ${f.ruleId} | ${f.severity} | -${f.deduction} | ${f.toolName ?? "-"} | ${f.message.replace(/\|/g, "\\|")} |`,
		);
	}
	return `${lines.join("\n")}\n`;
}

/** Formats a GradeReport as a Shields.io endpoint JSON payload. */
export function formatGradeShieldsJson(report: GradeReport): string {
	return `${JSON.stringify(
		{
			schemaVersion: 1,
			label: "MCP Grade",
			message: `${report.score}/100 (${report.letterGrade})`,
			color: badgeColor(report.score),
		},
		null,
		2,
	)}\n`;
}

/** Formats a GradeReport as an XML-escaped SVG badge. */
export function formatGradeSvgBadge(report: GradeReport): string {
	const label = "MCP Grade";
	const value = `${report.score}/100 (${report.letterGrade})`;
	const leftWidth = 78;
	const rightWidth = Math.max(82, value.length * 7 + 16);
	const totalWidth = leftWidth + rightWidth;
	const color = badgeHexColor(report.score);

	return `<svg xmlns="http://www.w3.org/2000/svg" width="${totalWidth}" height="20" role="img" aria-label="${escapeXml(label)}: ${escapeXml(value)}">
  <title>${escapeXml(label)}: ${escapeXml(value)}</title>
  <rect width="${leftWidth}" height="20" fill="#555" rx="3"/>
  <rect x="${leftWidth}" width="${rightWidth}" height="20" fill="${color}" rx="3"/>
  <g fill="#fff" text-anchor="middle" font-family="Verdana,Geneva,DejaVu Sans,sans-serif" font-size="11">
    <text x="${Math.floor(leftWidth / 2)}" y="14">${escapeXml(label)}</text>
    <text x="${leftWidth + Math.floor(rightWidth / 2)}" y="14">${escapeXml(value)}</text>
  </g>
</svg>\n`;
}
