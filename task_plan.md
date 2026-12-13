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

- [x] User approves Cycle 3 Macro Blueprint, additive `GraftSpec` / compiler / search / eval contracts, and proposed Phase 3 slice breakdown before any `src/`, `tools/`, or `tests/` edits

---

## Phase 2: C — Connections

- [x] Skipped per Track A router — zero new external npm dependencies, services, webhooks, MCP servers, or secrets

---

## Phase 3: O — Organization (Vertical Feature Slices — `<= 5` code files per slice)

### Merge vs. Deploy Edges (Cycle 3)

- All `GraftSpec` v1.0.0 extensions are strictly additive (`source.kind` adds `"html-extract"`, optional `extraction.htmlSource`, optional `OperationSpec.warnings`, optional `CompileManifest.mode` defaulting to `"static"`, optional `EvalCase.shouldNotTrigger` defaulting to `false`).
- All new CLI flags default to Cycle 2 behavior (`compile --mode` defaults to `"static"`, `eval` defaults to `direct`, `grade` keeps positional `[target]` unless `--stdio` is specified, `install` keeps existing 4 clients unchanged while adding 4 new clients).
- Zero external environment/deploy blockers (local-first CLI/runtime, zero new npm dependencies or external services); Slices 1–6 are ordered merge edges executed in `1–2`-slice batches (`Batch 1: Slices 1–2`, `Batch 2: Slices 3–4`, `Batch 3: Slices 5–6`).

### Cross-Slice Seam Contracts & Canonical Ownership

- `src/contracts/graft-spec.ts` and `src/contracts/envelopes.ts` own all Zod schemas and `z.infer` types (zero duplicate types or `as unknown as` casts).
- To avoid `TS2308` duplicate export collision in `src/index.ts` (which re-exports both `./compile/install.js` and `./contracts/envelopes.js`), `SupportedClientSchema`/`SupportedClient` and `ExportOpenApiOptionsSchema`/`ExportOpenApiOptions` move into `src/contracts/envelopes.ts` in **Slice 5** atomically alongside `src/compile/install.ts` switching to import `SupportedClient` from `../contracts/envelopes.js`.
- `CompileOptions.mode?: "static" | "meta"` is added in **Slice 3** (`src/compile/sdk-ts.ts`) with `VALIDATION_ERROR` guards on `sdk-ts` and `sdk-py`, so **Slice 4** implements `--mode meta` across `mcp-ts`, `mcp-py`, `mcp-server`, and `cli-commands` within `5` code files.
- `BrowserCaptureResult` in **Slice 1** (`src/learn/browser-capture.ts`) exposes optional `pageBody`, `pageStatus`, `pageHeaders`, `pageUrl`, and `modelContextTools` so **Slice 2** (`src/learn/index.ts`) performs zero-XHR HTML extraction fallback without re-editing `browser-capture.ts`.
- Public barrel re-export of `src/runtime/bm25.ts` and `src/compile/openapi-export.ts` happens in **Slice 5** (`src/index.ts`), keeping both Slice 4 (`5` files) and Slice 5 (`5` files) within the `<= 5` code-file Scope Gate.

### Pre-Build Audit & Slices

