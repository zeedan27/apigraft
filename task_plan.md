# apigraft — Cycle 2 Task Plan (Track A: Delta S.C.O.P.E.)

> **Rule:** Never edit `src/`, `tools/`, or `tests/` code until Gate 1 passes. Plan and execute one phase/subphase at a time.

---

## Cycle Rollover (from Cycle 1)

- [x] Archive Cycle 1 `task_plan.md` and `progress.md` to `architecture/archive/cycle-01.md`
- [x] Update `AGENTS.md` (`Current Cycle & Phase: Cycle 2 — Track A Delta 1A / Gate 1`)

---

## Phase 1: S — Delta Specification & Gate 1 (Hard Stop)

### Subphase 1A: Delta Functional, Stack & Contract Specification

- [x] Triage all 5 reported WebExtension MV3 / `sdk-ts` / `learn` / `capture` issues against Cycle 1 architecture and policy boundaries
- [x] Lock delta requirements and measurable thresholds in `findings.md` (Issues #1, #2, #3, #5; Issue #4 scoped to observational `SKILL.md` note + Backlog `B-008`, preserving `No Anti-Bot or Auth Bypass` and `GraftSpec` v1.0.0 stability)
- [x] Lock additive `PLAYWRIGHT_BROWSER_MISSING` error code (`retryable: false`, exit code `1`) and `WHEN → THEN` contract in `architecture/schemas.md`
- [x] Zero open `[NEEDS CLARIFICATION: ...]` tags; clean-room zero-trace discipline preserved

### Subphase 1B: Design & UI Specification

- [x] Skipped — headless CLI, SDK compiler, and runtime engine surface unchanged

### Gate 1 Approval (Macro Blueprint — Hard Stop)

- [x] User approves Cycle 2 Macro Blueprint, additive `PLAYWRIGHT_BROWSER_MISSING` contract, and proposed Phase 3 slice breakdown before any `src/`, `tools/`, or `tests/` edits

---

## Phase 2: C — Connections

- [x] Skipped per Track A router — no new dependencies, external services, webhooks, MCP servers, or secrets

---

## Phase 3: O — Organization (Proposed Vertical Slices — `<= 5` code files per slice)

> Detailed TDD steps, seam assertions, and SOP updates will be expanded at Phase 3 entry after Gate 1 approval.

- [x] Pre-Build Consistency Audit (strictly read-only — `0 CRITICAL`, `0 HIGH`, `0 MEDIUM`; logged in `progress.md`)
- [x] **Slice 1: Browser/MV3-Safe & Lint-Clean `sdk-ts` Codegen** (`src/compile/sdk-ts.ts` — 1 code file; SOP: `architecture/compile-and-install.md`; Tests: `tests/compile-install.test.ts`)
  - _Consumes:_ `GraftSpec` v1.0.0 (`src/contracts/graft-spec.ts`), `architecture/compile-and-install.md`.
  - _Produces:_ Browser/MV3-safe `sdk-ts` client (`globalThis.fetch` wrapper + `typeof process !== "undefined"` guard), dead-code-free Biome/strict-`tsc`-clean emitted TypeScript, and observational CORS/`Origin`/`Referer` note in `SKILL.md` for web/HAR specs.
  - _Done Check:_ `tests/compile-install.test.ts` (incl. `this`-bound `fetch`, `process`-absent construction, local Biome + strict `tsc --noUnusedLocals --noUnusedParameters`) + `pnpm run check` pass; adversarial review clean.
- [x] **Slice 2: Single/Multi-Sample Path-ID Parameterization & Semantic `opId` Derivation** (`src/learn/diff-learner.ts` — 1 code file; SOP: `architecture/learn.md`; Tests: `tests/learn.test.ts`)
  - _Consumes:_ `NormalizedExchange` (`src/learn/har.ts`), `normalizeResource`/`dedupeOpId` (`src/ingest/index.ts`), `architecture/learn.md`.
  - _Produces:_ `isIdLikeSegment`, `parameterizeSinglePath` (`{id}`/`{id2}` `location: "path"` on `< 3`-example synthesis), and `deriveResourceAndOpId` (strips leading `api`/`rest`/`graphql`/`v\d+` prefixes across both single- and multi-example paths).
  - _Done Check:_ `tests/learn.test.ts` (single-sample HAR IDs, kebab-case slug preservation, UUID/ObjectId/multi-int IDs, multi-example `get_item`) + `pnpm run check` pass; adversarial review clean.
- [x] **Slice 3: `PLAYWRIGHT_BROWSER_MISSING` Contract & System Browser Channel Fallback** (`src/contracts/envelopes.ts`, `src/learn/browser-capture.ts`, `src/runtime/healer.ts`, `src/cli-commands.ts` — 4 code files; SOP: `architecture/learn.md`; Tests: `tests/contracts-storage.test.ts`, `tests/learn.test.ts`, `tests/runtime.test.ts`, `tests/polish-phase4.test.ts`)
  - _Consumes:_ `ApigraftErrorCodeSchema` (`architecture/schemas.md`), `playwright-core` `LaunchOptions.channel`.
  - _Produces:_ `PLAYWRIGHT_BROWSER_MISSING` (`exitCode: 1`, `retryable: false`), `--channel <channel>` on `apigraft capture` and `apigraft heal`, automatic headless `msedge` → `chrome` fallback when default Chromium binary is missing, and clean propagation through Tier 3 `healOperation`.
  - _Done Check:_ Contract, browser-capture, healer, and CLI tests + `pnpm run check` pass; adversarial review clean.
- [x] Pre-Checkpoint Convergence Audit (append-only) & Phase 3 Checkpoint (`Converged` — 0 gaps; logged in `progress.md`)

---

## Phase 4: P — Polish (Headless CLI, Shipped Skill, Generated `SKILL.md` & MCP Self-Grade)

- [x] Polish `skills/apigraft/SKILL.md` (retained Biome-compatible frontmatter formatting, added `--channel <channel>` on `capture` and `PLAYWRIGHT_BROWSER_MISSING` in exit code `1` list)
- [x] Verify compiled CLI (`node dist/cli.js`) `--help`, `capture --help`, `heal --help`, and negative-path `--channel "   " --json` (`exit 2`, `VALIDATION_ERROR`)
- [x] Verify compiled CLI end-to-end `learn` (single-sample ID HAR) → `compile --target sdk-ts` (`SKILL.md` observational browser/CORS note + zero secrets + `src/client.ts` MV3-safe wrapper)
- [x] Verify built-in MCP self-grade `100/100` (`A+`, `0` findings) and full `pnpm run check` pass
- [x] Flush Phase 4 proof in `progress.md`, update `AGENTS.md`, commit, and stop at Phase 4 Checkpoint

---

## Phase 5: E — Execution & Gate 2

- [x] Update `architecture/maintenance.md` with Cycle 2 `PLAYWRIGHT_BROWSER_MISSING` / `--channel` / `msedge` → `chrome` fallback triage note
- [x] Run canonical `pnpm run check` (`biome check .`, `tsc --noEmit`, `vitest run`, `tsup`)
- [x] Run security & packaging checks: `gitleaks detect --source . --no-banner`, `pnpm audit --prod`, `npm pack --dry-run`
- [x] Run live compiled CLI (`node dist/cli.js`) cold-start (`<= 500 ms`) and end-to-end negative-path observability proof (actionable CLI error + correlated `<stateRoot>/logs/runtime.jsonl` entry)
- [x] Run final fresh-context read-only adversarial review + Guard the Bar audit across Cycle 2 delta (`ecdede9..HEAD`)
- [x] Record separate `Local Checks` vs. `Target Acceptance` in `progress.md`, update `AGENTS.md`, commit cleanly, and stop for user sign-off (Deploy Rule: no unapproved push/publish)
