# apigraft — Cycle 1 Archive

## Archived `task_plan.md` (Cycle 1)

> **Rule:** Never write `src/` or `tools/` code until Gate 1 passes. Plan and execute one phase/subphase at a time.

---

### Phase 0: Initialization (Mandatory Setup)

- [x] Verify local toolchains (Node `v26.13.0`, npm `11.20.0`, pnpm `11.5.1`, Python `3.14.2`, uv `0.13.7`, git `2.52.0`)
- [x] Verify Universal Core Skills (`scope`, `verification-before-completion`, `systematic-debugging`, `test-driven-development`, `requesting-code-review`)
- [x] Initialize git (`git init`) and hygiene files (`.gitignore`, `.env.example`)
- [x] Create root `AGENTS.md` constitution (from `AGENTS.template.md`, no frontmatter)
- [x] Create project memory files (`task_plan.md`, `findings.md`, `progress.md`)
- [x] Initialize law documents (`architecture/schemas.md`, `architecture/decisions.md`, `architecture/maintenance.md`)

---

### Phase 1: S — Specification (Vision & Logic)

#### Subphase 1A: Functional, Stack & Data Specification

- [x] Lock product vision, personas, core pipeline, non-goals, and net-new capabilities in `findings.md`
- [x] Lock Tier (`T1 Production`), core stack (`TypeScript 5.x`, `Node >= 22.13`, `pnpm`, `Zod`, `@modelcontextprotocol/sdk`, `Commander`, `YAML`, `GraphQL`, `Playwright-core`, `Vitest`, `Biome`, `tsup`), and 12-Layer Decision Table in `findings.md`
- [x] Define Canonical Operation IR (`GraftSpec` v1.0.0), runtime/heal contracts, SDK/MCP compiler contracts, 16-rule Grader (`G01`–`G16`), Eval/Diff schemas, Vault envelope, and Observable Contract Semantics in `architecture/schemas.md`
- [x] Complete T1+ Threat Sketch in `findings.md` (Redaction Firewall, SSRF/DNS-rebinding, prompt-injection framing, path containment, loopback CSRF, two-tier AI caps)
- [x] Pass Spec Quality Check ("Unit Tests for English"); zero open `[NEEDS CLARIFICATION: ...]` tags; zero external repo traces
- [x] **Phase 1A Checkpoint:** Functional, stack, and schema specification locked (`go with recommended choices`)

#### Subphase 1B: Design & UI Specification

- [x] Skipped — Cycle 1 is headless (CLI, Library, Built-in MCP, Loopback REST/OpenAPI/Mock Server, Agent Skill); interactive UI deferred to Backlog `B-001`

#### Gate 1 Approval (Macro Blueprint — Hard Stop)

- [x] Subphase 1A locked (`findings.md`, `architecture/schemas.md`, `architecture/decisions.md`)
- [x] Subphase 1B skipped (headless surface confirmed)
- [x] User approves Macro Blueprint before any `src/` or `tools/` code is written

---

### Phase 2: C — Connections (Connectivity, Tooling & Handshakes)

- [x] Scaffold `package.json`, `tsconfig.json`, `biome.json`, `vitest.config.ts`, `tsup.config.ts`, and update `.gitignore`
- [x] Install locked stack dependencies via `pnpm` and record resolved versions
- [x] Create minimal bootstrap entrypoints (`src/index.ts`, `src/cli.ts`) and Phase 2 handshake suite (`tests/handshake.test.ts`)
- [x] Enable `.agents/hooks.json` (`config-protection`, `typecheck-at-stop`) and keyless `.agents/mcp_config.json`
- [x] Run canonical `pnpm run check`, compiled CLI `--version` smoke, and zero-trace audit; commit baseline and stop at Phase 2 Checkpoint

---

### Phase 3: O — Organization (The 3-Layer Build)

- [x] Pre-Build Consistency Audit (`0 CRITICAL`, `0 HIGH`, `0 MEDIUM` gaps; logged in `progress.md`)

#### Vertical Feature Slices (`<= 5` code files per slice)

- [x] **Slice 1: Canonical Contracts, Error Envelopes & Atomic Spec Store** (`src/contracts/graft-spec.ts`, `src/contracts/envelopes.ts`, `src/storage/paths.ts`, `src/storage/spec-store.ts` — 4 files)
  - _Consumes:_ `architecture/schemas.md`, `zod@4.6.7`.
  - _Produces:_ Single canonical Zod schemas + `z.infer` types + `z.toJSONSchema`, `ApigraftError` + exit-code map, `assertSafePath` portable containment, atomic revisioned `SpecStore`.
  - _Done Check:_ `tests/contracts-storage.test.ts` + `pnpm run check` pass; adversarial review clean.
