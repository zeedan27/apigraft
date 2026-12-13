# SOP: Multi-Target SDK/MCP Compiler & Client Installer

> **Layer 1 Architecture SOP** for `src/compile/{sdk-ts,sdk-py,mcp-ts,mcp-py,install}.ts`.

## 1. Goal

Compile a validated `GraftSpec` v1.0.0 into standalone, zero-internal-dependency packages for:

- `sdk-ts`: ESM TypeScript client (browser/MV3-safe `globalThis.fetch` wrapper, `typeof process !== "undefined"` env guard, typed interfaces, dead-code-free Biome/strict-`tsc`-clean output, optional env-var auth, safe element-wise `compactFields` serialization, conditional HTML structured-block extractor only when `htmlSource` is used, observational CORS/`Origin`/`Referer` note in `SKILL.md` for `web-learn`/`har-capture` specs)
- `sdk-py`: Python client (`httpx` + `pydantic`, env-var auth, compact field projection, conditional stdlib HTML structured-block extractor only when `htmlSource` is used)
- `mcp-ts`: TypeScript MCP server (`@modelcontextprotocol/sdk` + `zod`, `stdio`/`http`, `Dockerfile`, `tools.json`, `/.well-known/mcp.json`, `SKILL.md`, `eval_cases.json`, conditional HTML structured-block extractor only when `htmlSource` is used)
- `mcp-py`: Python FastMCP server (`fastmcp` + `httpx` + `pydantic`, `Dockerfile`, `tools.json`, `/.well-known/mcp.json`, `SKILL.md`, `eval_cases.json`, conditional stdlib HTML structured-block extractor only when `htmlSource` is used)

And provide an idempotent MCP client config installer (`installMcpClientConfig`) for `claude-code`, `claude-desktop`, `cursor`, and `vscode`.

## 2. Safety & Security Invariants

1. **Zero Secret Leakage:** Every `compile*` entrypoint validates `GraftSpecSchema.parse(spec)` and `assertNoSecretsInSpec(spec)`. Generated `SKILL.md`, `tools.json`, `/.well-known/mcp.json`, and code must never embed raw tokens, passwords, or cookies—only environment variable names derived from `spec.auth.authRef`.
2. **Portable Path Containment:** Every emitted file path is validated via `assertSafePath(outputDir, relPath)` and written atomically using a sibling temp file + `renameSync`.
3. **CRUD Grouping & Grade Threshold:** When `spec.toolGroups` is empty and any resource has `>= 3` operations, `ensureGroupedSpec` synthesizes `manage_<resource>` (`grouped: true`) so compiled MCP servers avoid `G10` sprawl and score `>= 90` on `gradeTools`.
4. **Write-Safety Guard:** Generated MCP servers default to blocking non-`readOnly` mutations unless `APIGRAFT_ALLOW_WRITES=1` is explicitly set.
5. **Idempotent Client Config Install:** `installMcpClientConfig` validates `serverName` against `/^[a-zA-Z0-9][a-zA-Z0-9_-]{0,63}$/`, rejects malformed existing JSON with `VALIDATION_ERROR`, skips mutation if the entry already matches (`changed: false`), creates `<configPath>.bak` before modifying an existing file, and writes atomically via sibling temp file + `renameSync`.
6. **Browser / WebExtension MV3 Safety & Zero Lint Noise (`sdk-ts`):** Generated `sdk-ts` clients wrap default `fetch` via `(input, init) => globalThis.fetch(input, init)` to avoid `Illegal invocation` on `WorkerGlobalScope`, guard `process.env` reads with `typeof process !== "undefined"`, omit unused `authToken`/`cookies` scaffolding and use `const path` when no path parameters exist, serialize `compactFields` element-wise (`[${fields.map((f) => JSON.stringify(f)).join(", ")}]`) so field names containing `","` never corrupt output, format with double quotes, tabs, template literals, and dot property access so emitted output passes `biome check` and strict `tsc --noEmit --noUnusedLocals --noUnusedParameters`. For `web-learn`/`har-capture` specs, generated `SKILL.md` includes a strictly observational CORS/`Origin`/`Referer` runtime note (never generating DNR or header-spoofing bypass rules).
7. **Compile Mode Enforcement (`static | meta`):** `CompileOptions.mode` defaults to `"static"`. Non-MCP SDK targets (`sdk-ts`, `sdk-py`) reject `mode === "meta"` with `VALIDATION_ERROR` and record `mode: "static"` in `CompileManifest`. MCP targets (`mcp-ts`, `mcp-py`) support `mode: "meta"`, emitting exactly `3` graded meta-tools (`search_operations`, `inspect_operation`, `call_operation`) backed by embedded deterministic BM25 (`k1 = 1.5`, `b = 0.75`, non-negative IDF, strict `score > 0` floor + `emptyReason`), recording `mode: "meta"` and `toolCount: 3` in `CompileManifest`, and scoring `>= 95/100` (`A+`) on `G01`–`G16` regardless of spec operation count.
8. **Conditional Zero-Dead-Code HTML Extraction:** Compiled `sdk-ts`, `sdk-py`, `mcp-ts`, and `mcp-py` packages emit lightweight linear HTML structured-block extraction (`next-data`, `nuxt-data`, `json-ld`, `html-table` + RFC 6901 `rootPointer` and `accept: "text/html,application/xhtml+xml"`) **only** when `spec.operations.some((o) => Boolean(o.extraction.htmlSource))`, ensuring zero dead code on JSON-only specs.
9. **Routing-Aware `SKILL.md` & Pre-Redacted Warnings:** Generated `SKILL.md` includes an explicit `## Routing` section with `USE FOR:` and `DO NOT USE FOR:` boundaries and, when any operation defines `warnings`, a pre-redacted `## Warnings` section surfacing `OperationSpec.warnings` verbatim under the final `containsSecret(md)` check.
