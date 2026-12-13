# apigraft — Findings, Architecture & Layer Decisions

## 1. Product Vision, Personas & Core Capabilities

### North Star

Graft a live self-healing API, typed SDK, and graded MCP server onto any authorized website, API specification, codebase, or declarative brief via one Canonical Operation IR (`GraftSpec`).

### Target Personas

1. **Coding-Agent Users** (Claude Code, Codex, Cursor, VS Code): Need fast, reliable, token-efficient tools for websites and internal services without driving a slow browser on every read.
2. **AI & Platform Engineers**: Wrap undocumented web workflows, OpenAPI/GraphQL specs, or existing Express/Fastify/Hono/Next.js/FastAPI/Flask codebases into typed SDKs and ergonomic MCP servers.
3. **CI/CD & Quality Gates**: Enforce deterministic MCP usability scores (`--min-score`), detect upstream contract drift (`diff --fail-on-breaking`), and run offline deterministic mock/eval suites.

### Unified Pipeline & Net-New Capabilities

1. **Discover & Ingest (`learn`, `capture`, `ingest`)**
   - `learn`: Deterministic multi-example HTTP/browser traffic diffing — `learnOperationFromExamples` requires at least 2 learning examples plus 1 held-out verification example to parameterize URL/query/header/body inputs and infer response extraction pointers. For `< 3`-example HAR/capture synthesis, `clusterExchangesToOperations` deterministically parameterizes dynamic ID-like path segments (pure integers, UUIDs, `>= 8`-char hex tokens containing digits or `>= 16` hex chars, and `>= 16`-char mixed-case/digit base64url/alphanumeric tokens—never lowercase kebab-case route slugs such as `generate-email` or `message-list`) into `{id}`/`{id2}` `location: "path"` parameters. Both paths strip leading generic namespace prefixes (`api`, `rest`, `graphql`, `v\d+`) to derive semantic `resource` nouns and `opId`s from the full normalized static path segments.
   - `capture`: Guided Playwright or Chrome CDP session recording HAR 1.2 traffic and clustering endpoints into candidate operations. Supports `--channel <channel>`, attempts headless system `msedge`/`chrome` channel fallback when Playwright's bundled Chromium binary is absent and no explicit `--channel`/`--cdp` is specified, and fails loudly with `PLAYWRIGHT_BROWSER_MISSING` when no browser executable is available (propagated cleanly through Tier 3 `heal`).
   - `ingest`: Deterministic zero-LLM ingestion for OpenAPI 3.0/3.1, Swagger 2.0, GraphQL SDL, HAR 1.2, `brief.yaml`, and static TypeScript/Python route scanners (Express, Fastify, Hono, Next.js App Router `route.ts`, FastAPI, Flask) with `--include`/`--exclude` glob scoping.
2. **Canonical Operation IR (`GraftSpec` v1.0.0)**
   - Single Zod-validated intermediate representation holding endpoints, JSON Schemas, `AuthPolicy` pointers, extraction pointers, `readOnlyHint`/`destructiveHint`/`idempotentHint`/`openWorldHint` annotations, scope filters, and CRUD resource groupings.
   - **Auth & Secret Redaction Firewall:** Strips raw cookies, bearer tokens, API keys, and high-entropy secrets at the ingestion boundary, replacing them with typed `AuthRef` pointers before persistence or compilation.
3. **Tiered Self-Healing Runtime (`call`, `result`, `heal`, `serve`, `mcp`)**
   - **Tier 1 (Plain HTTP):** Native Node `fetch` with `<= 15,000 ms` default timeout and `10 MB` streaming body cap.
   - **Tier 2 (Browserless Rescan):** Re-parses HTML/bundle/HAR artifacts without launching a browser when Tier 1 fails due to endpoint or selector drift.
   - **Tier 3 (Lazy Browser Recapture):** Lazy-loads `playwright-core` (or attaches to user Chrome via `--cdp`) to recapture and atomically promote a new `GraftSpec` revision.
   - **Agent Ergonomics:** `--fields` projection, `32 KB` default response cap with local zero-network `result <cursorId>` continuation (TTL `30 min`, max `100` entries), and `--changes` snapshot diffing.
   - **Local Surfaces:** Built-in stdio/HTTP MCP server (`apigraft mcp`) and loopback REST + OpenAPI 3.1 server (`apigraft serve`).