- [x] **Slice 2: Security Containment — Redaction Firewall, Vault, SSRF Guard & Logger/Budget** (`src/security/redaction.ts`, `src/security/vault.ts`, `src/security/ssrf.ts`, `src/security/logger.ts` — 4 files)
  - _Consumes:_ Slice 1 (`ApigraftError`, `VaultEnvelopeSchema`, `assertSafePath`, `GraftSpec`).
  - _Produces:_ `redactValue`/`assertNoSecretsInSpec`, `SealedVault` (`scrypt` + `aes-256-gcm`), `isBlockedIp`/`safeFetch` (connection-time IP + redirect guard), `RuntimeLogger`, `AiBudgetGuard`.
  - _Done Check:_ `tests/security.test.ts` + `pnpm run check` pass; adversarial review + blind pass clean.
- [x] **Slice 3: Static & Spec Ingestion** (`src/ingest/{openapi,graphql,brief,codebase,index}.ts` — 5 files)
  - _Consumes:_ Slices 1–2 (`GraftSpecSchema`, `assertNoSecretsInSpec`, `safeFetch`, `SpecStore`).
  - _Produces:_ Deterministic zero-LLM ingestion for OpenAPI 3.x/Swagger 2.0, GraphQL SDL, `brief.yaml`, and TS/Python route scanners with `--include`/`--exclude` glob scoping.
- [x] **Slice 4: Web Traffic Learning & HAR/Browser Capture** (`src/learn/{har,diff-learner,browser-capture,index}.ts` — 4 files)
  - _Consumes:_ Slices 1–2 (`GraftSpecSchema`, `redactValue`, `assertNoSecretsInSpec`, `safeFetch`, `SpecStore`).
  - _Produces:_ HAR 1.2 parser, multi-example diff learner (2+ learn + 1 verify), lazy `playwright-core` / `--cdp` capture with `CHALLENGE_BLOCKED` / `AUTH_REQUIRED` hard stops.
- [x] **Slice 5: Tiered Self-Healing Runtime** (`src/runtime/{projection,rate-limit,executor,healer,index}.ts` — 5 files)
  - _Consumes:_ Slices 1, 2, 4 (`SpecStore`, `SealedVault`, `safeFetch`, `RuntimeLogger`, `diff-learner`/`browser-capture`).
  - _Produces:_ Tier 1 HTTP → Tier 2 rescan → Tier 3 browser execution, `--fields` projection, `32 KB` cap + `result <cursorId>` store, `--changes` diffing, atomic heal promotion.
- [x] **Slice 6: Deterministic 16-Rule MCP Grader & Contract Drift Differ** (`src/grade/{rules,formatters,target}.ts`, `src/diff/index.ts` — 4 files)
  - _Consumes:_ Slice 1 (`GradeReportSchema`, `SpecDiffReportSchema`, `GraftSpec`), `@modelcontextprotocol/sdk`.
  - _Produces:_ `gradeTools` (`G01`–`G16`), SVG/shields/markdown/JSON formatters, stdio/HTTP/folder/`tools.json` target loader, `diffSpecs` (`--fail-on-breaking`).
- [x] **Slice 7: Multi-Target SDK/MCP Compiler & Client Installer** (`src/compile/{sdk-ts,sdk-py,mcp-ts,mcp-py,install}.ts` — 5 files)
  - _Consumes:_ Slices 1, 2, 6 (`GraftSpec`, `assertSafePath`, `gradeTools`).
  - _Produces:_ Standalone `sdk-ts`, `sdk-py`, `mcp-ts`, `mcp-py` packages (CRUD grouping, `SKILL.md`, `/.well-known/mcp.json`, `eval_cases.json`), idempotent client installer with `.bak` backup.
- [x] **Slice 8: Live Eval + Closed-Loop Auto-Heal & Offline Mock Sandbox** (`src/eval/{direct,agent,index}.ts`, `src/mock/server.ts` — 4 files)
  - _Consumes:_ Slices 1, 2, 5, 6 (`EvalReportSchema`, `AiBudgetGuard`, `healer`, `diffSpecs`).
  - _Produces:_ Direct + `--agent` eval runner with closed-loop `--auto-heal`, deterministic `127.0.0.1` HTTP + MCP mock server.
