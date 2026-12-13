# apigraft — Cycle 3 Task Plan (Track A: Delta S.C.O.P.E.)

> **Rule:** Never edit `src/`, `tools/`, or `tests/` code until Gate 1 passes. Plan and execute one phase/subphase at a time.

---

## Cycle Rollover (from Cycle 2)

- [x] Archive Cycle 2 `task_plan.md` and `progress.md` to `architecture/archive/cycle-02.md`
- [x] Update `AGENTS.md` (`Current Cycle & Phase: Cycle 3 — Track A Delta 1A / Gate 1`)

---

## Phase 1: S — Delta Specification & Gate 1 (Hard Stop)

### Subphase 1A: Delta Functional, Stack & Contract Specification

- [x] Lock Cycle 3 delta requirements and measurable thresholds in `findings.md` (HTML structured extraction, local BM25 search / `--mode meta`, routing-aware `SKILL.md` + negative trigger evals, OpenAPI 3.1 export, 8-client installer, observational signed-header warnings, and promoted Backlog `B-006`, `B-007`, `B-009`–`B-012`; policy-gated `B-013` and `B-014` preserved as deferred)
- [x] Lock additive `GraftSpec` v1.0.0 (`source.kind = "html-extract"`, `HtmlSourceSpec`, `OperationSpec.warnings`), `OperationSearchReport`, `CompileManifest.mode`, `SupportedClient`, `ExportOpenApiOptions`, `EvalCase.shouldNotTrigger`, and `WHEN → THEN` contracts in `architecture/schemas.md`
- [x] Add Threat Sketch row for HTML extractor / TOML client config safety in `findings.md` and record `ADR-006` in `architecture/decisions.md`
- [x] Zero open `[NEEDS CLARIFICATION: ...]` tags; clean-room zero-trace discipline preserved

### Subphase 1B: Design & UI Specification

- [x] Skipped — headless CLI, SDK/MCP compiler, and runtime engine surface unchanged

### Gate 1 Approval (Macro Blueprint — Hard Stop)

- [ ] User approves Cycle 3 Macro Blueprint, additive `GraftSpec` / compiler / search / eval contracts, and proposed Phase 3 slice breakdown before any `src/`, `tools/`, or `tests/` edits

---

## Phase 2: C — Connections

- [ ] Skipped per Track A router — zero new external npm dependencies, services, webhooks, MCP servers, or secrets

---

## Phase 3: O — Organization (Proposed Vertical Slices — `<= 5` code files per slice)

> Detailed TDD steps, seam assertions, and SOP updates will be expanded at Phase 3 entry after Gate 1 approval.

- [ ] Pre-Build Consistency Audit (strictly read-only; logged in `progress.md`)
- [ ] **Slice 1: Additive Cycle 3 Contracts, Signed-Header Warnings & `learn`/`capture` Fixes (`B-010`–`B-012`)** (`src/contracts/graft-spec.ts`, `src/contracts/envelopes.ts`, `src/learn/diff-learner.ts`, `src/learn/browser-capture.ts` — `4` code files; SOPs: `architecture/contracts-and-storage.md`, `architecture/learn.md`)
  - _Consumes:_ `architecture/schemas.md`.
  - _Produces:_ Additive `HtmlSourceSpec`, `OperationSpec.warnings`, `CompileManifest.mode`, `EvalCase.shouldNotTrigger`, `OperationSearchReport`, observational signed/rotating-header warnings, passive `document.modelContext`/`navigator.modelContext` capture metadata observation, and fixes for `B-010`–`B-012`.
  - _Done Check:_ Contract & learn/capture tests + `pnpm run check` pass; adversarial review clean.
- [ ] **Slice 2: Deterministic SSR & Embedded-HTML Extraction (`ingest`, `capture`, Tier 1 `call`, Tier 2 `heal`)** (`src/ingest/html.ts`, `src/ingest/index.ts`, `src/learn/index.ts`, `src/runtime/executor.ts`, `src/runtime/healer.ts` — `5` code files; SOPs: `architecture/ingest.md`, `architecture/runtime.md`)
  - _Consumes:_ `HtmlSourceSpec` (`src/contracts/graft-spec.ts`), `safeFetch` (`src/security/ssrf.ts`), Redaction Firewall (`src/security/redaction.ts`).
  - _Produces:_ Zero-dependency linear HTML structured extractor (`next-data`, `nuxt-data`, `json-ld`, `html-table`), HTML file/URL `ingest`, zero-XHR `capture` fallback, Tier 1 plain-HTTP HTML extraction, and Tier 2 browserless HTML rescan healing.
  - _Done Check:_ Ingest, capture-fallback, and Tier 1/2 runtime tests (`<= 50 ms` on `1 MB` HTML fixture) + `pnpm run check` pass; adversarial review clean.
- [ ] **Slice 3: Compiled SDK/MCP HTML Extraction Support, Routing-Aware `SKILL.md` & `B-009`** (`src/compile/sdk-ts.ts`, `src/compile/sdk-py.ts`, `src/compile/mcp-ts.ts`, `src/compile/mcp-py.ts` — `4` code files; SOP: `architecture/compile-and-install.md`)
  - _Consumes:_ `OperationSpec.extraction.htmlSource`, `OperationSpec.warnings` (`src/contracts/graft-spec.ts`).
  - _Produces:_ Conditional HTML structured-block extraction in compiled TS/Python SDKs and MCP servers (zero dead code when unused), `B-009` safe element-wise `compactFields` formatting in `sdk-ts`, and `USE FOR:` / `DO NOT USE FOR:` routing boundaries + signed-header warning notes in generated `SKILL.md`.
  - _Done Check:_ Compile hygiene tests (incl. Biome + strict `tsc` on `sdk-ts` with and without `htmlSource`) + `pnpm run check` pass; adversarial review clean.
