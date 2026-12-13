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