- [x] Pre-Build Consistency Audit (strictly read-only; logged in `progress.md`)
- [x] **Slice 1: Additive Cycle 3 Contracts, Signed-Header Warnings & `learn`/`capture` Fixes (`B-010`–`B-012`)** (`4` code files: `src/contracts/graft-spec.ts`, `src/contracts/envelopes.ts`, `src/learn/diff-learner.ts`, `src/learn/browser-capture.ts`; SOPs: `architecture/contracts-and-storage.md`, `architecture/learn.md`; Tests: `tests/contracts-storage.test.ts`, `tests/learn.test.ts`)
  - _Consumes:_ `architecture/schemas.md`.
  - _Produces:_ Additive `HtmlSourceKindSchema`/`HtmlSourceSpecSchema`/`HtmlSourceSpec`, `source.kind = "html-extract"`, `OperationSpec.warnings`, `CompileModeSchema`/`CompileMode`, `CompileManifest.mode`, `EvalCase.shouldNotTrigger`, `OperationSearchMatchSchema`/`OperationSearchMatch`, `OperationSearchReportSchema`/`OperationSearchReport`, observational signed/rotating-header warnings, passive `document.modelContext`/`navigator.modelContext` capture metadata observation, `BrowserCaptureResult` optional page metadata, and fixes for `B-010`–`B-012`.
  - _Interfaces / Changes:_
    - `src/contracts/graft-spec.ts`: add `"html-extract"` to `SourceKindSchema`; export `HtmlSourceKindSchema`, `HtmlSourceSpecSchema`, `HtmlSourceSpec`; add optional `htmlSource` to `OperationSpecSchema.shape.extraction`; add optional `warnings: z.array(z.string().min(1).max(240)).max(10).optional()` to `OperationSpecSchema`.
    - `src/contracts/envelopes.ts`: export `CompileModeSchema`/`CompileMode` (`"static" | "meta"`), add optional `mode` to `CompileManifestSchema`; add optional `shouldNotTrigger: z.boolean().optional()` to `EvalCaseSchema`; export `OperationSearchMatchSchema`/`OperationSearchMatch` (`score: z.number().positive()`) and `OperationSearchReportSchema`/`OperationSearchReport` (`emptyReason: z.string().min(1).optional()`).
    - `src/learn/diff-learner.ts`: (`B-010`) exclude digit-bearing lowercase `snake_case` static slugs in `isIdLikeSegment`; (`B-011`) prevent path/query parameter name collisions in `params` and `examples[0].args` across both `clusterExchangesToOperations` and `learnOperationFromExamples`; detect known signing/nonce/persisted-query fields (`x-signature`, `x-hmac-*`, `x-hub-signature*`, `x-nonce`, `x-timestamp`, `x-amz-signature`, `x-csrf-token`, GraphQL `extensions.persistedQuery.sha256Hash`) and rotating per-request high-entropy non-standard headers across `>= 2` exchanges, omitting static default baking and emitting `<= 10` pre-redacted observational strings (no raw values) into `OperationSpec.warnings`.
    - `src/learn/browser-capture.ts`: (`B-012`) validate non-empty `options.channel` before the `cdpUrl` branch; add optional `evaluate` on `BrowserPageLike` to passively observe W3C `document.modelContext` / `navigator.modelContext` tool descriptors; expose optional `pageBody`, `pageStatus`, `pageHeaders`, `pageUrl`, and `modelContextTools` on `BrowserCaptureResult` for Slice 2's zero-XHR HTML fallback.
  - _Test Cases (TDD Red → Green):_ Schema validation (accepting valid `html-extract`/`htmlSource`/`warnings`/`mode`/`shouldNotTrigger`/`OperationSearchReport`, rejecting `score <= 0`, `> 10` warnings, `selectorIndex < 0`); `B-010` (`export_v2_report` kept static while UUID/hex/mixed tokens parameterize); `B-011` (path `{id}` + query `?id=foo` collision guard preserves path arg); signed-header, rotating-header, and GraphQL `persistedQuery.sha256Hash` warnings with zero raw secret values; `B-012` (`channel: "   "` + `cdpUrl` throws `VALIDATION_ERROR`); passive `modelContext` + `pageBody` capture metadata.
  - _Done Check:_ SOP update → write failing tests → verify fail → implement → `pnpm run check` → Guard the Bar + adversarial read-only review → flush `task_plan.md` & `progress.md` + commit.