4. **Multi-Target Compiler & Client Installer (`compile`, `install`)**
   - Emits standalone `sdk-ts`, `sdk-py` (`httpx` + `pydantic`), `mcp-ts` (`@modelcontextprotocol/sdk`), and `mcp-py` (`FastMCP`) packages.
   - `sdk-ts` emits browser- and WebExtension-MV3-safe clients (`(input, init) => globalThis.fetch(input, init)` default wrapper preventing `Illegal invocation` on `WorkerGlobalScope`, plus `typeof process !== "undefined"` guard around `process.env`) with zero dead code or lint noise (omits unused `authToken` when `auth.kind === "none"`, emits `const path` when no path params exist, emits `cookies` array only when cookie params exist, and uses template literals and `headers.Cookie` dot access).
   - Automatic CRUD resource grouping (`3+` operations on the same resource → `manage_<resource>(action=...)`), `verbose` vs. compact response projection, `SKILL.md` agent usage guide (including an observational browser/WebExtension CORS & `Origin`/`Referer` runtime note for `sdk-ts` compiled from `web-learn`/`har-capture` specs—strictly observational, never generating header-spoofing or MV3 DNR bypass rules), `/.well-known/mcp.json` discovery manifest, and `eval_cases.json`.
   - Idempotent client config installer (`claude-code`, `claude-desktop`, `cursor`, `vscode`) with `.bak` backup before mutation.
5. **Quality, Drift & Offline Testing (`grade`, `eval`, `diff`, `mock`)**
   - **16-Rule Deterministic MCP Grader (`G01`–`G16`):** Zero-LLM static scoring (`0–100`) covering tool count, token budget, descriptions, parameter types/descriptions, enums vs. prose, naming consistency, CRUD grouping, safety hints, near-duplicates, schema validity, and security/secret-leak checks (`G16`), with SVG/shields badges and `--min-score` CI gating.
   - **Live Eval Runner (`eval`):** Deterministic direct tool-call assertions plus opt-in `--agent` tool-selection evals, with closed-loop `--auto-heal` triggering `heal` + `diff` when web-derived specs fail from upstream drift.
   - **Contract Drift Differ (`diff`):** Classifies `breaking` vs. `non_breaking` changes between spec revisions (`--fail-on-breaking` exit code `3`).
   - **Deterministic Offline Mock & Replay Sandbox (`mock`):** Serves HTTP + MCP fixtures on `127.0.0.1` derived from HARs or `GraftSpec` examples for zero-cost offline CI/agent testing.

---

## 2. Non-Goals, Policy Refusals & Measurable Thresholds

### Explicit Non-Goals & Policy Refusals

- **No Anti-Bot or Auth Bypass:** Never bypasses logins, paywalls, CAPTCHAs, or anti-bot challenges; halts immediately with `CHALLENGE_BLOCKED` or `AUTH_REQUIRED` (CLI exit code `4`).
- **Write Safety:** Never executes non-`readOnly` mutations without explicit `--allow-writes`; never auto-retries mutating calls on timeout (`unknown` outcome).
- **SSRF & Local Network Guard:** Blocks private, loopback, link-local, and cloud-metadata peer IPs on remote fetches (and every redirect hop) unless the CLI operator explicitly passes `--allow-local` (never controllable via MCP or LLM arguments).
- **Zero Telemetry:** No analytics, phone-home beacons, or external catalog uploads.

### Measurable Thresholds ("Unit Tests for English")

