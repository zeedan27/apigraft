# apigraft — Maintenance, Runbooks & Deferred Triggers

> Layer 1 operational runbook for `apigraft` (Cycle 3 T1 Production CLI, Runtime Engine, Library, Built-in MCP & Loopback REST Server).

## 1. Operational Runbooks

- **Health & Readiness Probes (`apigraft serve` / `apigraft mcp --transport http`):**
  - `GET /healthz/live` returns `200 {"ok":true,"status":"ready"}` (unauthenticated liveness check, `Host` header validated against loopback allowlist).
  - `GET /healthz/ready` (on `apigraft serve`) returns `200 {"ok":true,"status":"ready"}` once the loopback HTTP server is listening.
- **Structured Runtime Logs (`<stateRoot>/logs/runtime.jsonl`):**
  - Default `<stateRoot>` is `~/.apigraft` (overridable via `APIGRAFT_HOME` or `--state-root`).
  - Every `executeCall` invocation appends a pre-redacted JSONL record (`ts`, `event`, `specId`, `opId`, `tier`, `code`, `latencyMs`, optional `message`) with secrets scrubbed by `redactValue`.
- **Rolling 24h AI Spend Ledger (`<stateRoot>/ledger/ai-spend.jsonl`):**
  - Tracks opt-in `--llm` / `eval --agent` token spend against `APIGRAFT_DAILY_BUDGET_USD` (default `$5.00`) and per-run caps (`8` steps, `60,000 ms`, `$0.50` evaluated at `85%`).
  - If `BUDGET_EXCEEDED` (exit code `4`) fires, inspect `<stateRoot>/ledger/ai-spend.jsonl` or fall back to deterministic `--no-llm` workflows.
- **Continuation Cursor Store (`<stateRoot>/cursors/`):**
  - Responses exceeding `32 KB` are truncated with a `cursorId` (`30 min` TTL, max `100` entries). Retrieve full payloads offline via `apigraft result <cursorId> --json`.
- **Contract Drift & Self-Healing Triage:**
  - Detect upstream drift: `apigraft diff <specId> --from <revA> --to <revB> --fail-on-breaking` (exit code `3` on breaking drift).
  - Heal drifted read-only operations: `apigraft heal <specId> <opId> --max-tier 3` (atomically promotes a new `GraftSpec` revision).
  - Browser launch missing (`PLAYWRIGHT_BROWSER_MISSING`, exit code `1`): when neither `--cdp` nor `--channel` is supplied and Playwright's bundled Chromium is absent, `apigraft` automatically tries headless system `msedge` → `chrome`; if none are available, remediate with `npx playwright install chromium`, `--channel <channel>`, or `--cdp <url>`.
  - Anti-bot / login walls (`CHALLENGE_BLOCKED` / `AUTH_REQUIRED`, exit code `4`) halt immediately by policy; never bypass challenges.
- **HTML Structured Extraction (`ingest --format html`, zero-XHR `capture` fallback, Tier 1/2):**
  - Parses `__NEXT_DATA__`, `__NUXT_DATA__`, `application/ld+json`, and semantic `<table>` blocks with zero external DOM dependencies under the `10 MB` streaming body cap and Redaction Firewall.
  - Tier 1 executes `extraction.htmlSource` operations directly over plain HTTP (`accept: text/html,application/xhtml+xml`); Tier 2 rescans shifted HTML block indices/kinds without launching Playwright.
- **Local BM25 Search & Meta-MCP (`mcp`, `compile --mode meta`):**
  - `apigraft mcp` (`manage_specs(action="search", query, limit)`) and `compile --mode meta` (`mcp-ts`/`mcp-py` 3-tool servers) rank operations locally with BM25 (`k1 = 1.5`, `b = 0.75`, strict `score > 0` floor + non-empty `emptyReason`).
- **OpenAPI 3.1 Export, 8-Client Installer, Live Stdio Grading & Agent Evals:**
  - `apigraft export <specIdOrFile> [--format json|yaml] [--out <file>]` emits secret-free OpenAPI `3.1.0` documents.
  - `apigraft install` updates `claude-code`, `claude-desktop`, `cursor`, `vscode`, `gemini-cli`, `codex` (TOML `[mcp_servers.<serverName>]`), `windsurf`, and `cline` atomically with `.bak` backups.
  - `apigraft grade --stdio <cmd> [--stdio-arg <arg>...]` grades live stdio MCP servers (`shell: false`); `apigraft eval --agent` reads provider credentials strictly from `process.env` via `--api-key-env` under `AiBudgetGuard`.

