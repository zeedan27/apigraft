# Architecture Decision Records (ADR Log)

## ADR-001: Clean-Room Canonical Operation IR (`GraftSpec`) & Project Identity

- **Date:** 2026-12-10
- **Status:** Accepted
- **Context:** Building `apigraft` requires unifying web traffic learning, browser/HAR capture, static spec/codebase ingestion, self-healing execution, multi-language SDK/MCP compilation, and deterministic quality grading into a single cohesive tool without fragmented intermediate formats.
- **Decision:**
  1. Lock the project name **`apigraft`** (verified unclaimed on npm, PyPI, and GitHub).
  2. Center the entire architecture around one Zod-validated Canonical Operation IR (**`GraftSpec` v1.0.0**) as the sole boundary between discovery/ingestion and runtime/compilation/grading/diffing.
- **Consequences:**
  - Every capability (web capture, OpenAPI/GraphQL/codebase ingest, self-healing, SDK/MCP compilation, contract diffing, and offline mocking) shares one validated contract.
  - Zero duplicate hand-written schema definitions across modules.

## ADR-002: TypeScript Core Engine (Node ≥ 22.13) with Dual TypeScript & Python Compilation

- **Date:** 2026-12-10
- **Status:** Accepted
- **Context:** `apigraft` needs fast CLI startup (`<= 500 ms` for non-browser commands), native `fetch`, first-class Playwright/CDP browser orchestration, and a native `@modelcontextprotocol/sdk` server/client, while still serving Python developers who run FastMCP and `httpx`/`pydantic` clients.
- **Decision:**
  1. Implement the core engine, CLI, runtime, grader, and MCP server in **TypeScript 5.x (ESM) on Node.js `>= 22.13.0`** with `pnpm`.
  2. Lazy-load `playwright-core` only for Tier 3 fallback and live browser capture so non-browser commands stay fast.
  3. Emit standalone compiled artifacts for both **TypeScript** (`sdk-ts`, `mcp-ts`) and **Python** (`sdk-py`, `mcp-py` via `FastMCP`).
- **Consequences:**
  - Single-language core reduces build complexity and eliminates cross-runtime IPC overhead.
  - Python ecosystem users still receive idiomatic, standalone, pip-installable SDKs and FastMCP servers.

## ADR-003: Three-Tier Execution (`HTTP → Rescan → Browser`) with Atomic Revisioned Self-Healing

- **Date:** 2026-12-10
- **Status:** Accepted
- **Context:** Learned web operations break when frontends change URLs, query parameters, or response shapes, while driving a full browser on every call is too slow and token-heavy for agents.
- **Decision:**
  1. Execute calls via **Tier 1** (plain HTTP `fetch`) first, falling back to **Tier 2** (browserless rescan) and **Tier 3** (lazy Playwright/CDP recapture) only on drift/failure.
  2. Store each `GraftSpec` revision immutably and promote healed specs atomically via temp-file + rename, enabling `diff` comparison and instant rollback.
  3. Enforce strict safety: non-`readOnly` operations never auto-retry on timeout (`unknown` outcome) and require `--allow-writes`.
- **Consequences:**
  - Sub-second plain-HTTP execution for stable reads, automatic recovery on upstream drift, and safe mutation semantics.

## ADR-004: Deterministic Security Containment & Zero Telemetry

- **Date:** 2026-12-10
- **Status:** Accepted
- **Context:** Processing untrusted websites, third-party OpenAPI specs, HAR files, and local credentials creates high risk of secret leakage, SSRF/DNS rebinding, path traversal, and runaway LLM spend.
- **Decision:**
  1. Enforce an **Ingestion Redaction Firewall** so raw credentials never enter `GraftSpec` or logs; store credentials only in an AES-256-GCM (`scrypt`, `0o600`) local vault.
  2. Validate resolved peer IPs at connection time and on every redirect hop against private/loopback/link-local/metadata ranges (`--allow-local` CLI-only).
  3. Enforce portable component-aware path containment (blocking `..`, symlink escapes, Windows reserved names, and NTFS ADS) on all generated outputs.
  4. Enforce two-tier AI spend/step caps (`$0.50`/run, `$5.00`/24h append-only ledger) and ship **zero telemetry**.
- **Consequences:**
  - Safe local-first execution against untrusted external specs and websites with predictable cost and security boundaries.

## ADR-005: Scoped `gitleaks` Allowlist for Synthetic Redaction Test Vectors

- **Date:** 2026-12-10
- **Status:** Accepted
- **Context:** `tests/security.test.ts` contains synthetic JWT/API-key test vectors to verify the Ingestion Redaction Firewall and pre-log redactor. `gitleaks detect` flagged 3 findings on those synthetic strings in commit `78b04974`.
- **Decision:** Add a narrowly scoped `.gitleaks.toml` allowlist (`paths = ['''^tests/security\.test\.ts$''']`) extending default rules (`useDefault = true`), with owner `apigraft maintainers` and revisit trigger `Cycle 2`.
- **Consequences:**
  - `gitleaks` continues scanning all production source, config, and git history with zero global exemptions while allowing synthetic redaction regression tests to remain in `tests/security.test.ts`.