- [x] **Slice 9: Built-in MCP Server, Loopback REST/OpenAPI Server, Full CLI & Agent Skill** (`src/server/{mcp-server,http-server}.ts`, `src/cli-commands.ts`, `src/cli.ts`, `src/index.ts`, `skills/apigraft/SKILL.md` — 5 code files + skill)
  - _Consumes:_ Slices 1–8.
  - _Produces:_ Built-in `apigraft mcp` (`>= 90/100` self-grade), loopback `apigraft serve` (`127.0.0.1`, `/healthz/*`, `/openapi.json`, bearer auth), full CLI commands, library exports, Agent Skill.
- [x] Pre-Checkpoint Convergence Audit (`Converged` logged in `progress.md`)

---

### Phase 4: P — Polish (Refinement, Ergonomics & Quality Gates)

- [x] **Step 1:** Expand Phase 4 checklist in `task_plan.md`
- [x] **Step 2:** Polish CLI cold-start latency (`<= 500 ms` via lazy dynamic subcommand imports), strict integer/enum flag validation with actionable `nextStep`, consistent `--json` error envelopes for `CommanderError`, and root help quick-start + exit-code legend (`src/cli-commands.ts`)
- [x] **Step 3:** Polish generated `SKILL.md` YAML frontmatter + target-specific quick-start snippets (`src/compile/sdk-ts.ts`) and repo `skills/apigraft/SKILL.md`
- [x] **Step 4:** Add Phase 4 regression tests (`tests/polish-phase4.test.ts`) covering negative-path flag validation, `CommanderError --json`, root `--help`, `generateSkillMd` targets, and `BUILTIN_MCP_TOOLS` `100/100` (`A+`) self-grade
- [x] **Step 5:** Verify `pnpm run check`, 3-run `node dist/cli.js --help` cold-start benchmark (`<= 500 ms`), live CLI smoke commands, and zero-trace clean-room scan
- [x] **Step 6:** Flush `task_plan.md`, `progress.md`, and `AGENTS.md`, commit named files, and stop at Phase 4 Checkpoint

---

### Phase 5: E — Execution (Gate 2, CI/CD & Handoff)

- [x] **Step 1:** Expand Phase 5 checklist and Co-Pilot Live Verification table in `task_plan.md`
- [x] **Step 2:** Add pinned GitHub Actions CI (`.github/workflows/ci.yml` with 40-char SHAs), complete `.env.example`, and scope npm `"files"` in `package.json`
- [x] **Step 3:** Finalize `architecture/maintenance.md` (operational runbooks, release & rollback procedures, secret rotation, and Deferred layer revisit triggers)
- [x] **Step 4:** Execute Gate 2 automated verifications (`pnpm run check`, `gitleaks detect`, `pnpm audit --prod`, `npm pack --dry-run`, and live compiled CLI negative-path + JSONL log observability proof)
- [x] **Step 5:** Run final read-only adversarial code review (`requesting-code-review`) on Phase 4–5 changes
- [x] **Step 6:** Record Gate 2 proof (`Local Checks` vs. `Target Acceptance`) in `progress.md`, update `AGENTS.md`, commit named files, and stop for Co-Pilot / release sign-off

#### Co-Pilot Live Verification Checklist (OS / Browser Boundary)

| Boundary                          | User Action on Compiled App                                                                                                                                                        | Expected UI / OS Behavior                                                                                                     | Live Log / Telemetry Evidence Inspected by Agent                                                                                                                     | Status                          |
| --------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------- |
| Headed Chrome/Edge `--cdp` attach | Launch Chromium/Edge with remote debugging enabled (`--remote-debugging-port=9222`), then run `node dist/cli.js capture <url> --cdp http://127.0.0.1:9222 --spec-id <slug> --json` | CDP attaches, `capture` records JSON API traffic, strips bearer token into `authRef`, and persists `<slug>` `GraftSpec` rev 1 | Verified live with `Edg/158.0.4370.61` (`list_api` captured, zero raw tokens in `spec.json`, `vault set` + `call` succeeded at Tier 1, `call.ok` in `runtime.jsonl`) | `VERIFIED (Microsoft Edge CDP)` |

---

## Archived `progress.md` (Cycle 1)

### Cycle 1 — Phase 0: Initialization

- **Timestamp:** 2026-12-10
- **Verified Local Toolchains:**
  - Node: `v26.13.0`
  - npm: `11.20.0`
  - pnpm: `11.5.1`
  - Python: `3.14.2`
  - uv: `0.13.7`
  - git: `2.52.0.windows.1`