## 2. Release & Rollback Procedures

- **Pre-Release Checklist (Gate 2):**
  1. Confirm `git status` is clean and no `.env*` (other than `.env.example`) or `.tmp/` artifacts are tracked.
  2. Run `pnpm run check` (`biome check .`, `tsc --noEmit`, `vitest run`, `tsup`).
  3. Run `gitleaks detect --source . --no-banner` (0 leaks).
  4. Run `pnpm audit --prod` (0 known vulnerabilities).
  5. Run `npm pack --dry-run` to confirm only `dist/`, `skills/`, and `package.json` are packaged.
  6. Run live compiled CLI smoke + built-in MCP self-grade (`>= 90 / 100`).
- **Release Execution (Deploy Rule):**
  - Release only committed code via GitHub Actions CI or user-approved `npm publish` from a clean working tree.
- **Post-Publish Rollback:**
  - Re-point dist-tag to the last verified version: `npm dist-tag add apigraft@<prev-version> latest` and deprecate the faulty version (`npm deprecate apigraft@<bad-version> "Regression; use <prev-version>"`).
  - Revert the offending commit on `master` via `git revert <sha>` and re-run CI.
- **Numeric Rollback Criteria (Trigger Immediately If):**
  - Non-browser CLI cold start (`node dist/cli.js --help`) exceeds `500 ms`.
  - Built-in `apigraft mcp` self-grade drops below `90 / 100`.
  - Any `G16` secret-leak finding or `gitleaks` alert triggers.
  - Canonical `pnpm run check` fails on `master`.

## 3. Secret Rotation

- **Vault Credentials (`apigraft vault`):**
  - Rotate a stored API key or cookie without touching `GraftSpec` files: `apigraft vault set <authRef> --value-env <NEW_ENV_VAR>`.
  - Revoke an entry: `apigraft vault delete <authRef>`.
- **Vault Master Key (`<stateRoot>/vault/.vault.key` or `APIGRAFT_VAULT_KEY`):**
  - Stored with `0o600` permissions in `<stateRoot>/vault/.vault.key` alongside `<stateRoot>/vault/<authRef>.enc.json` entries. To rotate: export needed `authRef` values into environment variables, remove `<stateRoot>/vault/.vault.key` and `<stateRoot>/vault/*.enc.json` (or re-seed in a new `APIGRAFT_HOME`), and re-run `apigraft vault set` for each `authRef`.
- **Loopback Server Bearer Token (`apigraft serve`):**
  - Auto-generated per process via `randomBytes(24).toString("hex")` (or passed explicitly via `--token`). Restart `apigraft serve` to rotate immediately.
- **CI Secrets:**
  - `.github/workflows/ci.yml` uses only `GITHUB_TOKEN` with `permissions: contents: read`. Never commit API keys to `.agents/mcp_config.json` or repository files.

## 4. Deferred Layer Revisit Triggers

| Layer                       | Status   | Revisit Trigger                                                                                   |
| --------------------------- | -------- | ------------------------------------------------------------------------------------------------- |
| 1 Frontend                  | Deferred | Cycle 2+ when interactive visual inspector or TUI is prioritized (`findings.md` Backlog `B-001`). |
| 3 Database & Storage        | Lite     | Multi-user hosted registry or team sync (`> 1` concurrent writer host, Backlog `B-002`).          |
| 4 Auth & Permissions        | Required | Multi-tenant RBAC/OAuth server for hosted mode (Backlog `B-002`).                                 |
| 5 Hosting & Deployment      | Required | Launching a hosted SaaS control plane or shared catalog (Backlog `B-002`).                        |
| 6 Cloud & Compute           | Lite     | Offloading browser/eval workloads to remote sandboxes (`> 10` parallel browser sessions).         |
| 7 CI/CD & Version Control   | Required | Multi-OS matrix signing/notarization for native binaries.                                         |
| 8 Security & RLS            | Required | Multi-tenant cloud storage requiring database RLS (Backlog `B-002`).                              |
| 9 Rate Limiting             | Required | Exposing `serve` beyond loopback behind a reverse proxy (`> 100 req/s`).                          |
| 10 Caching & CDN            | Lite     | Sharing cache across distributed workers (`> 1` node, Backlog `B-002`).                           |
| 11 Load Balancing & Scaling | Deferred | Deploying `serve` as a shared multi-worker HTTP service (`> 50` concurrent callers).              |
| 12 Error Tracking & Logs    | Required | Opt-in enterprise OTel/Sentry exporter (`> 1` managed node).                                      |
