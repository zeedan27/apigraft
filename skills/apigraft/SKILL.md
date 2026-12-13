---

name: apigraft
description: Use when turning websites, OpenAPI/GraphQL specs, HTML pages, HAR captures, or backend codebases into self-healing APIs, typed SDKs, OpenAPI 3.1 exports, or graded MCP servers via the apigraft CLI and MCP server.
---

# apigraft Skill

`apigraft` unifies discovery (`ingest`, `learn`, `capture`), a tiered self-healing runtime (`call`, `result`, `heal`, `serve`, `mcp`), multi-target compilation & export (`compile`, `export`, `install`), and deterministic quality/drift checks (`grade`, `diff`, `eval`, `mock`) around one canonical `GraftSpec` IR.

## Quick Workflow

1. **Ingest, Learn, or Capture a `GraftSpec`:**
   - Static specs, HTML pages (`__NEXT_DATA__`, `__NUXT_DATA__`, JSON-LD, semantic `<table>`), or codebases: `apigraft ingest <fileOrDirOrUrl> --spec-id <slug> [--format html] --json`
   - HAR 1.2 traffic: `apigraft learn <harFile> --spec-id <slug> --json`
   - Live browser capture (falls back to HTML structured extraction on `200 OK` pages with zero XHR/fetch traffic): `apigraft capture <url> --spec-id <slug> [--channel <channel>] [--cdp <url>] --json`
2. **Execute & Self-Heal Operations Safely:**
   - Read-only call (supports plain-HTTP HTML extraction and field projection): `apigraft call <specId> <opId> --args '{"id":"1"}' --fields id,name --json`
   - Continuation cursor for responses > 32 KB: `apigraft result <cursorId> --json`
   - Self-heal drifted endpoints or HTML blocks: `apigraft heal <specId> <opId> --json`
   - Mutating operations require explicit `--allow-writes`.
3. **Grade, Diff, Compile, Export & Install:**
   - Grade MCP tools (`G01`–`G16`, including live stdio MCP servers): `apigraft grade [target] [--stdio <cmd> --stdio-arg <arg>...] --min-score 90 --format markdown`
   - Detect breaking drift: `apigraft diff <specId> --from 1 --to 2 --fail-on-breaking`
   - Compile standalone SDK or MCP package (`--mode meta` emits 3 BM25 tools for large `mcp-ts`/`mcp-py` specs): `apigraft compile <specId> --target mcp-ts --mode <static|meta> --out ./out --min-score 90`
   - Export standalone secret-free OpenAPI 3.1.0 JSON/YAML: `apigraft export <specIdOrFile> --format yaml --out ./openapi.yaml`
   - Install idempotently into 8 MCP clients (`claude-code`, `claude-desktop`, `cursor`, `vscode`, `gemini-cli`, `codex`, `windsurf`, `cline`): `apigraft install <client> <name> --command node --args ./out/dist/server.js`
4. **Offline Mock & Eval (Direct, Agent & Negative Trigger):**
   - Start deterministic loopback mock: `apigraft mock --spec <specId> --port 4010`
   - Run direct or agent evals (including `shouldNotTrigger` negative routing assertions): `apigraft eval <specId> ./eval_cases.json [--auto-heal] [--agent --provider-endpoint <url> --model <model> --api-key-env <ENV_VAR>] --json`
5. **Built-in MCP & Loopback Server:**
   - Built-in MCP server (supports `manage_specs(action="search", query, limit)` local BM25 search): `apigraft mcp --transport stdio` or `apigraft mcp --transport http --port 4020`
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