- **Verified Universal Core Skills (5/5):** `scope`, `verification-before-completion`, `systematic-debugging`, `test-driven-development`, `requesting-code-review` (`context7` MCP available).
- **Created Files:**
  - `.gitignore`, `.env.example`
  - `AGENTS.md`
  - `task_plan.md`, `findings.md`, `progress.md`
  - `architecture/schemas.md`, `architecture/decisions.md`, `architecture/maintenance.md`
- **Status:** `Phase 0 Complete — Ready for Subphase 1A`

### Cycle 1 — Subphase 1A: Functional, Stack & Data Specification

- **Timestamp:** 2026-12-10
- **Locked Choices:**
  - **Tier & Distribution:** `T1 Production` — Local-first CLI, ESM library, built-in stdio/HTTP MCP server, loopback REST + OpenAPI 3.1 + Mock server, and Agent Skill (`skills/apigraft/SKILL.md`).
  - **Core Stack:** TypeScript 5.x (Node `>= 22.13`, ESM), `pnpm`, `zod`, `@modelcontextprotocol/sdk`, `commander`, `yaml`, `graphql`, `playwright-core` (lazy), `vitest`, `@biomejs/biome`, `tsup`.
  - **Compiled Targets:** `sdk-ts`, `sdk-py`, `mcp-ts`, `mcp-py`.
  - **Surface:** Headless (Subphase 1B skipped; UI deferred to Backlog `B-001`).
- **Artifacts Locked:**
  - `AGENTS.md` updated with Project Facts and clean-room zero-trace rule (`< 200` lines, `< 16 KB`).
  - `findings.md` rewritten with product vision, measurable thresholds, 12-Layer Decision Table, T1+ Threat Sketch, and Backlog (`B-001`–`B-005`).
  - `architecture/schemas.md` populated with `GraftSpec` v1.0.0, `CallEnvelope`, standardized error/exit codes, `CompileManifest`, 16-rule Grader (`G01`–`G16`), `EvalReport`, `SpecDiffReport`, `VaultEnvelope`, and Observable Contract Semantics.
  - `architecture/decisions.md` updated with `ADR-001` through `ADR-004`.
- **Verification:**
  - Spec Quality Check passed; `0` `[NEEDS CLARIFICATION]` markers remain.
  - Zero-trace clean-room scan verified across workspace.
  - Hard Halt respected: `0` files created in `src/`, `tools/`, or `tests/`.
- **Status:** `Stopped at Gate 1 — Awaiting User Approval`

### Cycle 1 — Phase 2: Connections & Handshakes

- **Timestamp:** 2026-12-10
- **Installed Package Versions (`pnpm-lock.yaml`):**
  - Runtime: `zod@4.6.7`, `@modelcontextprotocol/sdk@1.32.2`, `commander@15.1.0`, `yaml@2.9.1`, `graphql@17.1.0`
  - Optional: `playwright-core@1.65.2`
  - Dev: `typescript@5.9.3`, `@types/node@26.6.11`, `@biomejs/biome@2.6.10`, `vitest@5.1.2`, `@vitest/coverage-v8@5.1.2`, `tsup@9.0.0`, `tsx@4.23.15`
- **Tooling & Hooks:**
  - `.agents/hooks.json`: `config-protection` (`PreToolUse`) + `typecheck-at-stop` (`Stop`)
  - `.agents/mcp_config.json`: keyless `context7` remote HTTP MCP endpoint
- **Verification:**
  - `pnpm run check`: passed (`biome check .` 18 files, `tsc --noEmit` 0 errors, `vitest run` 6/6 handshake tests passed, `tsup` ESM + DTS build succeeded)
  - Compiled CLI smoke: `node dist/cli.js --version` → `0.1.0`
  - Zero-trace clean-room scan: passed (`ZERO_TRACES_VERIFIED`)
- **Status:** `Phase 2 Complete — Awaiting User Confirmation for Phase 3`

### Cycle 1 — Phase 3: Pre-Build Consistency Audit

