# SOP: Multi-Target SDK/MCP Compiler & Client Installer

> **Layer 1 Architecture SOP** for `src/compile/{sdk-ts,sdk-py,mcp-ts,mcp-py,install}.ts`.

## 1. Goal

Compile a validated `GraftSpec` v1.0.0 into standalone, zero-internal-dependency packages for:

- `sdk-ts`: ESM TypeScript client (`fetch`, typed interfaces, env-var auth, compact field projection)
- `sdk-py`: Python client (`httpx` + `pydantic`, env-var auth, compact field projection)
- `mcp-ts`: TypeScript MCP server (`@modelcontextprotocol/sdk` + `zod`, `stdio`/`http`, `Dockerfile`, `tools.json`, `/.well-known/mcp.json`, `SKILL.md`, `eval_cases.json`)
- `mcp-py`: Python FastMCP server (`fastmcp` + `httpx` + `pydantic`, `Dockerfile`, `tools.json`, `/.well-known/mcp.json`, `SKILL.md`, `eval_cases.json`)

And provide an idempotent MCP client config installer (`installMcpClientConfig`) for `claude-code`, `claude-desktop`, `cursor`, and `vscode`.

## 2. Safety & Security Invariants

1. **Zero Secret Leakage:** Every `compile*` entrypoint validates `GraftSpecSchema.parse(spec)` and `assertNoSecretsInSpec(spec)`. Generated `SKILL.md`, `tools.json`, `/.well-known/mcp.json`, and code must never embed raw tokens, passwords, or cookies—only environment variable names derived from `spec.auth.authRef`.
2. **Portable Path Containment:** Every emitted file path is validated via `assertSafePath(outputDir, relPath)` and written atomically using a sibling temp file + `renameSync`.
3. **CRUD Grouping & Grade Threshold:** When `spec.toolGroups` is empty and any resource has `>= 3` operations, `ensureGroupedSpec` synthesizes `manage_<resource>` (`grouped: true`) so compiled MCP servers avoid `G10` sprawl and score `>= 90` on `gradeTools`.
4. **Write-Safety Guard:** Generated MCP servers default to blocking non-`readOnly` mutations unless `APIGRAFT_ALLOW_WRITES=1` is explicitly set.
5. **Idempotent Client Config Install:** `installMcpClientConfig` validates `serverName` against `/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/`, rejects malformed existing JSON with `VALIDATION_ERROR`, skips mutation if the entry already matches (`changed: false`), creates `<configPath>.bak` before modifying an existing file, and writes atomically via sibling temp file + `renameSync`.
