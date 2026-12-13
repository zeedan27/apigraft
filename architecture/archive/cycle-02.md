# apigraft — Cycle 2 Archive

## Archived `task_plan.md` (Cycle 2)

> **Rule:** Never edit `src/`, `tools/`, or `tests/` code until Gate 1 passes. Plan and execute one phase/subphase at a time.

---

### Cycle Rollover (from Cycle 1)

- [x] Archive Cycle 1 `task_plan.md` and `progress.md` to `architecture/archive/cycle-01.md`
- [x] Update `AGENTS.md` (`Current Cycle & Phase: Cycle 2 — Track A Delta 1A / Gate 1`)

---

### Phase 1: S — Delta Specification & Gate 1 (Hard Stop)

#### Subphase 1A: Delta Functional, Stack & Contract Specification

- [x] Triage all 5 reported WebExtension MV3 / `sdk-ts` / `learn` / `capture` issues against Cycle 1 architecture and policy boundaries
- [x] Lock delta requirements and measurable thresholds in `findings.md` (Issues #1, #2, #3, #5; Issue #4 scoped to observational `SKILL.md` note + Backlog `B-008`, preserving `No Anti-Bot or Auth Bypass` and `GraftSpec` v1.0.0 stability)
- [x] Lock additive `PLAYWRIGHT_BROWSER_MISSING` error code (`retryable: false`, exit code `1`) and `WHEN → THEN` contract in `architecture/schemas.md`
- [x] Zero open `[NEEDS CLARIFICATION: ...]` tags; clean-room zero-trace discipline preserved

#### Subphase 1B: Design & UI Specification

- [x] Skipped — headless CLI, SDK compiler, and runtime engine surface unchanged

#### Gate 1 Approval (Macro Blueprint — Hard Stop)

- [x] User approves Cycle 2 Macro Blueprint, additive `PLAYWRIGHT_BROWSER_MISSING` contract, and proposed Phase 3 slice breakdown before any `src/`, `tools/`, or `tests/` edits

---

### Phase 2: C — Connections

- [x] Skipped per Track A router — no new dependencies, external services, webhooks, MCP servers, or secrets

---

### Phase 3: O — Organization (Proposed Vertical Slices — `<= 5` code files per slice)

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

### Phase 4: P — Polish (Headless CLI, Shipped Skill, Generated `SKILL.md` & MCP Self-Grade)

- [x] Polish `skills/apigraft/SKILL.md` (retained Biome-compatible frontmatter formatting, added `--channel <channel>` on `capture` and `PLAYWRIGHT_BROWSER_MISSING` in exit code `1` list)
- [x] Verify compiled CLI (`node dist/cli.js`) `--help`, `capture --help`, `heal --help`, and negative-path `--channel "   " --json` (`exit 2`, `VALIDATION_ERROR`)
- [x] Verify compiled CLI end-to-end `learn` (single-sample ID HAR) → `compile --target sdk-ts` (`SKILL.md` observational browser/CORS note + zero secrets + `src/client.ts` MV3-safe wrapper)
- [x] Verify built-in MCP self-grade `100/100` (`A+`, `0` findings) and full `pnpm run check` pass
- [x] Flush Phase 4 proof in `progress.md`, update `AGENTS.md`, commit, and stop at Phase 4 Checkpoint

---

### Phase 5: E — Execution & Gate 2

- [x] Update `architecture/maintenance.md` with Cycle 2 `PLAYWRIGHT_BROWSER_MISSING` / `--channel` / `msedge` → `chrome` fallback triage note
- [x] Run canonical `pnpm run check` (`biome check .`, `tsc --noEmit`, `vitest run`, `tsup`)
- [x] Run security & packaging checks: `gitleaks detect --source . --no-banner`, `pnpm audit --prod`, `npm pack --dry-run`
- [x] Run live compiled CLI (`node dist/cli.js`) cold-start (`<= 500 ms`) and end-to-end negative-path observability proof (actionable CLI error + correlated `<stateRoot>/logs/runtime.jsonl` entry)
- [x] Run final fresh-context read-only adversarial review + Guard the Bar audit across Cycle 2 delta (`ecdede9..HEAD`)
- [x] Record separate `Local Checks` vs. `Target Acceptance` in `progress.md`, update `AGENTS.md`, commit cleanly, and stop for user sign-off (Deploy Rule: no unapproved push/publish)

---

## Archived `progress.md` (Cycle 2)

### Cycle 2 — Track A: Context Sync, Delta 1A Specification & Gate 1

- **Timestamp:** 2026-12-13
- **Track Routing:** **Track A (Delta S.C.O.P.E.)** — required because adding `PLAYWRIGHT_BROWSER_MISSING` extends the canonical `ApigraftErrorCode` contract in `architecture/schemas.md`.
- **5-Issue Triage:**
  1. `sdk-ts` `Illegal invocation` on default `fetch` in browsers/MV3 workers (+ unguarded `process.env`): **In Scope — Slice 1**.
  2. `apigraft learn` literal path IDs in `< 3`-example synthesis and generic `api` resource / `opId`s: **In Scope — Slice 2**.
  3. Dead code & lint noise in generated `sdk-ts` (`authToken`, `let path`, dead `cookies`, `+` concat, `headers["Cookie"]`): **In Scope — Slice 1**.
  4. `Origin`/`Referer` sensitivity hint for browser-extension targets: **Scoped to observational `SKILL.md` note (Slice 1) + Backlog `B-008`** — no `GraftSpec` v1.0.0 schema change and no MV3 DNR header-spoofing/bypass generation.
  5. `apigraft capture` missing Playwright binary UX (`INTERNAL_ERROR` → `PLAYWRIGHT_BROWSER_MISSING` + `--channel` + headless `msedge`/`chrome` fallback): **In Scope — Slice 3**.
- **Law & Planning Docs Updated:**
  - `architecture/archive/cycle-01.md` (Cycle 1 archived)
  - `AGENTS.md` (Cycle 2 status updated)
  - `findings.md` (Delta requirements, `sdk-ts` hygiene/browser threshold, Backlog `B-008`)
  - `architecture/schemas.md` (Additive `PLAYWRIGHT_BROWSER_MISSING` error code & `WHEN → THEN` contract)
  - `task_plan.md` (Cycle 2 Track A Macro Blueprint with 3 proposed vertical slices)
- **Baseline Check:** `pnpm run check:fast` passed (`biome check .` 78 files, `tsc --noEmit` 0 errors).
- **Status:** `Gate 1 Approved — Proceeding to Phase 3 Batch 1 (Slices 1–2)`

### Cycle 2 — Phase 3: Pre-Build Consistency Audit

- **Timestamp:** 2026-12-13
- **Scope:** Read-only cross-artifact check across `AGENTS.md`, `findings.md`, `architecture/schemas.md`, and Cycle 2 `task_plan.md`.
- **Findings:**
  - `CRITICAL`: `0` (all 3 slices `<= 5` code files; zero external repo traces; protected configs untouched; no anti-bot/DNR bypass generation).
  - `HIGH`: `0` (every delta requirement and additive `PLAYWRIGHT_BROWSER_MISSING` contract maps cleanly to Slices 1–3 with explicit `Consumes / Produces / Done Check` seams; zero `[NEEDS CLARIFICATION]` markers).
  - `MEDIUM`: `0` (no unmapped slices or cross-artifact drift).
- **Status:** `Consistency Audit Passed — Starting Batch 1 (Slices 1–2)`

#### Slice 1: Browser/MV3-Safe & Lint-Clean `sdk-ts` Codegen

- **Files:** `architecture/compile-and-install.md`, `src/compile/sdk-ts.ts`, `tests/compile-install.test.ts`
- **Adversarial Review:** Caught and fixed Biome 80-col line wrapping on `authToken`, bearer/cookie-vault ternaries, `path.replace(...)` (width-aware single/multi-line), `headers`/`cookies`, extended `biome check` + strict `tsc` assertions to authenticated `makePetStoreSpec()` + `har-capture` `SKILL.md` note, and added `&& process.env` guard for minimal browser `process` shims. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 79 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 65/65 tests across 11 files; `tsup` ESM + DTS build succeeded).