- **Non-Browser CLI Cold Start:** `--help`, `grade tools.json`, `diff`, and local `ingest` complete in `<= 500 ms`.
- **Built-in MCP Self-Grade:** `apigraft mcp` scores `>= 90 / 100` (`Grade A`) on its own 16-rule grader.
- **Generated `sdk-ts` Static Hygiene & Browser Runtime Compatibility:** Compiled `sdk-ts` output passes `biome check` and `tsc --noEmit --noUnusedLocals --noUnusedParameters` with `0` errors/warnings across both `auth.kind === "none"` (no path/cookie params) and authenticated parameterized specs, and executes cleanly when `globalThis.fetch` enforces `this === globalThis` with `process` undefined.
- **Two-Tier Runtime AI Caps (`--llm` / `eval --agent`):**
  - Per-run limits: `maxSteps = 8`, `maxDurationMs = 60,000`, `maxCostUsd = $0.50` (evaluated at `85%` ceiling before dispatching next step).
  - Global rolling 24h append-only ledger cap: `$5.00` (`APIGRAFT_DAILY_BUDGET_USD`), falling back deterministically to `--no-llm` where supported or failing loudly with `BUDGET_EXCEEDED`.
- **Co-Pilot Live Verification Boundary (Phase 5):** Attaching `--cdp` to a live user-launched headed Chrome session (`chrome://inspect/#remote-debugging`) requires native user consent prompt interaction (`[PENDING CO-PILOT VERIFICATION]`); headless Playwright and loopback servers verify directly in automated checks.

---

## 3. 12-Layer Decision Table

| Layer                       | Status   | Selected Tech                                                                                                                                  | Rationale                                                                                                 | Revisit Trigger                                                                                              |
| --------------------------- | -------- | ---------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| 1 Frontend                  | Deferred | None (Headless CLI, Library, Built-in MCP, Loopback HTTP, Agent Skill)                                                                         | Fastest path to deterministic core engine; skips UI design overhead in Cycle 1.                           | Cycle 2+ when interactive visual inspector or TUI is prioritized (Backlog `B-001`).                          |
| 2 APIs & Backend            | Required | TypeScript 5.x (Node `>= 22.13`, ESM), `zod`, `commander`, `@modelcontextprotocol/sdk`, `yaml`, `graphql`                                      | Single-language core with native `fetch`, strong typing, and Zod as single canonical schema artifact.     | Revisit if native non-JS AST parsing requires out-of-process language bridges (Backlog `B-004`).             |
| 3 Database & Storage        | Lite     | Atomic local filesystem (`~/.apigraft/` & `.apigraft/`): JSON/YAML specs, JSONL logs/ledger, temp-file + rename                                | Zero external DB setup; fits local-first T1 CLI/runtime with atomic revisioned persistence.               | Revisit if multi-user hosted registry or team sync is added (`> 1` concurrent writer host, Backlog `B-002`). |
| 4 Auth & Permissions        | Required | Local AES-256-GCM encrypted cookie/token vault (`scrypt` KDF, `0o600`), loopback bearer token for `serve`, explicit `--allow-writes`           | Protects local credentials at rest and prevents unauthenticated local HTTP abuse or accidental mutations. | Revisit when adding multi-tenant RBAC/OAuth server for hosted mode (Backlog `B-002`).                        |
| 5 Hosting & Deployment      | Required | npm package (`apigraft`) + generated `Dockerfile` & `pyproject.toml`/`package.json` for compiled MCP targets                                   | Standard distribution for CLI/library users and containerized/stdio MCP servers.                          | Revisit if launching a hosted SaaS control plane or shared catalog (Backlog `B-002`).                        |
| 6 Cloud & Compute           | Lite     | Local host execution + lazy `playwright-core` + opt-in bounded LLM providers (Anthropic, OpenAI, OpenRouter, local Ollama)                     | Keeps core deterministic and zero-cost; browser and LLM dependencies activate only when requested.        | Revisit if offloading browser/eval workloads to remote sandboxes (`> 10` parallel browser sessions).         |
| 7 CI/CD & Version Control   | Required | GitHub Actions (40-char pinned SHAs, `permissions: contents: read`), `pnpm run check`, secret scanning (`gitleaks`)                            | Enforces deterministic quality gates, grade thresholds, and secret hygiene on every PR.                   | Revisit if adding multi-OS matrix signing/notarization for native binaries.                                  |
| 8 Security & RLS            | Required | Ingestion Redaction Firewall, connection-time SSRF/DNS-rebinding guard, portable path containment, `0o600` vault                               | Prevents secret leaks, SSRF, prompt injection execution, and path traversal during capture and codegen.   | Revisit if introducing multi-tenant cloud storage requiring database RLS (Backlog `B-002`).                  |
| 9 Rate Limiting             | Required | Outbound per-origin token bucket on `call`/`learn`/`heal` + inbound fixed-window rate limiter on loopback `serve`                              | Prevents accidental upstream hammering and local server resource exhaustion.                              | Revisit if exposing `serve` beyond loopback behind a reverse proxy (`> 100 req/s`).                          |
| 10 Caching & CDN            | Lite     | Local TTL response cache, `32 KB` output cap + `result <cursorId>` continuation store (`30 min` TTL, max `100` entries), `--changes` snapshots | Minimizes redundant network calls and agent context token burn without external cache infra.              | Revisit if sharing cache across distributed workers (`> 1` node, Backlog `B-002`).                           |
| 11 Load Balancing & Scaling | Deferred | Single-process bounded concurrency (`p-limit` / semaphore) + `/healthz/live` & `/healthz/ready` on `serve`                                     | Local CLI/MCP/loopback server runs single-process per user/agent session.                                 | Revisit if deploying `serve` as a shared multi-worker HTTP service (`> 50` concurrent callers).              |
| 12 Error Tracking & Logs    | Required | Pre-redacted structured JSONL logs (`~/.apigraft/logs/`), bounded-cardinality latency histograms, `--json` error envelopes                     | Ensures debuggable negative-path failures and auditability without leaking secrets.                       | Revisit if shipping opt-in enterprise OTel/Sentry exporter (`> 1` managed node).                             |