- [x] **Slice 2: Deterministic SSR & Embedded-HTML Extraction (`ingest`, `capture`, Tier 1 `call`, Tier 2 `heal`)** (`5` code files: `src/ingest/html.ts`, `src/ingest/index.ts`, `src/learn/index.ts`, `src/runtime/executor.ts`, `src/runtime/healer.ts`; SOPs: `architecture/ingest.md`, `architecture/runtime.md`; Tests: `tests/ingest.test.ts`, `tests/learn.test.ts`, `tests/runtime.test.ts`)
  - _Consumes:_ `HtmlSourceSpec` (`src/contracts/graft-spec.ts`), `BrowserCaptureResult` page metadata (`src/learn/browser-capture.ts`), `safeFetch` (`src/security/ssrf.ts`), Redaction Firewall (`src/security/redaction.ts`), `detectChallengeOrAuthWall` (`src/learn/browser-capture.ts`).
  - _Produces:_ Zero-dependency linear HTML structured extractor (`next-data`, `nuxt-data`, `json-ld`, `html-table`), HTML file/URL `ingest`, zero-XHR `capture` fallback, Tier 1 plain-HTTP HTML extraction, and Tier 2 browserless HTML rescan healing.
  - _Interfaces / Changes:_
    - `src/ingest/html.ts` (new): export `extractHtmlBlocks(html)`, `extractHtmlBlockBySource(html, htmlSource)`, and `ingestHtml(rawHtml, options)` covering `next-data` (`<script id="__NEXT_DATA__" ...>`), `nuxt-data` (`<script id="__NUXT_DATA__" ...>`), `json-ld` (`<script type="application/ld+json">`), and semantic `<table>` (`html-table` → array of row objects), strictly inert JSON/text parsing (never `eval`/`vm`), redacting via `redactValue`/`assertNoSecretsInSpec`, halting with `CHALLENGE_BLOCKED`/`AUTH_REQUIRED` via `detectChallengeOrAuthWall`, and throwing `VALIDATION_ERROR` when zero structured blocks exist.
    - `src/ingest/index.ts`: extend `detectFormatFromContent` and `ingestSource` to detect `.html`/`.htm` files and `text/html` HTTP responses (`content-type` or HTML doctype/tags) and route to `ingestHtml`; re-export `ingestHtml`, `extractHtmlBlocks`, `extractHtmlBlockBySource`.
    - `src/learn/index.ts`: in `captureAndLearn`, when `captured.exchanges.length === 0` and `captured.pageBody` is a `200 OK` non-challenge page, automatically fall back to `ingestHtml` (preserving `specId`, `baseUrl`, `locator`, `auth`, and attaching passive `modelContext` warning/metadata if observed) instead of returning `0` operations.
    - `src/runtime/executor.ts`: when `op.extraction.htmlSource` is set, send `accept: "text/html,application/xhtml+xml"` on Tier 1 plain-HTTP fetch, extract structured payload via `extractHtmlBlockBySource(bodyText, op.extraction.htmlSource)` (falling through to Tier 2/3 heal or `SCHEMA_DRIFT` when missing), then apply `extractByPointer` + projection/cursoring.
    - `src/runtime/healer.ts`: extend Tier 2 browserless rescan to rescan embedded HTML structured blocks (`next-data`, `nuxt-data`, `json-ld`, `html-table`) on `op.extraction.htmlSource` operations (updating `extraction.htmlSource` + `rootPointer` atomically via `promoteHealedSpec` when the block kind or `selectorIndex` shifted) while preserving existing `/api/...` JSON rescan.
  - _Test Cases (TDD Red → Green):_ Extracting `__NEXT_DATA__`, `__NUXT_DATA__`, JSON-LD, and `<table>`; `<= 50 ms` benchmark on `1 MB` HTML fixture; challenge/login wall → `CHALLENGE_BLOCKED`/`AUTH_REQUIRED`; empty HTML → `VALIDATION_ERROR`; redaction of secrets inside HTML scripts/tables; `captureAndLearn` zero-XHR HTML fallback; Tier 1 plain-HTTP `executeCall` on `htmlSource` op; Tier 2 browserless rescan healing shifted `selectorIndex`/block kind without launching Playwright.
  - _Done Check:_ SOP update → write failing tests → verify fail → implement → `pnpm run check` → Guard the Bar + adversarial read-only review → flush `task_plan.md` & `progress.md` + commit.