- **Timestamp:** 2026-12-10
- **Scope:** Read-only cross-artifact check across `AGENTS.md`, `findings.md`, `architecture/schemas.md`, `architecture/decisions.md`, and the 9-slice `task_plan.md`.
- **Findings:**
  - `CRITICAL`: `0` (all 9 slices `<= 5` code files; zero external repo traces; single Zod artifact; protected configs untouched).
  - `HIGH`: `0` (all CLI commands, 16 grader rules `G01`–`G16`, 12-layer standards, and 7 threat mitigations map cleanly to acyclic seams `1 -> 2 -> {3,4,6} -> 5 -> {7,8} -> 9`).
  - `MEDIUM`: `0` (no unmapped slices or cross-artifact drift).
- **Status:** `Consistency Audit Passed — Proceeding to Batch 1 (Slices 1 & 2)`

#### Slice 1: Canonical Contracts, Error Envelopes & Atomic Spec Store

- **Files:** `architecture/contracts-and-storage.md`, `src/contracts/graft-spec.ts`, `src/contracts/envelopes.ts`, `src/storage/paths.ts`, `src/storage/spec-store.ts`, `tests/contracts-storage.test.ts`
- **Adversarial Review:** Caught and fixed `createdAt`/`updatedAt` ISO datetime validation, `http:`/`https:` `baseUrl` refinement, dangling-symlink traversal in `assertSafePath`, atomic `revPath` rollback cleanup in `SpecStore.save`, and negative-path `SpecStore` tests. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 24 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 11/11 tests passed; `tsup` ESM + DTS build succeeded).

#### Slice 2: Security Containment — Redaction Firewall, Vault, SSRF Guard & Logger/Budget

- **Files:** `architecture/security.md`, `src/security/redaction.ts`, `src/security/vault.ts`, `src/security/ssrf.ts`, `src/security/logger.ts`, `tests/security.test.ts`
- **Adversarial + Blind Review:** Caught and fixed IPv6 `::ffff:7f00:1` WHATWG URL normalization & uncompressed `0:0:0:0:0:0:0:1` bypass, DNS-rebinding TOCTOU (now pinned via `node:http`/`node:https` custom `lookup` + TLS SNI), `204` null-body `Response`, `x-api-key`/`x-auth-token` cross-origin redirect stripping, per-vault local `.vault.key` replacing hardcoded passphrase + `VALIDATION_ERROR` on invalid envelope, strict Zod `SpendLedgerRowSchema` + `NaN`/negative `costUsd` rejection, and `Basic`/inline header/query/`Error`/`Headers` redaction. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 30 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 15/15 tests passed; `tsup` ESM + DTS build succeeded); `ZERO_TRACES_VERIFIED`.
- **Status:** `Batch 1 (Slices 1–2) Complete — Stopped at Slice-Batch Checkpoint`

#### Slice 3: Static & Spec Ingestion

- **Files:** `architecture/ingest.md`, `src/ingest/index.ts`, `src/ingest/openapi.ts`, `src/ingest/graphql.ts`, `src/ingest/brief.ts`, `src/ingest/codebase.ts`, `tests/ingest.test.ts`
- **Adversarial Review:** Caught and fixed `finalizeIngestedSpec` `VALIDATION_ERROR` wrapping + `persist`/`store` wiring across all 4 direct ingesters, `detectFormatFromContent` OpenAPI YAML vs. GraphQL ordering & query-string stripping, forward-referenced GraphQL `input` resolution with cycle guard, `extractBaseUrl` explicit override, and `ingestCodebase` non-directory check. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 37 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 22/22 tests passed; `tsup` ESM + DTS build succeeded; commit `1523327`).

#### Slice 4: Web Traffic Learning & HAR/Browser Capture

- **Files:** `architecture/learn.md`, `src/learn/har.ts`, `src/learn/diff-learner.ts`, `src/learn/browser-capture.ts`, `src/learn/index.ts`, `tests/learn.test.ts`
- **Adversarial Review:** Caught and fixed `detectChallengeOrAuthWall` on XHR/sub-resource responses, `page.route` SSRF validation on redirects/sub-requests, aborted HAR `status: 0` filtering, `pathname`-only static asset filtering (`?file=avatar.png`), `learnOperationFromExamples` multi-example shape consistency + mixed-status bucket resilience, and added `captureAndLearn`/`cdpUrl`/XHR/redirect tests. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 43 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 28/28 tests passed; `tsup` ESM + DTS build succeeded).
- **Status:** `Batch 2 (Slices 3–4) Complete — Stopped at Slice-Batch Checkpoint`

#### Slice 5: Tiered Self-Healing Runtime

