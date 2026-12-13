---

name: apigraft
description: Use when turning websites, OpenAPI/GraphQL specs, HAR captures, or backend codebases into self-healing APIs, typed SDKs, or graded MCP servers via the apigraft CLI and MCP server.
---

# apigraft Skill

`apigraft` unifies discovery (`ingest`, `learn`, `capture`), a tiered self-healing runtime (`call`, `result`, `heal`, `serve`, `mcp`), multi-target compilation (`compile`, `install`), and deterministic quality/drift checks (`grade`, `diff`, `eval`, `mock`) around one canonical `GraftSpec` IR.

## Quick Workflow

1. **Ingest or Learn a `GraftSpec`:**
   - Static specs or codebases: `apigraft ingest <fileOrDir> --spec-id <slug> --json`
   - HAR 1.2 traffic: `apigraft learn <harFile> --spec-id <slug> --json`
   - Live browser capture: `apigraft capture <url> --spec-id <slug> [--channel <channel>] [--cdp <url>] --json`
2. **Execute Operations Safely:**
   - Read-only call with field projection: `apigraft call <specId> <opId> --args '{"id":"1"}' --fields id,name --json`
   - Continuation cursor for responses > 32 KB: `apigraft result <cursorId> --json`
   - Mutating operations require explicit `--allow-writes`.
3. **Grade, Diff, Compile, and Install:**
   - Grade MCP tools (16 deterministic rules `G01`–`G16`): `apigraft grade <target> --min-score 90 --format markdown`
   - Detect breaking drift: `apigraft diff <specId> --from 1 --to 2 --fail-on-breaking`
   - Compile standalone SDK or MCP package: `apigraft compile <specId> --target mcp-ts --out ./out --min-score 90`
   - Install into MCP client: `apigraft install claude-code <name> --command node --args ./out/dist/server.js`
4. **Offline Mock & Closed-Loop Auto-Heal Eval:**
   - Start deterministic loopback mock: `apigraft mock --spec <specId> --port 4010`
   - Run eval with auto-heal: `apigraft eval <specId> ./eval_cases.json --auto-heal --json`
5. **Built-in MCP & Loopback Server:**
   - Built-in MCP server (stdio or loopback HTTP): `apigraft mcp --transport stdio` or `apigraft mcp --transport http --port 4020`
   - Loopback REST + OpenAPI 3.1 server: `apigraft serve --port 4030`

## Exit Codes

- `0`: OK
- `1`: Runtime, upstream, or internal error (`RATE_LIMITED`, `UPSTREAM_TIMEOUT`, `SCHEMA_DRIFT`, `HEAL_FAILED`, `PLAYWRIGHT_BROWSER_MISSING`, `INTERNAL_ERROR`)
- `2`: Validation, missing spec/operation, or CLI usage error (`VALIDATION_ERROR`, `SPEC_NOT_FOUND`, `OP_NOT_FOUND`)
- `3`: Breaking contract diff detected (`BREAKING_DIFF` with `--fail-on-breaking`)
- `4`: Policy or security block (`WRITE_NOT_ALLOWED`, `AUTH_REQUIRED`, `CHALLENGE_BLOCKED`, `SSRF_BLOCKED`, `PATH_VIOLATION`, `BUDGET_EXCEEDED`)

## Safety Rules

- **Credentials:** Store secrets only via `apigraft vault set <authRef> --value-env <ENV_VAR>`. Never pass raw secrets in `GraftSpec` files or CLI arguments.
- **Anti-Bot & Auth Walls:** `apigraft` halts immediately with `CHALLENGE_BLOCKED` or `AUTH_REQUIRED` (exit code `4`) and never bypasses CAPTCHAs or logins.
- **Local Network Guard:** Loopback/private targets are blocked by default unless the CLI operator explicitly passes `--allow-local`.
