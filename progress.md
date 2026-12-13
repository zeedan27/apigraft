# apigraft — Progress & Verification Log

## Cycle 1 Milestone Summary (Archived)

- **Archive:** `architecture/archive/cycle-01.md`
- **Outcome:** Cycle 1 complete and Gate 2 verified (`Local Checks: PASS`, `Target Acceptance: VERIFIED` for compiled CLI, loopback HTTP/MCP, headless runtime, and live Microsoft Edge `--cdp`).
- **Baseline Metrics:** `63/63` Vitest tests across `11` files, built-in MCP self-grade `100/100` (`A+`, `0` findings), `0` `gitleaks` leaks, `0` prod audit vulnerabilities.

---

## Cycle 2 Milestone Summary (Archived)

- **Archive:** `architecture/archive/cycle-02.md`
- **Outcome:** Cycle 2 complete and Gate 2 verified (`Local Checks: PASS`, `Target Acceptance: VERIFIED` for compiled CLI cold-start `<= 500 ms`, negative-path observability, MV3-safe `sdk-ts`, single/multi-sample path-ID parameterization, and `PLAYWRIGHT_BROWSER_MISSING` + `msedge`/`chrome` fallback).
- **Baseline Metrics:** `69/69` Vitest tests across `11` files, built-in MCP self-grade `100/100` (`A+`, `0` findings), `0` `gitleaks` leaks, `0` prod audit vulnerabilities.

---

## Cycle 3 — Track A: Context Sync, Delta 1A Specification & Gate 1

- **Timestamp:** 2026-12-13
- **Track Routing:** **Track A (Delta S.C.O.P.E.)** — required because Cycle 3 extends `GraftSpec` (`source.kind = "html-extract"`, `HtmlSourceSpec`, `OperationSpec.warnings`), `CompileManifest.mode`, `OperationSearchReport`, `SupportedClient`, `ExportOpenApiOptions`, and `EvalCase.shouldNotTrigger` in `architecture/schemas.md`.
- **Scope Summary:**
  - **Core Upgrades:** (1) Deterministic zero-dependency SSR & embedded-HTML extraction (`next-data`, `nuxt-data`, `json-ld`, `html-table`), (2) local BM25 ranked operation search (`manage_specs(action="search")` + `compile --mode meta`), (3) routing-aware `SKILL.md` (`USE FOR:` / `DO NOT USE FOR:`), negative trigger evals (`shouldNotTrigger`), and expanded 8-client installer (`gemini-cli`, `codex`, `windsurf`, `cline`), (4) standalone OpenAPI 3.1 export (`apigraft export`) + observational signed/rotating-header warnings (`learn`/`capture`).
  - **Promoted Backlog Items:** `B-006` (`eval --agent` CLI flags), `B-007` (`grade --stdio` CLI flag), `B-009` (safe `compactFields` formatting), `B-010` (digit-bearing `snake_case` static path segments), `B-011` (path/query arg collision guard), `B-012` (validate `--channel` before `cdpUrl`).
  - **Policy-Gated Deferrals (Preserved in `findings.md`):** `B-013` (in-page browser-context `fetch()` tier) and `B-014` (JS bundle signing reconstruction) remain deferred unless the `No Anti-Bot or Auth Bypass` policy is explicitly revised.
- **Law & Planning Docs Updated:**
  - `architecture/archive/cycle-02.md` (Cycle 2 archived)
  - `AGENTS.md` (Cycle 3 status updated)
  - `findings.md` (Delta requirements, 4 measurable thresholds, Threat Sketch row, Backlog promotions)
  - `architecture/schemas.md` (Additive Cycle 3 schemas & 5 `WHEN → THEN` contracts)
  - `architecture/decisions.md` (`ADR-006`)
  - `task_plan.md` (Cycle 3 Track A Macro Blueprint with 6 proposed vertical slices, each `<= 5` code files)
- **Baseline Check:** `pnpm run check:fast` passed (`biome check .` 80 files, 0 warnings/errors; `tsc --noEmit` 0 errors).
- **Clean-Room Zero-Trace Check:** Passed (`ZERO_TRACE_OK`, 0 forbidden external repo matches across all 7 rollover docs).
- **Status:** `Gate 1 Approved — Phase 2 Skipped — Entering Phase 3`

---

## Cycle 3 — Phase 3: Pre-Build Consistency Audit