#### Slice 2: Single/Multi-Sample Path-ID Parameterization & Semantic `opId` Derivation

- **Files:** `architecture/learn.md`, `src/learn/diff-learner.ts`, `tests/learn.test.ts`
- **Adversarial Review:** Caught and fixed all 6 findings: `normalizeOpId` wrapping in `deriveResourceAndOpId` (fixes dotted single segments and `> 64`-char deep paths), `Number.isSafeInteger` guards in `parameterizeSinglePath` and `inferPrimitiveSchema` (keeps Snowflake IDs as `string`), leading-only `v\d+` stripping (preserves `/api/schema/v2`), `isIdLikeSegment` check when `unique.size === 1` across `>= 3` exchanges, `!hasPathParam` guard on `-list`/`-search`, and digit-bearing lowercase kebab-case slug exclusion (`migrate-v1-to-v2-3`). Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 79 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 66/66 tests across 11 files; `tsup` ESM + DTS build succeeded).

#### Slice 3: `PLAYWRIGHT_BROWSER_MISSING` Contract & System Browser Channel Fallback

- **Files:** `architecture/learn.md`, `src/contracts/envelopes.ts`, `src/learn/browser-capture.ts`, `src/runtime/healer.ts`, `src/cli-commands.ts`, `tests/contracts-storage.test.ts`, `tests/learn.test.ts`, `tests/runtime.test.ts`, `tests/polish-phase4.test.ts`
- **Adversarial Review:** Spec pass clean (0 findings). Standards pass caught and we fixed all 3 findings: narrowed `isMissingPlaywrightPackageError` to avoid false-positive classification of missing transitive deps inside `playwright-core`, rejected whitespace-only `channel` with `VALIDATION_ERROR` on direct library calls (matching CLI), and added test assertions for `cause` preservation, `connectOverCDP` error passthrough, and `heal --channel "   "`. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 79 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 69/69 tests across 11 files; `tsup` ESM + DTS build succeeded).

