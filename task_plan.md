# apigraft — Cycle 1 Task Plan

> **Rule:** Never write `src/` or `tools/` code until Gate 1 passes. Plan and execute one phase/subphase at a time.

---

## Phase 0: Initialization (Mandatory Setup)

- [x] Verify local toolchains (Node `v26.13.0`, npm `11.20.0`, pnpm `11.5.1`, Python `3.14.2`, uv `0.13.7`, git `2.52.0`)
- [x] Verify Universal Core Skills (`scope`, `verification-before-completion`, `systematic-debugging`, `test-driven-development`, `requesting-code-review`)
- [x] Initialize git (`git init`) and hygiene files (`.gitignore`, `.env.example`)
- [x] Create root `AGENTS.md` constitution (from `AGENTS.template.md`, no frontmatter)
- [x] Create project memory files (`task_plan.md`, `findings.md`, `progress.md`)
- [x] Initialize law documents (`architecture/schemas.md`, `architecture/decisions.md`, `architecture/maintenance.md`)

---

## Phase 1: S — Specification (Vision & Logic)

### Subphase 1A: Functional, Stack & Data Specification

- [x] Lock product vision, personas, core pipeline, non-goals, and net-new capabilities in `findings.md`
- [x] Lock Tier (`T1 Production`), core stack (`TypeScript 5.x`, `Node >= 22.13`, `pnpm`, `Zod`, `@modelcontextprotocol/sdk`, `Commander`, `YAML`, `GraphQL`, `Playwright-core`, `Vitest`, `Biome`, `tsup`), and 12-Layer Decision Table in `findings.md`
- [x] Define Canonical Operation IR (`GraftSpec` v1.0.0), runtime/heal contracts, SDK/MCP compiler contracts, 16-rule Grader (`G01`–`G16`), Eval/Diff schemas, Vault envelope, and Observable Contract Semantics in `architecture/schemas.md`
- [x] Complete T1+ Threat Sketch in `findings.md` (Redaction Firewall, SSRF/DNS-rebinding, prompt-injection framing, path containment, loopback CSRF, two-tier AI caps)
- [x] Pass Spec Quality Check ("Unit Tests for English"); zero open `[NEEDS CLARIFICATION: ...]` tags; zero external repo traces
- [x] **Phase 1A Checkpoint:** Functional, stack, and schema specification locked (`go with recommended choices`)

### Subphase 1B: Design & UI Specification

- [x] Skipped — Cycle 1 is headless (CLI, Library, Built-in MCP, Loopback REST/OpenAPI/Mock Server, Agent Skill); interactive UI deferred to Backlog `B-001`

### Gate 1 Approval (Macro Blueprint — Hard Stop)

- [x] Subphase 1A locked (`findings.md`, `architecture/schemas.md`, `architecture/decisions.md`)
- [x] Subphase 1B skipped (headless surface confirmed)
- [x] User approves Macro Blueprint before any `src/` or `tools/` code is written

---

## Phase 2: C — Connections (Connectivity, Tooling & Handshakes)

- [x] Scaffold `package.json`, `tsconfig.json`, `biome.json`, `vitest.config.ts`, `tsup.config.ts`, and update `.gitignore`
- [x] Install locked stack dependencies via `pnpm` and record resolved versions
- [x] Create minimal bootstrap entrypoints (`src/index.ts`, `src/cli.ts`) and Phase 2 handshake suite (`tests/handshake.test.ts`)
- [x] Enable `.agents/hooks.json` (`config-protection`, `typecheck-at-stop`) and keyless `.agents/mcp_config.json`
- [x] Run canonical `pnpm run check`, compiled CLI `--version` smoke, and zero-trace audit; commit baseline and stop at Phase 2 Checkpoint

---

## Phase 3: O — Organization (The 3-Layer Build)

- [x] Pre-Build Consistency Audit (`0 CRITICAL`, `0 HIGH`, `0 MEDIUM` gaps; logged in `progress.md`)

### Vertical Feature Slices (`<= 5` code files per slice)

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

## Phase 4: P — Polish (Refinement, Ergonomics & Quality Gates)

- [x] **Step 1:** Expand Phase 4 checklist in `task_plan.md`
- [x] **Step 2:** Polish CLI cold-start latency (`<= 500 ms` via lazy dynamic subcommand imports), strict integer/enum flag validation with actionable `nextStep`, consistent `--json` error envelopes for `CommanderError`, and root help quick-start + exit-code legend (`src/cli-commands.ts`)
- [x] **Step 3:** Polish generated `SKILL.md` YAML frontmatter + target-specific quick-start snippets (`src/compile/sdk-ts.ts`) and repo `skills/apigraft/SKILL.md`
- [x] **Step 4:** Add Phase 4 regression tests (`tests/polish-phase4.test.ts`) covering negative-path flag validation, `CommanderError --json`, root `--help`, `generateSkillMd` targets, and `BUILTIN_MCP_TOOLS` `100/100` (`A+`) self-grade
- [x] **Step 5:** Verify `pnpm run check`, 3-run `node dist/cli.js --help` cold-start benchmark (`<= 500 ms`), live CLI smoke commands, and zero-trace clean-room scan
- [x] **Step 6:** Flush `task_plan.md`, `progress.md`, and `AGENTS.md`, commit named files, and stop at Phase 4 Checkpoint

---

## Phase 5: E — Execution (Gate 2, CI/CD & Handoff)

- [x] **Step 1:** Expand Phase 5 checklist and Co-Pilot Live Verification table in `task_plan.md`
- [x] **Step 2:** Add pinned GitHub Actions CI (`.github/workflows/ci.yml` with 40-char SHAs), complete `.env.example`, and scope npm `"files"` in `package.json`
- [x] **Step 3:** Finalize `architecture/maintenance.md` (operational runbooks, release & rollback procedures, secret rotation, and Deferred layer revisit triggers)
- [x] **Step 4:** Execute Gate 2 automated verifications (`pnpm run check`, `gitleaks detect`, `pnpm audit --prod`, `npm pack --dry-run`, and live compiled CLI negative-path + JSONL log observability proof)
- [x] **Step 5:** Run final read-only adversarial code review (`requesting-code-review`) on Phase 4–5 changes
- [x] **Step 6:** Record Gate 2 proof (`Local Checks` vs. `Target Acceptance`) in `progress.md`, update `AGENTS.md`, commit named files, and stop for Co-Pilot / release sign-off

### Co-Pilot Live Verification Checklist (OS / Browser Boundary)

| Boundary                     | User Action on Compiled App                                                                                                                                                                                             | Expected UI / OS Behavior                                                                                                             | Live Log / Telemetry Evidence Inspected by Agent                                                                                       | Status                            |
| ---------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------- |
| Headed Chrome `--cdp` attach | Launch Chrome with remote debugging enabled (`chrome://inspect/#remote-debugging`), then run `node dist/cli.js capture <url> --cdp http://127.0.0.1:9222 --spec-id <slug> --json` and approve the Chrome consent prompt | Chrome displays remote-debugging consent prompt; upon approval, `capture` records HAR traffic and persists `<slug>` `GraftSpec` rev 1 | Correlated JSONL entries in `~/.apigraft/logs/runtime.jsonl` + saved spec in `~/.apigraft/specs/<slug>.json` (zero raw cookies/tokens) | `[PENDING CO-PILOT VERIFICATION]` |
