# Deterministic 16-Rule MCP Grader & Contract Drift Differ (`src/grade/`, `src/diff/`)

## Goal

Score any MCP tool surface deterministically (`0–100`, `G01`–`G16`) without LLM calls, format reports for humans and CI badges, load tools safely from files/specs/directories/HTTP/stdio, and classify contract drift between `GraftSpec` revisions (`BREAKING_DIFF` exit code `3`).

## 16-Rule Grader (`src/grade/rules.ts`)

Base score is `100`, clamped to `[0, 100]`:

- Letter grades: `A+` (`>= 95`), `A` (`90–94`), `B` (`80–89`), `C` (`70–79`), `D` (`60–69`), `F` (`< 60`).
- Rules `G01`–`G16` match `architecture/schemas.md` Section 3 exact deductions and caps:
  - `G01`: Tool count bloat (`> 20`: `-5`, `> 40`: `-12`).
  - `G02`: Estimated tool list tokens (`chars / 4` > `4,000`: `-5`, `> 8,000`: `-12`).
  - `G03`: Missing tool description (`-8` per tool, cap `-24`).
  - `G04`: Vague/short description (`< 15` chars or generic placeholder, `-3` per tool, cap `-15`).
  - `G05`: Overlong description (`> 400` chars, `-2` per tool, cap `-10`).
  - `G06`: Parameter missing `description` (`-2` per param, cap `-16`).
  - `G07`: Parameter missing explicit JSON Schema `type` (`-4` per param, cap `-16`).
  - `G08`: Opaque `object` parameter without `properties` (`-3` per param, cap `-12`).
  - `G09`: Invalid or mixed-convention tool name (not `^[a-z][a-z0-9_]{1,63}$`, `-4` per violation, cap `-12`).
  - `G10`: Un-grouped CRUD sprawl (`>= 3` separate tools acting on same resource, `-5` per resource, cap `-15`).
  - `G11`: Destructive tool (`delete`/`remove`/`drop`/`destroy`) missing `destructiveHint: true` (`-4` per tool, cap `-12`).
  - `G12`: Read-only tool (`get`/`list`/`search`/`fetch`/`read`) missing `readOnlyHint: true` (`-3` per tool, cap `-12`).
  - `G13`: Near-duplicate tools (`>= 0.85` Jaccard similarity on name/schema tokens, `-4` per pair, cap `-12`).
  - `G14`: Allowed values listed in prose (`"one of ..."`, `"e.g. a|b|c"`) instead of schema `enum` (`-2` per param, cap `-10`).
  - `G15`: Missing or invalid `inputSchema` (`type !== "object"`, `-10` per tool, cap `-30`).
  - `G16`: Secret/credential leakage (`containsSecret`) or unsafe raw URL/credential in defaults/descriptions (`-15` per finding, cap `-30`).

## Formatters & Target Loaders (`src/grade/formatters.ts`, `src/grade/target.ts`)

- Formatters: JSON, Markdown table, XML-escaped SVG badge, and Shields.io endpoint JSON.
- Target loaders:
  - `tools.json` / `GraftSpec` JSON (converting `GraftSpec` via `graftSpecToMcpTools`, respecting `toolGroups`).
  - Local directory (`tools.json` or `/.well-known/mcp.json`).
  - HTTP(S) target via `safeFetch` (SSRF-guarded unless `allowLocal: true`).
  - Stdio MCP server via `spawn(..., { shell: false })` with explicit `argv` array (`apigraft grade [target] --stdio <cmd> [--stdio-arg <arg>...]`, where `[target]` is optional when `--stdio` is supplied and omitting both fails with `VALIDATION_ERROR`), JSON-RPC `initialize` + `tools/list`, and wall-clock/byte caps.

## Contract Drift Differ (`src/diff/index.ts`)

- Compares two `GraftSpec` revisions (`fromSpec`, `toSpec`) into `SpecDiffReport`:
  - **Breaking:** removed operation, HTTP method changed, `pathTemplate` changed, new required param added, existing param became required, param location or type changed.
  - **Non-breaking:** operation added, optional param added, param removed or relaxed to optional, summary/description updated.
- `assertNoBreakingDiff` throws `ApigraftError("BREAKING_DIFF")` (exit code `3`) when `breaking.length > 0`.
