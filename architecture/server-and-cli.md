# SOP: Built-in MCP Server, Loopback REST/OpenAPI Server, Full CLI & Agent Skill

> **Layer 1 Architecture SOP** for `src/server/{mcp-server,http-server}.ts`, `src/cli-commands.ts`, `src/cli.ts`, `src/index.ts`, and `skills/apigraft/SKILL.md`.

## 1. Goal

1. **Built-in MCP Server (`src/server/mcp-server.ts`):** Expose `apigraft` over `stdio` or `127.0.0.1` HTTP JSON-RPC (`apigraft mcp`) with 6 self-grading tools (`BUILTIN_MCP_TOOLS`, scoring `>= 90 / 100` on `gradeTools`): `manage_specs` (including `action: "search"` with `query`, optional `limit`, and optional `specId` backed by local deterministic BM25 `k1 = 1.5`, `b = 0.75`, strict `score > 0` floor + `emptyReason`), `call_operation`, `read_cursor_result`, `grade_mcp_target`, `compile_graft_spec` (including optional `mode: "static" | "meta"`), and `run_spec_eval`.
2. **Loopback REST + OpenAPI 3.1 Server (`src/server/http-server.ts`):** Serve `apigraft serve` strictly on `127.0.0.1` with unauthenticated `/healthz/live` and `/healthz/ready` probes and bearer-authenticated `/openapi.json`, `/specs`, `/specs/:specId`, `POST /call`, and `GET /result/:cursorId`.
3. **Full Commander CLI (`src/cli-commands.ts`, `src/cli.ts`):** Wire `ingest` (supporting `--format openapi|graphql|brief|codebase|html`), `learn`, `capture`, `call`, `result`, `heal`, `grade` (`[target] --stdio <cmd> [--stdio-arg <arg>...]`, `shell: false`), `diff`, `compile` (with `--mode <static|meta>`, default `static`, rejecting invalid modes or `--mode meta` on SDK targets with `VALIDATION_ERROR` exit code `2`), `export <specIdOrFile> [--format json|yaml] [--out <file>]`, `install` (all 8 clients: `claude-code`, `claude-desktop`, `cursor`, `vscode`, `gemini-cli`, `codex`, `windsurf`, `cline`), `eval` (including `--agent --provider-endpoint <url> --model <model> [--api-key-env <envVar>]` reading credentials strictly from `process.env`), `mock`, `serve`, `mcp`, and `vault` with deterministic exit codes (`0`, `1`, `2`, `3`, `4`) and `--json` envelopes.
4. **ESM Library & Agent Skill (`src/index.ts`, `skills/apigraft/SKILL.md`):** Export all public modules cleanly (including `compile/openapi-export.js` and `runtime/bm25.js`) and document agent-safe CLI usage.

## 2. Security & Safety Invariants

1. **CLI-Only `--allow-local`:** `allowLocal` is configurable only via CLI flags or server startup options—never exposed as an MCP tool parameter or LLM argument.
2. **Loopback & Auth Hardening:** Both `startHttpServer` and `startBuiltinMcpHttp` bind strictly to `127.0.0.1`, validate the `Host` header against `/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i` (`403`), omit permissive CORS, enforce `InboundRateLimiter` (`429`), cap request bodies at `1 MB` (`413`), and use `timingSafeEqual` for bearer token verification (`401`).
3. **Vault Secret Hygiene:** `apigraft vault set` reads secret values from `process.env[envVar]` (`--value-env`) or stdin, never prints raw secret values to stdout/stderr/logs, and stores credentials only via `SealedVault`.
4. **Write Safety:** Mutating operations require `--allow-writes` (CLI) or `allowWrites` (server startup); `call_operation` in MCP respects `allowWrites` from server options.