- **Files:** `architecture/runtime.md`, `src/runtime/projection.ts`, `src/runtime/rate-limit.ts`, `src/runtime/healer.ts`, `src/runtime/executor.ts`, `src/runtime/index.ts`, `tests/runtime.test.ts`
- **Adversarial Review:** Caught and fixed read-only `UPSTREAM_TIMEOUT` `retryable: true` vs. write `retryable: false`, `cookie` param injection, failed-heal `heal` envelope metadata preservation, Tier 3 `matchingExchange` path-template matching, HTTP `204`/`205` empty-body handling, trailing-slash `baseUrl` normalization in `healer.ts`, `CursorStore` `maxBytes < 64` cap, and `__proto__`/`constructor`/`prototype` guard in `projectFields`. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 50 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 35/35 tests passed; `tsup` ESM + DTS build succeeded; commit `57a9929`).

#### Slice 6: Deterministic 16-Rule MCP Grader & Contract Drift Differ

- **Files:** `architecture/grade-and-diff.md`, `src/grade/rules.ts`, `src/grade/formatters.ts`, `src/grade/target.ts`, `src/diff/index.ts`, `tests/grade-diff.test.ts`
- **Adversarial Review:** Caught and fixed `param_location_changed` breaking classification + `summary_updated` / unconditional `description_updated` in `diffSpecs`, recursive nested `object` property auditing (`G06`/`G07`/`G08`/`G14`/`G16`) in `gradeTools`, `loadFromStdio` JSON-RPC error/exit/`parseToolsPayload` rejection settling, HTTP non-JSON `VALIDATION_ERROR` wrapping, and `opToInputSchema` `requestBodySchema` consistency, plus added stdio & nested `G16` tests. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 56 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 41/41 tests passed; `tsup` ESM + DTS build succeeded).
- **Status:** `Batch 3 (Slices 5–6) Complete — Stopped at Slice-Batch Checkpoint`

#### Slice 7: Multi-Target SDK/MCP Compiler & Client Installer

- **Files:** `architecture/compile-and-install.md`, `src/compile/sdk-ts.ts`, `src/compile/sdk-py.ts`, `src/compile/mcp-ts.ts`, `src/compile/mcp-py.ts`, `src/compile/install.ts`, `tests/compile-install.test.ts`
- **Adversarial Review:** Caught and fixed `mcp-ts` HTTP JSON-RPC transport (`POST /mcp` + `/healthz/live` + `/.well-known/mcp.json`), `cookie` param serialization across all 4 targets, `generateEvalCases` SDK vs. MCP expectations & `enum`/type defaults, `options.minScore` enforcement, `ensureGroupedSpec` 64-char `toolName` cap, key-order-insensitive `installMcpClientConfig` idempotency, reserved-keyword/collision-safe param identifiers, `pyproject.toml` `version` JSON-escaping, and live `sdk-ts` execution test. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 63 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 47/47 tests passed; `tsup` ESM + DTS build succeeded; commit `ba389c3`).

#### Slice 8: Live Eval + Closed-Loop Auto-Heal & Offline Mock Sandbox

- **Files:** `architecture/eval-and-mock.md`, `src/eval/direct.ts`, `src/eval/agent.ts`, `src/eval/index.ts`, `src/mock/server.ts`, `tests/eval-mock.test.ts`
- **Adversarial Review:** Caught and fixed `runEval` `autoHeal` default `maxTier: 1` initial pass + `options.maxTier` propagation + hard-stop rethrow (`CHALLENGE_BLOCKED`/`AUTH_REQUIRED`/`SSRF_BLOCKED`), grouped `manage_<resource>` resolution in `resolveOpIdFromTool`/`runEval`/`startMockServer`, `runAgentEval` `try/catch` for `expectOk: false`, markdown-fence stripping + `ApigraftError` wrapping in `createHttpAgentProvider`, and `startMockServer` `204` empty-body semantics, JSON-RPC notification/non-object handling, top-level error handler, and HAR query-param fixture matching. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 69 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 53/53 tests passed; `tsup` ESM + DTS build succeeded).
- **Status:** `Batch 4 (Slices 7–8) Complete — Stopped at Slice-Batch Checkpoint`

#### Slice 9: Built-in MCP Server, Loopback REST/OpenAPI Server, Full CLI & Agent Skill