- [x] **Slice 3: Compiled SDK/MCP HTML Extraction Support, Routing-Aware `SKILL.md` & `B-009`** (`4` code files: `src/compile/sdk-ts.ts`, `src/compile/sdk-py.ts`, `src/compile/mcp-ts.ts`, `src/compile/mcp-py.ts`; SOP: `architecture/compile-and-install.md`; Tests: `tests/compile-install.test.ts`)
  - _Consumes:_ `OperationSpec.extraction.htmlSource`, `OperationSpec.warnings` (`src/contracts/graft-spec.ts`), `CompileMode` (`src/contracts/envelopes.ts`).
  - _Produces:_ `CompileOptions.mode?: CompileMode` (`VALIDATION_ERROR` on `sdk-ts`/`sdk-py` when `mode === "meta"`), conditional HTML structured-block extraction in compiled TS/Python SDKs and MCP servers (zero dead code when unused), `B-009` safe element-wise `compactFields` formatting in `sdk-ts`, and `USE FOR:` / `DO NOT USE FOR:` routing boundaries + signed-header warning notes in generated `SKILL.md`.
  - _Interfaces / Changes:_
    - `src/compile/sdk-ts.ts`: add `mode?: CompileMode` to `CompileOptions` and reject `mode === "meta"` with `VALIDATION_ERROR` in `compileSdkTs` (setting `mode: "static"` in manifest); fix `B-009` with element-wise `compactFields` serialization (`[${op.extraction.compactFields.map((f) => JSON.stringify(f)).join(", ")}]`); conditionally emit lightweight linear HTML structured-block extractor + `accept: "text/html,application/xhtml+xml"` handling ONLY when `spec.operations.some((o) => o.extraction.htmlSource)` (zero dead code otherwise); upgrade `generateSkillMd` to include explicit `USE FOR:` and `DO NOT USE FOR:` routing boundaries and a pre-redacted `## Warnings` section surfacing `OperationSpec.warnings` (keeping existing Browser/WebExtension note).
    - `src/compile/sdk-py.ts`: reject `options.mode === "meta"` with `VALIDATION_ERROR` (setting `mode: "static"` in manifest); conditionally emit lightweight Python stdlib HTML structured-block extractor (`re`/`html.parser`/`json`) ONLY when `htmlSource` is used.
    - `src/compile/mcp-ts.ts` & `src/compile/mcp-py.ts`: conditionally emit lightweight HTML structured-block extractor in generated MCP server runtime ONLY when `htmlSource` is used (zero dead code when unused).
  - _Test Cases (TDD Red → Green):_ `sdk-ts` passes local `biome check` + strict `tsc --noEmit --noUnusedLocals --noUnusedParameters` for BOTH JSON-only specs (confirming zero HTML helper dead code) and `htmlSource` specs (confirming runtime HTML extraction works end-to-end against a stubbed `fetchImpl`); `B-009` field names containing `","` serialize cleanly without corruption; `compileSdkTs`/`compileSdkPy` reject `mode: "meta"` with `VALIDATION_ERROR`; `sdk-py`/`mcp-ts`/`mcp-py` emit HTML helper only when `htmlSource` present; `SKILL.md` contains `USE FOR:`, `DO NOT USE FOR:`, and redacted `OperationSpec.warnings`.
  - _Done Check:_ SOP update → write failing tests → verify fail → implement → `pnpm run check` → Guard the Bar + adversarial read-only review → flush `task_plan.md` & `progress.md` + commit.
