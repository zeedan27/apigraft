![apigraft](docs/banner.png)

# apigraft

**Graft a self-healing API, typed SDK, and graded MCP server onto any authorized website, API specification, codebase, or declarative brief via one Canonical Operation IR (`GraftSpec`).**

## Architecture

![apigraft Architecture](docs/architecture.png)

`apigraft` unifies discovery (`ingest`, `learn`, `capture`), a tiered self-healing runtime (`call`, `result`, `heal`, `serve`, `mcp`), multi-target compilation & export (`compile`, `export`, `install`), and deterministic quality/drift checks (`grade`, `diff`, `eval`, `mock`) around a single Zod-validated `GraftSpec` v1.0.0 schema.

## Features

- **Zero-LLM Discovery & Ingestion (`ingest`, `learn`, `capture`):**
  - Deterministically ingest OpenAPI 3.0/3.1, Swagger 2.0, GraphQL SDL, `brief.yaml`, SSR/embedded HTML (`__NEXT_DATA__`, `__NUXT_DATA__`, JSON-LD, semantic `<table>` via `--format html` or `.html` auto-detection), and TypeScript/Python backend routes (Express, Fastify, Hono, Next.js App Router, FastAPI, Flask).
  - Learn parameterized operations from HAR 1.2 archives (`2+` learning examples + `1` held-out verification example, plus single-sample ID-like path parameterization) or live browser traffic via lazy `playwright-core` with `--channel <channel>` (automatic headless `msedge` → `chrome` fallback when Chromium is missing) or Chrome/Edge `--cdp`. Falls back to HTML structured extraction when a `200 OK` page emits zero XHR/fetch exchanges, and records pre-redacted observational warnings for rotating/signed headers.
- **Tiered Self-Healing Runtime (`call`, `result`, `heal`, `serve`, `mcp`):**
  - **Tier 1:** Plain HTTP `fetch` (`<= 15s` timeout, `10 MB` cap), including plain-HTTP HTML structured extraction.
  - **Tier 2:** Browserless rescan on endpoint, selector, or shape drift (covering both API routes and embedded HTML blocks).
  - **Tier 3:** Lazy Playwright/CDP recapture with atomic `GraftSpec` revision promotion.
  - Agent ergonomics: `--fields` projection, `32 KB` payload cap with local `result <cursorId>` continuation, `--changes` snapshot diffing, built-in `apigraft mcp` (`100/100` `A+` self-grade, with `manage_specs(action="search")` local BM25 search), and loopback `apigraft serve` (`127.0.0.1` REST + OpenAPI 3.1).
- **Multi-Target Compiler, Exporter & 8-Client Installer (`compile`, `export`, `install`):**
  - Emits standalone `sdk-ts` (browser/WebExtension MV3-safe and Biome/`tsc`-clean, with observational CORS/`Origin`/`Referer` notes in `SKILL.md` for web/HAR specs), `sdk-py` (`httpx` + `pydantic`), `mcp-ts` (`@modelcontextprotocol/sdk`), and `mcp-py` (`FastMCP`) packages with conditional HTML extraction, CRUD resource grouping, routing-aware `SKILL.md` (`USE FOR:` / `DO NOT USE FOR:`), `/.well-known/mcp.json`, and `eval_cases.json`.
  - Supports `--mode meta` on `mcp-ts` and `mcp-py` to emit a 3-tool BM25 MCP server (`search_operations`, `inspect_operation`, `call_operation`) for large specs.
  - Exports any `GraftSpec` to standalone, secret-free OpenAPI `3.1.0` JSON or YAML (`apigraft export`).
  - Idempotent client config installation across `8` clients (`claude-code`, `claude-desktop`, `cursor`, `vscode`, `gemini-cli`, `codex` TOML, `windsurf`, `cline`) with `.bak` backups.
- **Deterministic Quality, Drift & Offline Testing (`grade`, `diff`, `eval`, `mock`):**
  - 16-rule deterministic MCP grader (`G01`–`G16`) with JSON, Markdown, SVG badge, and Shields.io outputs (`--min-score`), plus `--stdio <cmd> [--stdio-arg <arg>...]` for live stdio MCP servers.
  - Live eval runner (`eval`) supporting direct assertions, `shouldNotTrigger` negative-routing checks, closed-loop `--auto-heal`, and opt-in `--agent` evaluation (`--provider-endpoint`, `--model`, `--api-key-env`).
  - Contract drift differ (`diff --fail-on-breaking` exit code `3`) and deterministic `127.0.0.1` HTTP + MCP mock server (`mock`).