---

## 4. Threat Sketch (T1+)

| Critical Asset                       | Attack Vector                                                                                                                                                     | Deterministic Mitigation                                                                                                                                                                                             |
| ------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Sealed Vault Credentials**         | Capture/learn records raw `Cookie`, `Authorization`, `x-api-key`, or high-entropy tokens into `GraftSpec` or logs.                                                | **Redaction Firewall** at ingestion boundary strips secrets into `AuthRef` pointers; pre-log redactor scrubs all headers/tokens; vault uses AES-256-GCM + `scrypt` (`0o600`).                                        |
| **Local Network & Host**             | Malicious OpenAPI server URL, HAR entry, or `302` redirect targets `127.0.0.1`, `169.254.169.254`, or private RFC1918 IPs (SSRF / DNS rebinding).                 | Connection-time resolved IP check against loopback/private/link-local/metadata ranges on initial request and **every redirect hop**; strip `Authorization` on cross-origin redirects; `--allow-local` CLI-only flag. |
| **Agent / LLM Context**              | Third-party HTML, OpenAPI descriptions, or API responses embed prompt-injection directives.                                                                       | Strict data-only boundary framing in `--llm` / `eval --agent` prompts; never execute model-supplied shell strings; deterministic schema validation before tool dispatch.                                             |
| **User Filesystem**                  | Crafted OpenAPI `title`, `operationId`, or `resource` name uses `..`, absolute paths, symlinks, Windows reserved names (`CON`, `NUL`, `COM1`), or NTFS ADS (`:`). | Portable component-aware `path.relative` containment check rejecting traversal, symlinks escaping output dir, Windows reserved device names, trailing dots/spaces, and `:`.                                          |
| **Subprocess / Shell Execution**     | `grade` or `eval` invokes stdio MCP server commands or compiled runners with unescaped arguments.                                                                 | Execute subprocesses via `execFile`/`spawn` with `shell: false` and explicit `argv` arrays; validate command boundaries and enforce wall-clock + byte output caps.                                                   |
| **Loopback `serve` / `mock` Server** | Local malicious web page sends cross-origin requests (CSRF / DNS rebinding) to `127.0.0.1`.                                                                       | Bind strictly to `127.0.0.1`, validate `Host` header against loopback allowlist, disable permissive CORS, and require per-session bearer token on `serve` endpoints.                                                 |
| **Developer LLM Budget**             | Runaway `eval --agent` or `capture --llm` loop burns API credits.                                                                                                 | Two-tier caps: per-run (`8` steps, `60s`, `$0.50` checked at `85%`) + global rolling 24h append-only JSONL spend ledger (`$5.00` default).                                                                           |