- [x] **Slice 4: Local BM25 Ranked Operation Search (`apigraft mcp` & `compile --mode meta`)** (`5` code files: `src/runtime/bm25.ts`, `src/server/mcp-server.ts`, `src/compile/mcp-ts.ts`, `src/compile/mcp-py.ts`, `src/cli-commands.ts`; SOPs: `architecture/server-and-cli.md`, `architecture/compile-and-install.md`; Tests: `tests/runtime.test.ts`, `tests/server-cli.test.ts`, `tests/compile-install.test.ts`, `tests/polish-phase4.test.ts`)
  - _Consumes:_ `OperationSearchReport` (`src/contracts/envelopes.ts`), `CompileOptions.mode` (`src/compile/sdk-ts.ts`), `SpecStore` (`src/storage/spec-store.ts`).
  - _Produces:_ Zero-dependency BM25 indexer/searcher (`k1 = 1.5`, `b = 0.75`, `score > 0` floor + `emptyReason`), `manage_specs(action="search", query, limit)` in `apigraft mcp`, `compile_graft_spec` optional `mode` parameter, and `compile --mode <static|meta>` emitting 3-tool (`search_operations`, `inspect_operation`, `call_operation`) `mcp-ts`/`mcp-py` packages (`VALIDATION_ERROR` on SDK targets).
  - _Interfaces / Changes:_
    - `src/runtime/bm25.ts` (new): zero-dependency deterministic BM25 (`k1 = 1.5`, `b = 0.75`) tokenizer and `searchOperationsBm25(specs, query, limit?)` returning validated `OperationSearchReport` (strict `score > 0` floor, deterministic tie-breaking by `specId`/`opId`, non-empty `emptyReason` when `matches.length === 0` or blank query).
    - `src/server/mcp-server.ts`: extend `manage_specs` tool schema (`action` enum adds `"search"`, optional `query: string`, optional `limit: integer`) and `compile_graft_spec` tool schema (optional `mode` enum `["static", "meta"]`); wire `action === "search"` to `searchOperationsBm25` across all saved specs (or scoped `specId` if supplied); keep built-in MCP self-grade `>= 95/100` (`A+`).
    - `src/compile/mcp-ts.ts` & `src/compile/mcp-py.ts`: support `options.mode ?? "static"`; when `mode === "meta"`, emit 3 graded meta-tools (`search_operations`, `inspect_operation`, `call_operation`) backed by embedded BM25 (`k1 = 1.5`, `b = 0.75`, strict `score > 0` floor + `emptyReason`), record `mode: "meta"` and `toolCount: 3` in `CompileManifest`, and grade the 3 meta-tools.
    - `src/cli-commands.ts`: add `--mode <mode>` (`static|meta`, default `static`) to `apigraft compile`, validating enum values with `VALIDATION_ERROR` and passing `mode` into `compileSpec`.
  - _Test Cases (TDD Red → Green):_ BM25 ranking relevance, tie-breaking, blank/non-matching query returns `matches: []` + non-empty `emptyReason`; `apigraft mcp` `manage_specs(action="search")` over HTTP JSON-RPC + built-in MCP self-grade `>= 95/100`; compiling a `50`-operation spec with `--target mcp-ts --mode meta` and `--target mcp-py --mode meta` emits `3` tools scoring `>= 95/100` (`A+`); CLI `compile --mode meta --target sdk-ts` exits `2` (`VALIDATION_ERROR`).
  - _Done Check:_ SOP update → write failing tests → verify fail → implement → `pnpm run check` → Guard the Bar + adversarial read-only review → flush `task_plan.md` & `progress.md` + commit.