- **Security Containment:**
  - **Redaction Firewall & Vault:** Strips raw secrets into `AuthRef` pointers at ingestion; stores credentials in an AES-256-GCM (`scrypt`, `0o600`) local vault (`apigraft vault`).
  - **SSRF & Path Guards:** Connection-time resolved IP validation (including redirects) against private/loopback/metadata ranges (`--allow-local` CLI-only), plus portable path-traversal containment.
  - **Write & Anti-Bot Safety:** Mutating operations require explicit `--allow-writes`; anti-bot/login walls halt immediately with `CHALLENGE_BLOCKED` / `AUTH_REQUIRED` (exit code `4`).

## Requirements

- Node.js `>= 22.13.0`
- `pnpm` (for development)
- Optional: `playwright-core` (for `capture` and Tier 3 `heal`)

## Quick Start

```bash
# Install dependencies and build
pnpm install
pnpm run build

# Ingest an OpenAPI spec into a GraftSpec
node dist/cli.js ingest ./openapi.yaml --spec-id my-api --json

# Execute a read-only operation with field projection
node dist/cli.js call my-api listItems --fields id,name --json

# Compile a standalone TypeScript MCP server (use --mode meta for 3-tool BM25 mode on large specs)
node dist/cli.js compile my-api --target mcp-ts --mode meta --out ./out-mcp --min-score 90

# Export a GraftSpec as a standalone secret-free OpenAPI 3.1.0 YAML document
node dist/cli.js export my-api --format yaml --out ./openapi.yaml

# Grade any MCP tools.json, GraftSpec, or compiled folder
node dist/cli.js grade ./out-mcp --min-score 90 --format markdown

# Compare revisions for breaking contract drift
node dist/cli.js diff my-api --from 1 --to 2 --fail-on-breaking
```

## CLI Commands

| Command                     | Description                                                                                                                               |
| --------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- |
| `ingest <source>`           | Ingest OpenAPI, Swagger, GraphQL SDL, `brief.yaml`, HTML (`--format html`), or codebase routes                                            |
| `learn <harFile>`           | Learn a `GraftSpec` from a HAR 1.2 archive                                                                                                |
| `capture <url>`             | Capture live browser traffic via Playwright (`--channel`) or `--cdp`, with zero-XHR HTML fallback                                         |
| `call <specId> <opId>`      | Execute an operation via the tiered self-healing runtime                                                                                  |
| `result <cursorId>`         | Read a truncated response from the local cursor store                                                                                     |
| `heal <specId> <opId>`      | Self-heal a drifted read-only operation                                                                                                   |
| `grade [target]`            | Grade an MCP `tools.json`, `GraftSpec`, directory, URL, or `--stdio <cmd>` server (`G01`–`G16`)                                           |
| `diff <specId>`             | Compare two revisions of a saved `GraftSpec` for drift                                                                                    |
| `compile <specId>`          | Compile a `GraftSpec` into `sdk-ts`, `sdk-py`, `mcp-ts`, or `mcp-py` (`--mode static\|meta`)                                              |
| `export <specIdOrFile>`     | Export a `GraftSpec` as a standalone, secret-free OpenAPI `3.1.0` JSON or YAML document                                                   |
| `install <client> <name>`   | Idempotently install an MCP server for `claude-code`, `claude-desktop`, `cursor`, `vscode`, `gemini-cli`, `codex`, `windsurf`, or `cline` |
| `eval <specId> <casesFile>` | Run direct or `--agent` `EvalCase` assertions (incl. `shouldNotTrigger`) with optional `--auto-heal`                                      |
| `mock`                      | Start deterministic `127.0.0.1` HTTP + MCP mock server                                                                                    |
| `serve`                     | Start hardened `127.0.0.1` REST + OpenAPI 3.1 server                                                                                      |
| `mcp`                       | Start built-in `apigraft` MCP server (`stdio` or loopback `http`, incl. `manage_specs(action="search")`)                                  |
| `vault <action> [authRef]`  | Manage sealed local credentials (`list`, `set`, `delete`)                                                                                 |

### Exit Codes

- `0`: OK
- `1`: Runtime, upstream, or internal error (`RATE_LIMITED`, `UPSTREAM_TIMEOUT`, `SCHEMA_DRIFT`, `HEAL_FAILED`, `PLAYWRIGHT_BROWSER_MISSING`, `INTERNAL_ERROR`)
- `2`: Validation, missing spec/operation, or CLI usage error (`VALIDATION_ERROR`, `SPEC_NOT_FOUND`, `OP_NOT_FOUND`)
- `3`: Breaking contract diff detected (`BREAKING_DIFF` with `--fail-on-breaking`)
- `4`: Policy or security block (`WRITE_NOT_ALLOWED`, `AUTH_REQUIRED`, `CHALLENGE_BLOCKED`, `SSRF_BLOCKED`, `PATH_VIOLATION`, `BUDGET_EXCEEDED`)

## Development

```bash
pnpm run check   # biome check, tsc --noEmit, vitest run, tsup build
```

## License

MIT