- **Timestamp:** 2026-12-13
- **Scope:** Read-only cross-artifact check across `AGENTS.md`, `findings.md`, `architecture/schemas.md`, `architecture/decisions.md`, and expanded Cycle 3 `task_plan.md`.
- **Findings:**
  - `CRITICAL`: `0` (all 6 slices `<= 5` code files: `4, 5, 4, 5, 5, 4`; zero new npm dependencies; protected configs untouched; policy refusals preserved with `B-013`/`B-014` deferred, zero anti-bot/DNR/signing bypass generation, and `--api-key-env` env-only credentials; zero open `[NEEDS CLARIFICATION: ...]` tags; clean-room zero-trace discipline preserved).
  - `HIGH`: `0` (every Cycle 3 requirement, 4 new measurable thresholds, Threat Sketch row #8, `ADR-006`, every additive schema type/field and `WHEN → THEN` contract in `architecture/schemas.md`, and promoted Backlog items `B-006`, `B-007`, `B-009`–`B-012` map to `>= 1` slice).
  - `MEDIUM`: `0` (no unmapped slices or cross-artifact drift; field names, enum values, file paths, and CLI flags align across all law docs and `task_plan.md`).
- **Resolved Seam Contracts:**
  - `SupportedClientSchema`/`SupportedClient` and `ExportOpenApiOptionsSchema`/`ExportOpenApiOptions` move into `src/contracts/envelopes.ts` in Slice 5 atomically with `src/compile/install.ts` importing `SupportedClient` from `../contracts/envelopes.js` (prevents `TS2308` duplicate export collision in `src/index.ts`).
  - `CompileOptions.mode?: "static" | "meta"` is added in Slice 3 (`src/compile/sdk-ts.ts`) with `VALIDATION_ERROR` guards on `sdk-ts`/`sdk-py` so Slice 4 stays at `5` code files.
  - `BrowserCaptureResult` exposes optional `pageBody`, `pageStatus`, `pageHeaders`, `pageUrl`, and `modelContextTools` in Slice 1 (`src/learn/browser-capture.ts`) for Slice 2 zero-XHR HTML fallback.
  - Barrel re-exports of `src/runtime/bm25.ts` and `src/compile/openapi-export.ts` consolidate in Slice 5 (`src/index.ts`).
- **Status:** `Consistency Audit Passed — Ready for Slice 1 (Stopped Before Slice 1 per User Request)`

---

## Cycle 3 — Phase 3, Slice 1: Additive Contracts, Signed-Header Warnings & `learn`/`capture` Fixes (`B-010`–`B-012`)

- **Timestamp:** 2026-12-14
- **Scope (`4` code files, `2` SOPs, `2` test files):**
  - `src/contracts/graft-spec.ts`, `src/contracts/envelopes.ts`
  - `src/learn/diff-learner.ts`, `src/learn/browser-capture.ts`
  - `architecture/contracts-and-storage.md`, `architecture/learn.md`
  - `tests/contracts-storage.test.ts`, `tests/learn.test.ts`
- **TDD Red → Green Proof:**
  - Red run (`pnpm vitest run tests/contracts-storage.test.ts tests/learn.test.ts`): `4 failed | 13 passed (17)` — each new test failed for the expected missing-feature reason (`html-extract`/`HtmlSourceSpec`, `export_v1_to_v2_3` mis-parameterized as `{id}`, `0` warnings emitted, `connectOverCDP` called despite blank `channel`).
  - Green run (`pnpm run check`): exit `0` — `biome check .` (`80` files, `0` errors), `tsc --noEmit` (`0` errors), `vitest run` (`11/11` files, `73/73` tests passed), `tsup` ESM + DTS build clean.
- **Guard the Bar & Adversarial Review (fresh read-only subagent):**
  - Guard the Bar: `0` loosenings (protected configs untouched, zero skipped/weakened tests, zero suppressions, zero `TODO`/stubs).
  - Review findings addressed in-slice: sanitized `pageUrl` via `sanitizeUrlAndQuery(navRes.url()).cleanUrl` (fallback `redactString`), awaited async `ctx.listTools()` / `ctx.getTools()` in `page.evaluate`, executed the real `pageFunction` in `tests/learn.test.ts` against stubbed `document.modelContext` + secret query param on `navRes.url()`, and extended GraphQL persisted-query detection to batched array payloads and URL `extensions` query params.
  - Note for Slice 2: re-export `ObservedModelContextTool` from `src/learn/index.ts` (already in Slice 2's 5-file scope).
- **Status:** `Slice 1 Complete — Ready for Slice 2`

---

## Cycle 3 — Phase 3, Slice 2: Deterministic SSR & Embedded-HTML Extraction

- **Timestamp:** 2026-12-14
- **Scope (`5` code files, `2` SOPs, `3` test files):**
  - `src/ingest/html.ts` (new), `src/ingest/index.ts`, `src/learn/index.ts`, `src/runtime/executor.ts`, `src/runtime/healer.ts`
  - `architecture/ingest.md`, `architecture/runtime.md`
  - `tests/ingest.test.ts`, `tests/learn.test.ts`, `tests/runtime.test.ts`
- **TDD Red → Green Proof:**
  - Red run (`pnpm vitest run tests/ingest.test.ts tests/learn.test.ts tests/runtime.test.ts`): `3 failed | 26 passed (29)` — all 3 new tests failed for the expected missing-feature reasons (`ingestHtml is not a function`, `captureAndLearn` returned `"web-learn"`, `executeCall` returned `ok: false` on `htmlSource`).
  - Green run (`pnpm run check`): exit `0` — `biome check .` (`81` files, `0` warnings, `0` errors), `tsc --noEmit` (`0` errors), `vitest run` (`11/11` files, `76/76` tests passed, including `1 MB` HTML extraction `<= 50 ms` benchmark), `tsup` ESM + DTS build clean.
- **Guard the Bar & Adversarial Review (fresh read-only subagent):**
  - Guard the Bar: `0` loosenings (protected configs untouched, zero skipped/weakened tests, zero suppressions, zero `TODO`/stubs).
  - Review findings addressed in-slice: guarded `ingestSource` HTML routing and Tier 2 HTML rescan against non-wall `404`/`5xx` responses (checking `detectChallengeOrAuthWall` before `!res.ok`), replaced first-segment-only pointer check with full RFC 6901 pointer resolution in `healOperation`, reordered `graphql`/`brief` sniffs above loose HTML marker sniffs in `detectFormatFromContent`, narrowed `try/catch` in `src/ingest/html.ts` strictly to `JSON.parse`, enforced `MAX_HTML_BYTES` before wall check, supported parameterized `application/ld+json; charset=utf-8`, wrapped `new URL(baseUrl)` fallback in `ApigraftError("VALIDATION_ERROR")`, and added negative-path `404` HTML tests in `tests/ingest.test.ts` and `tests/runtime.test.ts`.
  - Also re-exported `ObservedModelContextTool` from `src/learn/index.ts`.
- **Status:** `Batch 1 Complete (Slices 1–2) — Stopped at Slice-Batch Checkpoint (Next: Slice 3)`

---

## Cycle 3 — Phase 3, Slice 3: Compiled SDK/MCP HTML Extraction Support, Routing-Aware `SKILL.md` & `B-009`

- **Timestamp:** 2026-12-14
- **Scope (`4` code files, `1` SOP, `1` test file):**
  - `src/compile/sdk-ts.ts`, `src/compile/sdk-py.ts`, `src/compile/mcp-ts.ts`, `src/compile/mcp-py.ts`
  - `architecture/compile-and-install.md`
  - `tests/compile-install.test.ts`
- **TDD Red → Green Proof:**
  - Red run (`pnpm vitest run tests/compile-install.test.ts`): `4 failed | 8 passed (12)` — all 4 new tests failed for the expected missing-feature reasons (`manifest.mode` undefined, missing `extractHtmlBlock`/`_extract_html_block`, missing `USE FOR:`).
  - Green run (`pnpm run check`): exit `0` — `biome check .` (`81` files, `0` warnings, `0` errors), `tsc --noEmit` (`0` errors), `vitest run` (`11/11` files, `80/80` tests passed, including live Biome + strict `tsc` checks on generated `sdk-ts` for both `B-009` and `htmlSource` specs), `tsup` ESM + DTS build clean.
- **Guard the Bar & Adversarial Review (fresh read-only subagent):**
  - Guard the Bar: `0` loosenings (protected configs untouched, zero skipped/weakened tests, zero suppressions, zero `TODO`/stubs).
  - Review findings addressed in-slice:
    1. `src/compile/mcp-ts.ts`: return `SCHEMA_DRIFT` error when `resolveJsonPointer` yields `undefined` instead of serializing `{ text: undefined }`.
    2. `src/compile/sdk-ts.ts`: enforce RFC 6901 canonical array index regex and `Object.hasOwn` lookup in TS `resolveJsonPointer`; strip only one leading `/` and enforce canonical ASCII array index in Python `_resolve_json_pointer`.
    3. `src/compile/sdk-ts.ts`: track nested `<table>` depth in TS `extractHtmlBlock` and parse attributes sequentially respecting quotes in `getHtmlAttr`.
    4. `src/compile/sdk-py.ts` & `src/compile/mcp-py.ts`: return `(found, data)` tuple from `_extract_html_block` so literal JSON `null` is distinct from missing block.
    5. `src/compile/sdk-ts.ts`: collapse newlines in `OperationSpec.warnings` inside `generateSkillMd` to prevent Markdown heading injection.
- **Status:** `Slice 3 Complete — Ready for Slice 4`

---

## Cycle 3 — Phase 3, Slice 4: Local BM25 Ranked Operation Search (`apigraft mcp` & `compile --mode meta`)

- **Timestamp:** 2026-12-14
- **Scope (`5` code files, `2` SOPs, `4` test files):**
  - `src/runtime/bm25.ts` (new), `src/server/mcp-server.ts`, `src/compile/mcp-ts.ts`, `src/compile/mcp-py.ts`, `src/cli-commands.ts`
  - `architecture/server-and-cli.md`, `architecture/compile-and-install.md`
  - `tests/runtime.test.ts`, `tests/server-cli.test.ts`, `tests/compile-install.test.ts`, `tests/polish-phase4.test.ts`
- **TDD Red → Green Proof:**
  - Red run (`pnpm vitest run tests/runtime.test.ts tests/server-cli.test.ts tests/compile-install.test.ts tests/polish-phase4.test.ts`): `4 failed` — missing `src/runtime/bm25.ts`, 50-op `mcp-ts` scored `71 < 95`, unknown `--mode` option, missing `manage_specs(action="search")`.
  - Green run (`pnpm run check`): exit `0` — `biome check .` (`82` files, `0` warnings, `0` errors), `tsc --noEmit` (`0` errors), `vitest run` (`11/11` files, `83/83` tests passed, including `BUILTIN_MCP_TOOLS` `100/100` `A+` self-grade and 50-op meta-MCP `A+` `>= 95` on both `mcp-ts` and `mcp-py`), `tsup` ESM + DTS build clean.
- **Guard the Bar & Adversarial Review (fresh read-only subagent):**
  - Guard the Bar: `0` loosenings (protected configs untouched, zero skipped/weakened tests, zero suppressions, zero `TODO`/stubs).
  - Review findings addressed in-slice:
    1. `src/compile/mcp-ts.ts`: added explicit `MetaParamDescriptor` / `MetaOperationDescriptor` typing on `OPS` so specs with `params: []` do not infer `never[]`.
    2. `src/server/mcp-server.ts`: rejected non-number `limit` (`true`, `"5"`, etc.) with `VALIDATION_ERROR` instead of coercing via `Number()`.
    3. `src/compile/mcp-ts.ts` & `src/compile/mcp-py.ts`: rejected invalid `limit` (incl. Python `bool`) with `VALIDATION_ERROR` instead of silently defaulting to `10`; rejected non-string `argsJson` in `mcp-ts` and caught `json.JSONDecodeError` in `mcp-py`.
    4. `src/runtime/bm25.ts` & `src/compile/mcp-ts.ts`: switched tie-breaking from `localeCompare` to code-point `<`/`>` comparison for cross-locale determinism.
    5. `tests/server-cli.test.ts`: added scoped `manage_specs(action="search", specId=...)` and `limit: true` rejection assertions.
- **Status:** `Batch 2 Complete (Slices 3–4) — Stopped at Slice-Batch Checkpoint (Next: Slice 5)`

---

## Cycle 3 — Phase 3, Slice 5: Expanded 8-Client Installer & Standalone OpenAPI 3.1 Export (`apigraft export`)

- **Timestamp:** 2026-12-14
- **Scope (`5` code files, `2` SOPs, `2` test files):**
  - `src/contracts/envelopes.ts`, `src/compile/install.ts`, `src/compile/openapi-export.ts` (new), `src/index.ts`, `src/cli-commands.ts`
  - `architecture/compile-and-install.md`, `architecture/server-and-cli.md`
  - `tests/compile-install.test.ts`, `tests/server-cli.test.ts`
- **TDD Red → Green Proof:**
  - Red run (`pnpm vitest run tests/compile-install.test.ts tests/server-cli.test.ts`): failed on missing `src/compile/openapi-export.js` and unknown `export` CLI command (`exitCode = 2`).
  - Green run (`pnpm run check`): exit `0` — `biome check .` (`83` files, `0` warnings, `0` errors), `tsc --noEmit` (`0` errors), `vitest run` (`11/11` files, `86/86` tests passed, including 8-client installer idempotency + TOML-safe `codex`, OpenAPI `3.1.0` JSON/YAML export + `ingestOpenApi` round-trip, and CLI `export`/`install codex`/`ingest --format html`), `tsup` ESM + DTS build clean (`buildSpecOpenApiDocument` avoids `TS2308` collision with `http-server.ts`'s `buildOpenApiDocument`).
- **Guard the Bar & Adversarial Review (fresh read-only subagent):**
  - Guard the Bar: `0` loosenings (protected configs untouched, zero skipped/weakened tests, zero suppressions, zero `TODO`/stubs).
  - Adversarial review verdict: `NO CRITICAL/IMPORTANT FINDINGS`; hardened `parseTomlStringArray` character scanning (for apostrophes in double-quoted args) and multi-line array bracket check in `src/compile/install.ts`, re-verified with `pnpm run check` exit `0`.
- **Status:** `Slice 5 Complete — Ready for Slice 6`

---

## Cycle 3 — Phase 3, Slice 6: Negative Trigger Evals (`shouldNotTrigger`) & CLI Flags (`eval --agent` `B-006`, `grade --stdio` `B-007`)

- **Timestamp:** 2026-12-14
- **Scope (`4` code files, `3` SOPs, `4` test files):**
  - `src/compile/sdk-ts.ts`, `src/eval/direct.ts`, `src/eval/agent.ts`, `src/cli-commands.ts`
  - `architecture/eval-and-mock.md`, `architecture/grade-and-diff.md`, `architecture/server-and-cli.md`
  - `tests/compile-install.test.ts`, `tests/eval-mock.test.ts`, `tests/grade-diff.test.ts`, `tests/server-cli.test.ts`
- **TDD Red → Green Proof:**
  - Red run (`pnpm vitest run tests/compile-install.test.ts tests/eval-mock.test.ts tests/grade-diff.test.ts tests/server-cli.test.ts`): `4` new/updated tests failed for the expected missing-feature reasons (`eval_cases.json` had `4` instead of `5` cases, `runAgentEval` failed on `"__none__"`, `grade --stdio` exited `2`, `eval --agent` exited `2`).
  - Green run (`pnpm run check`): exit `0` — `biome check .` (`83` files, `0` warnings, `0` errors), `tsc --noEmit` (`0` errors), `vitest run` (`11/11` files, `89/89` tests passed, including `shouldNotTrigger` direct + agent zero-invoke assertions, live `grade --stdio` Node JSON-RPC server, and live `eval --agent` loopback mock endpoint), `tsup` ESM + DTS build clean.
- **Guard the Bar & Adversarial Review (fresh read-only subagent):**
  - Guard the Bar: `0` loosenings (protected configs untouched, zero skipped/weakened tests, zero suppressions, zero `TODO`/stubs).
  - Adversarial review verdict: `NO CRITICAL/IMPORTANT FINDINGS`.
- **Status:** `Batch 3 Complete (Slices 5–6) — Stopped at Slice-Batch Checkpoint (Next: Pre-Checkpoint Convergence Audit)`

---

## Cycle 3 — Phase 3: Pre-Checkpoint Convergence Audit & Convergence Slice C1

- **Timestamp:** 2026-12-14
- **Audit Scope:** Strictly read-only audit of `ba1cb7b..HEAD` across `src/`, `tests/`, and `architecture/` against `AGENTS.md`, `findings.md`, `architecture/schemas.md`, `architecture/decisions.md`, and `task_plan.md`.
- **Checked Counts:**
  - Additive Schemas: `9/9` passed
  - `WHEN → THEN` Contracts: `9/9` passed
  - Security Invariants (`Invariant 1` & `Invariant 2`): `2/2` passed
  - Cycle 3 Measurable Thresholds: `5/5` passed
  - Promoted Backlog Items (`B-006`, `B-007`, `B-009`–`B-012`): `6/6` passed
  - Policy Refusals (`B-013`/`B-014` deferred, `--api-key-env` only, zero anti-bot/DNR/signing bypass): `4/4` passed
  - Threat Sketch Row #8 & `ADR-006`: `2/2` passed
  - Clean-Room Zero-Trace & Protected Config/Dependency Lock: `2/2` passed
  - Compiler Standalone Output & Guard the Bar: `2` findings (`1 HIGH`, `1 LOW`, `0 CRITICAL`) resolved in Convergence Slice C1:
    1. `[HIGH] partial` (`architecture/schemas.md §5`): Static `mcp-ts` `renderMcpTsServer` annotated `OPS` as `MetaOperationDescriptor[]` while omitting `summary`/`description`/`params[].description`/`params[].schema` (plus untyped `GROUPS` `any[]` and literal `TS2367` transport check under `tsc --strict`). Fixed with `StaticParamDescriptor`/`StaticOperationDescriptor`, explicit `GROUPS` type, and `TRANSPORT` widening (`as "stdio" | "http"`), while preserving `MetaOperationDescriptor` in `renderMetaMcpTsServer`.
    2. `[LOW] partial` (`references/review-and-quality.md §1`): Bare `catch {}` blocks in generated `mcp-ts` templates replaced with `catch { /* keep raw text fallback */ }`.
- **Convergence Slice C1 (`1` code file, `1` test file):**
  - `src/compile/mcp-ts.ts`, `tests/compile-install.test.ts`
  - **TDD Red → Green Proof:**
    - Red (`pnpm vitest run tests/compile-install.test.ts`): new test failed on bare `catch {}` and `tsc --noEmit --strict` errors (`TS2739`, `TS7034`/`TS7005`, `TS2367`) on compiled `mcp-ts/src/server.ts`.
    - Green (`pnpm run check`): exit `0` — `biome check .` (`83` files, `0` errors), `tsc --noEmit` (`0` errors), `vitest run` (`11/11` files, `90/90` tests passed, verifying strict `tsc --noEmit` across `static-json`, `static-html`, and `meta-json` `mcp-ts` outputs), `tsup` ESM + DTS build clean.
- **Guard the Bar & Adversarial Review (fresh read-only subagent on C1 diff):**
  - Guard the Bar: `0` loosenings (protected configs and lockfile untouched, zero skipped tests, zero suppressions, zero `TODO`/stubs).
  - Adversarial review verdict: `No findings survived refutation.`
- **Status:** `Converged — Phase 3 Complete (Stopped at Phase 3 Checkpoint; Next: Phase 4 Polish)`

---

## Cycle 3 — Phase 4: Polish (Headless CLI, Shipped Skill, README & Compiled CLI Smoke)

- **Timestamp:** 2026-12-14
- **Docs Updated:**
  - `skills/apigraft/SKILL.md`: cleaned YAML frontmatter and updated Quick Workflow for HTML extraction (`ingest --format html`, zero-XHR `capture` fallback), `call`/`heal` HTML support, `export` (OpenAPI 3.1.0), `compile --mode <static|meta>`, 8-client `install`, `grade --stdio`, `eval --agent` / `shouldNotTrigger`, and `apigraft mcp` (`manage_specs(action="search")`).
  - `README.md`: updated Features and CLI Commands table for all Cycle 3 capabilities and flags (clean-room zero-trace preserved).
- **Canonical Check & Self-Grade Proof:**
  - `pnpm run check`: exit `0` — `biome check .` (`83` files, `0` warnings/errors), `tsc --noEmit` (`0` errors), `vitest run` (`11/11` files, `90/90` tests passed), `tsup` ESM + DTS build clean.
  - Built-in MCP self-grade (`BUILTIN_MCP_TOOLS`): `100/100` (`A+`, `0` findings).
- **Compiled CLI (`node dist/cli.js`) 6-Flow End-to-End Smoke Proof (self-cleaned `.tmp/phase4-smoke-*`):**
  1. `ingest --format html` (`__NEXT_DATA__`): `sourceKind = "html-extract"` (exit `0`).
  2. `export smoke-html --format yaml`: `1,156` bytes valid `openapi: 3.1.0` (exit `0`).
  3. `compile smoke-html --target mcp-ts --mode meta --min-score 95`: `mode = "meta"`, `toolCount = 3`, `gradeScore = 100` (exit `0`).
  4. `install codex smoke-html`: first run `changed = true`, second run `changed = false` (idempotent TOML `.bak` install, exit `0`).
  5. `grade --stdio`: `score = 100` against live stdio JSON-RPC MCP server (exit `0`).
  6. `eval smoke-html` (`shouldNotTrigger: true`, `toolName: "__none__"`): `passRate = 1` (exit `0`).
- **Status:** `Phase 4 Complete — Stopped at Phase 4 Checkpoint (Next: Phase 5 Gate 2)`

---

## Cycle 3 — Phase 5: Execution & Gate 2 Verification

- **Timestamp:** 2026-12-14
- **Maintenance & Governance Updates:**
  - `architecture/maintenance.md`: updated for Cycle 3 operational runbooks (HTML structured extraction, local BM25 & `--mode meta`, OpenAPI 3.1 export, 8-client installer, `grade --stdio`, `eval --agent`).
  - `ADR-007` (`architecture/decisions.md`) + `.gitleaks.toml`: user-approved commit-pinned `[[allowlists]]` entry (`commits = ["d332064a32f9f10ca70b2e89da7ca9b1a3d8fcc9"]`, `paths = ['''^tests/ingest\.test\.ts$''']`) for synthetic HTML redaction test vector, plus template interpolation in `tests/ingest.test.ts`.
- **Gate 2 Adversarial Review Findings Resolved In-Phase:**
  1. `[HIGH]` `src/compile/install.ts`: added `[[...]]` TOML array-of-tables preservation (plus malformed `[[...` header guard) so trailing `[[projects]]` sections in `codex` `config.toml` are never dropped; verified with regression test in `tests/compile-install.test.ts`.
  2. `[MEDIUM]` `src/ingest/html.ts`: added nested `<table>` depth tracking (ignoring non-table `<table*` prefixes like `<tables>`) matching compiled `sdk-ts`/`mcp-ts` `extractHtmlBlock`.
  3. `[LOW/MEDIUM]` `src/ingest/html.ts`: applied `redactValue(obj)` to assembled `html-table` rows when `redact: true` so sensitive column keys mask cell values; verified with regression test in `tests/ingest.test.ts`.
- **Local Checks vs. Target Acceptance:**

| Gate 2 Dimension                                                            | Status                                                                                              | Evidence                                                                                                                                                                                                                                                                                                                                                                                                                       |
| --------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Local Checks**                                                            | `PASS`                                                                                              | `pnpm run check` exit `0` (`biome check .` 83 files, `tsc --noEmit` 0 errors, `vitest run` `11/11` files / `90/90` tests passed, `tsup` ESM + DTS build clean); `gitleaks detect --source . --no-banner` (`39` commits, `0` leaks); `pnpm audit --prod` (`0` vulnerabilities); `npm pack --dry-run` (`103` files, `307.3 kB`, zero `.env*`/`.tmp/` leaks); Guard the Bar `0` unapproved loosenings.                            |
| **Target Acceptance (Compiled CLI, Runtime & Negative-Path Observability)** | `VERIFIED`                                                                                          | `node dist/cli.js --help` cold-start `280.46 ms` (`<= 500 ms`); Phase 4 6-flow compiled CLI smoke (`ingest --format html`, `export`, `compile --mode meta`, `install codex`, `grade --stdio`, `eval` negative trigger); live negative-path `node dist/cli.js call gate2-neg deleteItem --json` exited `4` with `WRITE_NOT_ALLOWED` + actionable `nextStep` and correlated `<stateRoot>/logs/runtime.jsonl` `call.error` entry. |
| **Target Acceptance (Live Headed Chrome/Edge `--cdp` Co-Pilot Boundary)**   | `NOT PERFORMED (requires interactive Co-Pilot headed Chrome/Edge consent; unchanged since Cycle 1)` | Headed `chrome://inspect/#remote-debugging` consent dialog requires live user interaction; headless Playwright + loopback servers verified in automated suite.                                                                                                                                                                                                                                                                 |

- **Status:** `Cycle 3 Complete — Phase 5 Gate 2 Verified (Stopped for User Release Sign-Off; Deploy Rule Enforced)`