- [ ] **Slice 4: Local BM25 Ranked Operation Search (`apigraft mcp` & `compile --mode meta`)** (`src/runtime/bm25.ts`, `src/server/mcp-server.ts`, `src/compile/mcp-ts.ts`, `src/compile/mcp-py.ts`, `src/cli-commands.ts` — `5` code files; SOPs: `architecture/server-and-cli.md`, `architecture/compile-and-install.md`)
  - _Consumes:_ `OperationSearchReport` (`src/contracts/envelopes.ts`), `SpecStore` (`src/storage/spec-store.ts`).
  - _Produces:_ Zero-dependency BM25 indexer/searcher (`score > 0` floor + `emptyReason`), `manage_specs(action="search", query, limit)` in `apigraft mcp`, and `compile --mode <static|meta>` emitting 3-tool (`search_operations`, `inspect_operation`, `call_operation`) `mcp-ts`/`mcp-py` packages (`VALIDATION_ERROR` on SDK targets).
  - _Done Check:_ BM25 relevance/empty-floor tests, `>= 50`-op `--mode meta` `A+` (`>= 95/100`) grade assertion, built-in MCP self-grade `>= 95/100`, and `pnpm run check` pass; adversarial review clean.
- [ ] **Slice 5: Expanded 8-Client Installer & Standalone OpenAPI 3.1 Export (`apigraft export`)** (`src/compile/install.ts`, `src/compile/openapi-export.ts`, `src/index.ts`, `src/cli-commands.ts` — `4` code files; SOPs: `architecture/compile-and-install.md`, `architecture/server-and-cli.md`)
  - _Consumes:_ `GraftSpec` (`src/contracts/graft-spec.ts`), `yaml`.
  - _Produces:_ Idempotent `.bak`-backed installation for `gemini-cli`, `codex` (TOML-safe `[mcp_servers.<serverName>]`), `windsurf`, and `cline`, plus `exportOpenApiDocument` and `apigraft export <spec> [--format json|yaml] [--out <file>]` round-tripping cleanly through `apigraft ingest`.
  - _Done Check:_ All 8 client installer tests (incl. TOML preservation & injection rejection), OpenAPI 3.1 JSON/YAML round-trip ingest tests, and `pnpm run check` pass; adversarial review clean.
- [ ] **Slice 6: Negative Trigger Evals (`shouldNotTrigger`) & CLI Flags (`eval --agent` `B-006`, `grade --stdio` `B-007`)** (`src/eval/direct.ts`, `src/eval/agent.ts`, `src/compile/sdk-ts.ts`, `src/cli-commands.ts` — `4` code files; SOPs: `architecture/eval-and-mock.md`, `architecture/grade-and-diff.md`, `architecture/server-and-cli.md`)
  - _Consumes:_ `EvalCase.shouldNotTrigger` (`src/contracts/envelopes.ts`), `loadToolsFromTarget` (`src/grade/target.ts`), `createHttpAgentProvider` (`src/eval/agent.ts`).
  - _Produces:_ Auto-generated `shouldNotTrigger: true` (`toolName: "__none__"`) cases in `eval_cases.json`, direct + agent negative-routing evaluation support, `apigraft eval --agent --provider-endpoint <url> --model <model> [--api-key-env <envVar>]`, and `apigraft grade --stdio <cmd> [--stdio-arg <arg>...]`.
  - _Done Check:_ Direct/agent negative-trigger eval tests, CLI `--agent` & `--stdio` integration tests, and `pnpm run check` pass; adversarial review clean.
- [ ] Pre-Checkpoint Convergence Audit (append-only) & Phase 3 Checkpoint

---

## Phase 4: P — Polish (Headless CLI, Shipped Skill, Generated `SKILL.md` & MCP Self-Grade)

- [ ] Update `skills/apigraft/SKILL.md` and `README.md` for Cycle 3 commands, flags, HTML extraction, meta-MCP mode, OpenAPI export, and 8-client installer
- [ ] Run compiled CLI (`node dist/cli.js`) end-to-end smoke across `ingest` (HTML), `export`, `compile --mode meta`, `install`, `grade --stdio`, and `eval`
- [ ] Verify built-in MCP self-grade `>= 95/100` (`A+`) and full `pnpm run check` pass
- [ ] Flush Phase 4 proof in `progress.md`, update `AGENTS.md`, commit, and stop at Phase 4 Checkpoint

---

## Phase 5: E — Execution & Gate 2

- [ ] Update `architecture/maintenance.md` with Cycle 3 operational notes
- [ ] Run canonical `pnpm run check` (`biome check .`, `tsc --noEmit`, `vitest run`, `tsup`)
- [ ] Run security & packaging checks: `gitleaks detect --source . --no-banner`, `pnpm audit --prod`, `npm pack --dry-run`
- [ ] Run live compiled CLI (`node dist/cli.js`) cold-start (`<= 500 ms`) and end-to-end negative-path observability proof (actionable CLI error + correlated `<stateRoot>/logs/runtime.jsonl` entry)
- [ ] Run final fresh-context read-only adversarial review + Guard the Bar audit across Cycle 3 delta
- [ ] Record separate `Local Checks` vs. `Target Acceptance` in `progress.md`, update `AGENTS.md`, commit cleanly, and stop for user sign-off (Deploy Rule: no unapproved push/publish)