- **Files:** `architecture/server-and-cli.md`, `src/server/mcp-server.ts`, `src/server/http-server.ts`, `src/cli-commands.ts`, `src/cli.ts`, `src/index.ts`, `skills/apigraft/SKILL.md`, `tests/server-cli.test.ts`
- **Adversarial Review:** Caught and fixed `apigraft serve` printing `bearerToken`, `POST /call` server-level `allowWrites` enforcement, `apigraft ingest --format` explicit routing, `apigraft eval` exit code + JSON/Zod `VALIDATION_ERROR`, `compile_graft_spec` `CompileTargetSchema` validation, `GET /specs/:specId` & `/result/:cursorId` `400` on malformed URI / `VALIDATION_ERROR`, `apigraft install` client validation, `parseIntOption` `NaN` rejection, `startBuiltinMcpHttp` pathname parsing, and removed vacuous `existsSync(cliDist)` test guard. Guard the Bar: 0 violations.
- **Verification:** `pnpm run check` passed (`biome check .` 75 files, 0 warnings/errors; `tsc --noEmit` 0 errors; `vitest run` 58/58 tests passed; `tsup` ESM + DTS build succeeded); `node dist/cli.js --version` → `0.1.0`.

### Cycle 1 — Phase 3: Pre-Checkpoint Convergence Audit

- **Timestamp:** 2026-12-10
- **Result:** **`Converged`** (`0 CRITICAL`, `0 HIGH`, `1 MEDIUM`, `2 LOW`)
  - **Coverage:** All 9 Phase 3 slices (`src/contracts/`, `src/storage/`, `src/security/`, `src/ingest/`, `src/learn/`, `src/runtime/`, `src/grade/`, `src/diff/`, `src/compile/`, `src/eval/`, `src/mock/`, `src/server/`, `src/cli-commands.ts`, `src/cli.ts`, `src/index.ts`, `skills/apigraft/SKILL.md`), all 16 `ApigraftErrorCode` values, all 16 Grader rules (`G01`–`G16`), all 7 Threat Sketch mitigations, and built-in MCP self-grade (`>= 90/100`) verified.
  - **Non-Blocking Findings Parked:** `eval --agent` CLI flag (`B-006`) and `grade --stdio` CLI flag (`B-007`) recorded in `findings.md` (`## Backlog (Future Cycles)`).
  - **Clean-Room & Secrets:** `ZERO_TRACES_VERIFIED`; `git ls-files .env*` shows only `.env.example`.
  - **Canonical Check:** `pnpm run check` passed (`biome check .` 75 files, `tsc --noEmit` 0 errors, `vitest run` 58/58 tests across 10 files, `tsup` ESM + DTS build succeeded; Slice 9 commit `f8ac434`).
- **Status:** `Phase 3 Complete — Stopped at Phase 3 Checkpoint (Awaiting User Sign-Off for Phase 4)`

### Cycle 1 — Phase 4: Polish (Refinement, Ergonomics & Quality Gates)

- **Timestamp:** 2026-12-10
- **Changes:**
  - `src/cli-commands.ts`: Lazy-loaded heavy subcommand imports inside `.action(...)`, replaced raw Commander `Number` coercion with `parseIntOption` + range/enum checks and actionable `nextStep`, added `program.exitOverride()` before subcommand registration + `--json` `CommanderError` JSON envelope, added `--json` option to `grade`/`mcp`, added `existsSync` checks for `learn`/`mock --har`, and added root `--help` Quick Start + Exit Codes legend.
  - `src/compile/sdk-ts.ts`: Added clean YAML frontmatter and target-specific `## Quick Start` snippets (`sdk-ts`, `sdk-py`, `mcp-ts`, `mcp-py`) to `generateSkillMd`.
  - `skills/apigraft/SKILL.md`: Added Built-in MCP & Loopback Server workflow and Exit Codes reference.
  - `tests/polish-phase4.test.ts`: Added 5 regression tests for negative-path CLI validation, `CommanderError --json`, root `--help`, `generateSkillMd` targets, and `BUILTIN_MCP_TOOLS` `100/100` (`A+`) self-grade.
- **Verification:**
  - `pnpm run check` passed (`biome check .` 76 files, 0 errors/warnings; `tsc --noEmit` 0 errors; `vitest run` 63/63 tests across 11 files; `tsup` ESM + DTS build succeeded).
  - Cold-start benchmark (`node dist/cli.js --help`, 3 runs): `200.86 ms`, `192.26 ms`, `181.79 ms` (well below `<= 500 ms` threshold; down from `~480 ms`).
  - Live CLI negative-path smoke (`node dist/cli.js diff missing --from abc --to 2 --json`): emitted structured `VALIDATION_ERROR` JSON with `nextStep` and `EXIT=2`.
  - Built-in MCP self-grade: `score: 100`, `letterGrade: "A+"`, `findings: []` (`988` estimated tokens across 6 tools).