---

## 5. Backlog (Future Cycles)

| ID      | Type    | Item                                                                                                                                              | Priority / Revisit Trigger                                                                                | Target Track               |
| ------- | ------- | ------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------- | -------------------------- |
| `B-001` | Feature | Interactive Web Inspector & Terminal TUI for browsing `GraftSpec`, diffs, and live traces                                                         | Medium / After Cycle 1 CLI + MCP engine ships                                                             | Track A (with Subphase 1B) |
| `B-002` | Feature | Opt-in Shared Cloud Spec Catalog & Verification Registry                                                                                          | Low / When local spec format stabilizes across `>= 20` sites                                              | Track A                    |
| `B-003` | Feature | Additional typed SDK emitters (Go, Rust, Java, C#)                                                                                                | Medium / User demand beyond `sdk-ts` and `sdk-py`                                                         | Track A                    |
| `B-004` | Feature | Additional static codebase route analyzers (Go Gin/Echo, Rust Axum/Actix, Java Spring, Ruby Rails)                                                | Medium / Demand for non-TS/Python backend scanning                                                        | Track A                    |
| `B-005` | Feature | Protobuf / gRPC `.proto` ingestion and MCP compilation                                                                                            | Low / Demand for gRPC service wrapping                                                                    | Track A                    |
| `B-006` | Feature | Expose `--agent` + provider/model flags on `apigraft eval` CLI command (`src/eval/agent.ts` ready)                                                | Low / After Cycle 1 Phase 4 polish                                                                        | Track A                    |
| `B-007` | Feature | Expose `--stdio <cmd>` flag on `apigraft grade` CLI command (`loadFromStdio` ready)                                                               | Low / After Cycle 1 Phase 4 polish                                                                        | Track A                    |
| `B-008` | Feature | Passive `Origin`/`Referer` & CORS response-header observation metadata on `GraftSpec` operations (observational only; zero DNR/bypass generation) | Low / When browser-extension or SPA consumer workflows require per-operation CORS hints beyond `SKILL.md` | Track A                    |
| `B-009` | Bugfix  | Safe element-wise `compactFields` formatting in `src/compile/sdk-ts.ts` (avoid `.replace(/","/g, '", "')` on field names containing `","`)        | Low / Next `sdk-ts` polish batch                                                                          | Track B                    |
| `B-010` | Bugfix  | Exempt digit-bearing lowercase `snake_case` static path segments in `isIdLikeSegment` (`src/learn/diff-learner.ts`)                               | Medium / Next `learn` polish batch                                                                        | Track B                    |
| `B-011` | Bugfix  | Prevent path/query arg collision overwrite in `examples[0].args` (`src/learn/diff-learner.ts`)                                                    | Low / Next `learn` polish batch                                                                           | Track B                    |
| `B-012` | Bugfix  | Validate non-empty `options.channel` before `cdpUrl` branch in `captureBrowserTraffic` (`src/learn/browser-capture.ts`)                           | Low / Next `capture` polish batch                                                                         | Track B                    |