- [x] **Slice 5: Expanded 8-Client Installer & Standalone OpenAPI 3.1 Export (`apigraft export`)** (`5` code files: `src/contracts/envelopes.ts`, `src/compile/install.ts`, `src/compile/openapi-export.ts`, `src/index.ts`, `src/cli-commands.ts`; SOPs: `architecture/compile-and-install.md`, `architecture/server-and-cli.md`; Tests: `tests/compile-install.test.ts`, `tests/server-cli.test.ts`)
  - _Consumes:_ `GraftSpec` (`src/contracts/graft-spec.ts`), `yaml`, `searchOperationsBm25` (`src/runtime/bm25.ts` for barrel export).
  - _Produces:_ Canonical `SupportedClientSchema`/`SupportedClient` & `ExportOpenApiOptionsSchema`/`ExportOpenApiOptions`, idempotent `.bak`-backed installation across all `8` clients (incl. TOML-safe `codex` `[mcp_servers.<serverName>]`), `exportOpenApiDocument` and `apigraft export <specIdOrFile> [--format json|yaml] [--out <file>]` round-tripping cleanly through `apigraft ingest`, `--format html` on `apigraft ingest`, and barrel exports in `src/index.ts`.
  - _Interfaces / Changes:_
    - `src/contracts/envelopes.ts`: add canonical `SupportedClientSchema`/`SupportedClient` (`claude-code`, `claude-desktop`, `cursor`, `vscode`, `gemini-cli`, `codex`, `windsurf`, `cline`) and `ExportOpenApiOptionsSchema`/`ExportOpenApiOptions`.
    - `src/compile/install.ts`: import `SupportedClient` from `../contracts/envelopes.js` (removing duplicate local type); add default config paths for `gemini-cli` (`~/.gemini/settings.json`), `codex` (`~/.codex/config.toml`), `windsurf` (`~/.codeium/windsurf/mcp_config.json`), and `cline` (`cline_mcp_settings.json` per OS); implement scoped TOML table parser/updater for `codex` (`[mcp_servers.<serverName>]`) preserving unrelated tables/comments, validating strict `serverName` and env-key regexes (`^[A-Za-z_][A-Za-z0-9_]*$`), escaping TOML strings safely via JSON-compatible quoting (rejecting control/newline injection), backing up to `.bak`, writing atomically, and returning `changed: false` on idempotent repeat calls.
    - `src/compile/openapi-export.ts` (new): implement `exportOpenApiDocument(spec, options)` emitting secret-free OpenAPI `3.1.0` JSON or YAML (`yaml.stringify`) preserving `servers`, `paths`, HTTP methods, path/query/header/cookie params, `requestBody`, `responses`, `operationId`, `summary`, `description`, and `components.securitySchemes` pointers (zero raw secrets via `assertNoSecretsInSpec`/`containsSecret`); when `outPath` is given, write atomically via temp-file + rename.
    - `src/index.ts`: export `* from "./compile/openapi-export.js"` and `* from "./runtime/bm25.js"`.
    - `src/cli-commands.ts`: update `install` to accept all `8` clients (using `SupportedClientSchema`); add `export <specIdOrFile> [--format json|yaml] [--out <file>] [--state-root <dir>] [--json]`; also allow `--format html` on `apigraft ingest`.
  - _Test Cases (TDD Red → Green):_ All 8 client installers (fresh create, preserve unrelated JSON keys or TOML comments/tables, `.bak` creation, idempotent second run `changed: false`, TOML injection / invalid `serverName` / invalid env-key rejection); OpenAPI `3.1.0` export in both JSON and YAML, zero raw secrets, and round-trip `exportOpenApiDocument` → `ingestOpenApi` preserving op count, HTTP methods, and `pathTemplate`s; CLI `apigraft export`, `apigraft install codex`, and `apigraft ingest --format html`.
  - _Done Check:_ SOP update → write failing tests → verify fail → implement → `pnpm run check` → Guard the Bar + adversarial read-only review → flush `task_plan.md` & `progress.md` + commit.