### Cycle 2 — Phase 3: Pre-Checkpoint Convergence Audit

- **Timestamp:** 2026-12-13
- **Commits:** `ff67cde` (Slice 1), `2ba6474` (Slice 2), `8cff401` (Slice 3)
- **Coverage Against Locked Law Docs (`AGENTS.md`, `findings.md`, `architecture/schemas.md`, `task_plan.md`):**
  - Issue #1 (`sdk-ts` MV3/browser `globalThis.fetch` wrapper + `process.env` guard): `Converged` (`ff67cde`, `tests/compile-install.test.ts`).
  - Issue #2 (`diff-learner.ts` single/multi-sample path-ID parameterization & semantic `opId`s): `Converged` (`2ba6474`, `tests/learn.test.ts`).
  - Issue #3 (`sdk-ts` dead-code-free Biome/strict-`tsc`-clean emitted code): `Converged` (`ff67cde`, `tests/compile-install.test.ts`).
  - Issue #4 (observational CORS/`Origin`/`Referer` `SKILL.md` note + Backlog `B-008`, zero DNR/bypass generation): `Converged` (`ff67cde`, `findings.md`).
  - Issue #5 (`PLAYWRIGHT_BROWSER_MISSING` contract, `--channel <channel>` on `capture`/`heal`, headless `msedge` → `chrome` fallback, Tier 3 propagation): `Converged` (`8cff401`, `tests/contracts-storage.test.ts`, `tests/learn.test.ts`, `tests/runtime.test.ts`, `tests/polish-phase4.test.ts`).
- **Gaps:** `0 missing`, `0 partial`, `0 contradicts`, `0 unrequested`. Guard the Bar: 0 violations.
- **Status:** `Converged — Phase 3 Checkpoint Reached (Awaiting User Approval for Phase 4)`

### Cycle 2 — Phase 4: P — Polish