- **Status:** `Phase 4 Complete — Stopped at Phase 4 Checkpoint (Awaiting User Sign-Off for Phase 5)`

### Cycle 1 — Phase 5: Execution (Gate 2, CI/CD & Handoff)

- **Timestamp:** 2026-12-10
- **Artifacts Finalized:**
  - `.github/workflows/ci.yml`: 40-char SHA-pinned GitHub Actions CI (`permissions: contents: read`, `pnpm run check`, `pnpm audit --prod`, compiled CLI + MCP self-grade smoke, `gitleaks`).
  - `.env.example`: Complete environment variable template (`APIGRAFT_HOME`, `APIGRAFT_VAULT_KEY`, `APIGRAFT_DAILY_BUDGET_USD`, `APIGRAFT_BASE_URL`, `APIGRAFT_ALLOW_WRITES`, LLM provider keys, zero values).
  - `package.json`: Scoped `"files": ["dist", "skills"]` for clean npm packaging.
  - `architecture/maintenance.md`: Finalized operational runbooks, release & rollback procedures, secret rotation, and Deferred layer revisit triggers.
  - `src/cli-commands.ts`: Bounded `--min-score` (`0..100`) and `--port` (`0..65535`) integer validation.
- **Adversarial Review:** Caught and fixed `APIGRAFT_STATE_DIR` → `APIGRAFT_HOME` + `APIGRAFT_VAULT_KEY` in `.env.example` / `architecture/maintenance.md`, corrected `ledger/ai-spend.jsonl` & `vault/.vault.key` paths and `/healthz/ready` description in `architecture/maintenance.md`, added `pnpm/action-setup` `version: "11.5.1"` in `.github/workflows/ci.yml`, and bounded `--min-score`/`--port` in `src/cli-commands.ts`. Guard the Bar: 0 violations.
- **Gate 2 Verification Summary:**
  - **`Local Checks`: `PASS`**
    - `pnpm run check`: passed (`biome check .` 77 files, `tsc --noEmit` 0 errors, `vitest run` 63/63 tests across 11 files, `tsup` ESM + DTS build succeeded).
    - `pnpm audit --prod`: `No known vulnerabilities found`.
    - `npm pack --dry-run`: 90 files (`230.5 kB` packed, `dist/`, `skills/apigraft/SKILL.md`, `package.json` only).
    - `gitleaks detect --source . --no-banner`: `0` leaks (`15` commits scanned; scoped `.gitleaks.toml` allowlist for synthetic test vectors in `tests/security.test.ts` documented in `ADR-005`).
    - Live compiled CLI negative-path observability proof (`node dist/cli.js call smoke-api createItem --json`): `EXIT=4`, `WRITE_NOT_ALLOWED` JSON envelope, and correlated entry recorded in `<stateRoot>/logs/runtime.jsonl`.
    - Live Microsoft Edge `--cdp` end-to-end proof (`Edg/158.0.4370.61` on `127.0.0.1:9222`): `capture` learned `edge-cdp-smoke` (`list_api` `GET /api/items`, `authRef: "default_bearer"`), `spec.json` contained zero raw secrets, `vault set` + `call` returned `ok: true` at Tier 1, and `runtime.jsonl` recorded `call.ok`.
    - Built-in MCP self-grade: `100 / 100` (`A+`, `0` findings).
  - **`Target Acceptance`:**
    - Compiled CLI, loopback HTTP/MCP, headless runtime, and Microsoft Edge `--cdp` checks: `VERIFIED`.
    - Remote GitHub Actions CI & npm publish: `NOT PERFORMED` (no git remote configured; awaits user approval per Deploy Rule).
- **Status:** `Cycle 1 Complete — Gate 2 Verified (Ready for Git Push / npm Publish)`

### Cycle 1 — Handoff: Archify Architecture Diagram, README & GitHub Push

- **Timestamp:** 2026-12-10
- **Artifacts Added:**
  - `docs/architecture.png`: High-DPI static architecture diagram rendered from the Archify-finalized `.archify/architecture-apigraft-20261210-135100/apigraft.html` (`17` verified source references at `7a42039e74672f40a532b594193c1ec705e9cc3f`).
  - `README.md`: Project overview, embedded architecture diagram, CLI command reference, security containment summary, and exit codes.
  - `.gitignore`: Added `.archify/` scratch directory.