- [x] **Slice 6: Negative Trigger Evals (`shouldNotTrigger`) & CLI Flags (`eval --agent` `B-006`, `grade --stdio` `B-007`)** (`4` code files: `src/eval/direct.ts`, `src/eval/agent.ts`, `src/compile/sdk-ts.ts`, `src/cli-commands.ts`; SOPs: `architecture/eval-and-mock.md`, `architecture/grade-and-diff.md`, `architecture/server-and-cli.md`; Tests: `tests/eval-mock.test.ts`, `tests/grade-diff.test.ts`, `tests/compile-install.test.ts`, `tests/server-cli.test.ts`)
  - _Consumes:_ `EvalCase.shouldNotTrigger` (`src/contracts/envelopes.ts`), `loadToolsFromTarget` (`src/grade/target.ts`), `createHttpAgentProvider` (`src/eval/agent.ts`), `AiBudgetGuard` (`src/security/logger.ts`).
  - _Produces:_ Auto-generated `shouldNotTrigger: true` (`toolName: "__none__"`) cases in `eval_cases.json`, direct + agent negative-routing evaluation support, `apigraft eval --agent --provider-endpoint <url> --model <model> [--api-key-env <envVar>]`, and `apigraft grade [target] --stdio <cmd> [--stdio-arg <arg>...]`.
  - _Interfaces / Changes:_
    - `src/compile/sdk-ts.ts`: update `generateEvalCases` to append a deterministic negative-routing case (`shouldNotTrigger: true`, `toolName: "__none__"`, `args: {}`, `expectOk: false`, `expectErrorCode: "OP_NOT_FOUND"`, out-of-scope `naturalLanguagePrompt`) when `spec.operations.length > 0`.
    - `src/eval/direct.ts`: handle `shouldNotTrigger: true` explicitly (verifying `OP_NOT_FOUND` and failing if any call succeeds or returns a different code).
    - `src/eval/agent.ts`: update `systemPrompt` to instruct returning `{"toolName": "__none__", "args": {}}` when no tool applies; for `shouldNotTrigger: true` cases, pass ONLY when model returns `toolName === "__none__"` with **zero** `invoke()` calls, and fail if model triggers any real tool.
    - `src/cli-commands.ts`: (`B-006`) add `--agent`, `--provider-endpoint <url>`, `--model <model>`, and `--api-key-env <envVar>` (reading credentials strictly from `process.env`, never raw CLI key flags) to `apigraft eval`, wiring `createHttpAgentProvider` + `AiBudgetGuard`; (`B-007`) make `grade [target]` optional positional and add `--stdio <cmd>` + repeatable `--stdio-arg <arg>` passing `stdioCommand: [cmd, ...args]` (`shell: false`) to `loadToolsFromTarget`, rejecting missing target+stdio with `VALIDATION_ERROR`.
  - _Test Cases (TDD Red → Green):_ `generateEvalCases` emits `shouldNotTrigger: true` (`toolName: "__none__"`) case; `runDirectEval` passes/fails `shouldNotTrigger` cases correctly; `runAgentEval` passes when model selects `"__none__"` (asserting `invoke` call count `=== 0`) and fails when model selects a real tool on a `shouldNotTrigger` case; CLI `apigraft eval --agent --provider-endpoint ... --model ... --api-key-env ...` against local mock OpenAI endpoint (and rejects missing env var with `VALIDATION_ERROR`); CLI `apigraft grade --stdio <node> --stdio-arg <script>` grades a live stdio MCP server and rejects missing `[target]` + `--stdio` with `VALIDATION_ERROR`.
  - _Done Check:_ SOP update → write failing tests → verify fail → implement → `pnpm run check` → Guard the Bar + adversarial read-only review → flush `task_plan.md` & `progress.md` + commit.

### Phase 3 Convergence Slices

- [x] **Convergence Slice C1: Fix Static `mcp-ts` `OPS` Type Mismatch (`TS2739`) & Generated `catch` Hygiene** (`1` code file: `src/compile/mcp-ts.ts`; Tests: `tests/compile-install.test.ts`; Cites: `architecture/schemas.md §5` `partial` [HIGH], `references/review-and-quality.md §1` `partial` [LOW])
  - _Test Cases (TDD Red → Green):_ `tsc --noEmit --strict` passes on compiled `mcp-ts` `src/server.ts` for static JSON-only, static `htmlSource`, and meta-mode outputs; generated `src/server.ts` contains zero bare `catch {}` blocks.

- [x] Pre-Checkpoint Convergence Audit (append-only) & Phase 3 Checkpoint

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