- **Timestamp:** 2026-12-13
- **Outward-Facing Skill (`skills/apigraft/SKILL.md`):** Added `[--channel <channel>]` to `apigraft capture` workflow and `PLAYWRIGHT_BROWSER_MISSING` to Exit Code `1`. Retained blank line after opening `---` to keep Biome's markdown formatter green without editing `biome.json` (Guard the Bar).
- **Full Check & Built-in MCP Self-Grade:** `pnpm run check` passed (`biome check .` 79 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 69/69 tests across 11 files, incl. `tests/polish-phase4.test.ts` `100/100` `A+` with `0` findings; `tsup` ESM + DTS build succeeded). Note: first run hit a transient `Error: bad port` flake in `tests/server-cli.test.ts:204`; clean rerun passed 69/69.
- **Compiled Binary Smoke (`node dist/cli.js`):** Verified `--help` (`Quick Start:`, `Exit Codes:`), `capture --help` & `heal --help` (`--channel <channel>`), negative-path `capture https://example.com --channel "   " --json` (exit `2`, `VALIDATION_ERROR`, non-empty `nextStep`), and end-to-end single-sample `learn` → `compile --target sdk-ts` (`pathTemplate: "/api/message/{id}"`, `opId: "get_message"` / `"generate_email"`, `SKILL.md` contains `Browser / WebExtension Note`, `src/client.ts` uses `(input, init) => globalThis.fetch(input, init)` and omits `authToken`).
- **Status:** `Phase 4 Complete — Stopped at Phase 4 Checkpoint (Awaiting User Approval for Phase 5)`

### Cycle 2 — Phase 5: E — Execution & Gate 2

- **Timestamp:** 2026-12-13
- **Maintenance Runbook (`architecture/maintenance.md`):** Updated to Cycle 2 and added `PLAYWRIGHT_BROWSER_MISSING` / `--channel` / `msedge` → `chrome` fallback triage guidance.
- **`Local Checks`: `PASS`**
  - `pnpm run check`: `biome check .` 79 files (0 errors/warnings), `tsc --noEmit` (0 errors), `vitest run` `69/69` tests across 11 files, `tsup` ESM + DTS build succeeded.
  - `gitleaks detect --source . --no-banner`: 26 commits scanned (~792.53 KB), `no leaks found`.
  - `pnpm audit --prod`: `No known vulnerabilities found`.
  - `npm pack --dry-run`: `apigraft-0.1.0.tgz`, 91 files (`README.md`, `dist/`, `package.json`, `skills/apigraft/SKILL.md`), 244.1 kB packed / 1.0 MB unpacked, zero `.env*` or `.tmp/` files.
  - Final read-only adversarial review (`ecdede9..HEAD`): 0 Spec findings, 0 Guard-the-Bar violations, 0 external repo traces, 0 secret leaks, 0 DNR/bypass code; 4 non-blocking Low–Medium Standards findings parked as Backlog `B-009`–`B-012` in `findings.md`.
- **`Target Acceptance`: `VERIFIED`**
  - Compiled CLI cold-start (`node dist/cli.js --help`): `454 ms`, `350 ms`, `419 ms` (all `<= 500 ms`; note initial parallel run under `npm pack` contention hit `658 ms`).
  - Live negative-path observability proof: `node dist/cli.js call missing-spec missing-op --state-root .tmp/gate2-state --json` exited `2` with actionable `SPEC_NOT_FOUND` JSON envelope and wrote correlated `call.error` entry to `<stateRoot>/logs/runtime.jsonl`.
  - Live negative-path flag proof: `node dist/cli.js capture https://example.com --channel "   " --json` exited `2` with `VALIDATION_ERROR` JSON envelope.
  - Compiled `learn` → `compile --target sdk-ts` smoke verified in Phase 4 (`pathTemplate: "/api/message/{id}"`, `SKILL.md` browser note, MV3-safe `globalThis.fetch` wrapper).
  - Headed Chrome `--cdp` user-consent prompt: `N/A — unchanged since Cycle 1 verified`.
- **Deploy Rule:** No `git push` or `npm publish` executed; working tree clean and awaiting user approval.
- **Status:** `Cycle 2 Complete — Gate 2 Verified (Awaiting User Sign-Off)`
