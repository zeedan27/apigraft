# apigraft — Schemas & Observable Contracts

> **Data-First Rule:** `zod` schemas in `src/contracts/` are the single canonical artifact. All TypeScript types (`z.infer`) and JSON Schemas (`zod-to-json-schema` / `z.toJSONSchema`) derive directly from these definitions. Hand-written duplicate contract types and `as unknown as` type assertions across module boundaries are prohibited.

---

## 1. Canonical Operation IR (`GraftSpec` v1.0.0)

```ts
// Conceptual contract shape (implemented via Zod in src/contracts/graft-spec.ts)
export interface GraftSpec {
	schemaVersion: "1.0.0";
	specId: string; // slug: ^[a-z0-9][a-z0-9-]{1,62}[a-z0-9]$
	name: string;
	title: string;
	description: string;
	version: string; // semver or upstream API version
	revision: number; // positive integer >= 1, incremented on atomic heal/update
	createdAt: string; // ISO-8601 UTC
	updatedAt: string; // ISO-8601 UTC
	source: {
		kind:
			| "web-learn"
			| "har-capture"
			| "html-extract"
			| "openapi"
			| "graphql"
			| "codebase"
			| "brief";
		locator: string; // sanitized URL template or relative path (never raw secrets)
		contentHash: string; // sha256:<hex>
	};
	baseUrl: string; // https://... (http:// only when --allow-local or localhost mock)
	auth: AuthPolicy;
	operations: OperationSpec[];
	toolGroups: ToolGroupSpec[];
}

export interface AuthPolicy {
	kind: "none" | "bearer" | "api-key" | "cookie-vault" | "custom-header";
	authRef: string | null; // opaque reference key into encrypted vault or env var name
	headerName?: string; // e.g. "Authorization", "X-API-Key"
	cookieDomain?: string; // e.g. "example.com"
	// INVARIANT: Raw secret values, cookie values, and tokens are NEVER stored in GraftSpec.
}

export interface OperationSpec {
	opId: string; // unique camelCase or snake_case identifier
	resource: string; // normalized noun for CRUD grouping (e.g. "pet", "issue")
	action: string; // e.g. "list", "get", "create", "update", "delete", "search"
	summary: string; // <= 80 chars
	description: string; // 15..300 chars
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	pathTemplate: string; // e.g. "/v1/items/{id}"
	params: ParamSpec[];
	requestBodySchema?: JsonSchemaObject;
	responseSchema?: JsonSchemaObject;
	extraction: {
		rootPointer: string; // JSON Pointer (e.g. "/data/items" or "")
		compactFields: string[];
		xssiPrefix?: string; // e.g. ")]}',\n"
		htmlSource?: HtmlSourceSpec; // present when reading SSR/embedded HTML blocks
	};
	annotations: {
		readOnlyHint: boolean;
		destructiveHint: boolean;
		idempotentHint: boolean;
		openWorldHint: boolean;
	};
	warnings?: string[]; // optional <= 10 pre-redacted observational strings (1..240 chars)
	examples: OperationExample[];
	healMeta?: {
		triggerUrlTemplate: string;
		lastVerifiedAt: string;
		lastHealAt?: string;
		consecutiveFailures: number;
	};
}

export interface HtmlSourceSpec {
	kind: "next-data" | "nuxt-data" | "json-ld" | "html-table";
	selectorIndex?: number; // 0-based deterministic block index (default: 0)
}

export interface ParamSpec {
	name: string;
	location: "path" | "query" | "header" | "cookie";
	required: boolean;
	description: string;
	schema: JsonSchemaObject; // must specify "type" and optional "enum"
}

export interface OperationExample {
	args: Record<string, string | number | boolean>; // redacted inputs only
	expectedStatus: number;
	expectedShapeHash: string; // sha256 of normalized response key structure
}

export interface ToolGroupSpec {
	toolName: string; // e.g. "manage_pet" or "search_hn"
	resource: string;
	grouped: boolean; // true when >= 3 operations share resource
	operationIds: string[];
}
```

---

## 2. Runtime Execution, Continuation & Self-Heal Contracts

### Call Request & Response Envelope

```ts
export interface CallRequest {
	specId: string;
	opId: string;
	args: Record<string, unknown>;
	fields?: string[]; // field projection allowlist
	maxTier?: 1 | 2 | 3; // default: 3
	allowWrites?: boolean; // default: false (non-readOnly requires true)
	maxAgeMs?: number; // local TTL cache reuse window
	changes?: boolean; // compute diff against previous snapshot
	maxBytes?: number; // default: 32768 (32 KB)
}

export interface CallEnvelope<T = unknown> {
	schemaVersion: 1;
	ok: boolean;
	status: "ok" | "error";
	code: ApigraftErrorCode;
	tier: 1 | 2 | 3 | null;
	opId: string;
	specRevision: number;
	latencyMs: number;
	truncated: boolean;
	cursorId: string | null; // present when truncated=true; fetch via `result <cursorId>`
	changes: {
		added: unknown[];
		removed: unknown[];
		modified: Array<{ key: string; before: unknown; after: unknown }>;
	} | null;
	heal: {
		attempted: boolean;
		succeeded: boolean;
		previousRevision: number;
		newRevision: number;
		strategy: "tier2-rescan" | "tier3-browser" | null;
	} | null;
	data: T | null;
	error: {
		code: ApigraftErrorCode;
		message: string;
		retryable: boolean;
		nextStep: string;
	} | null;
}
```

### Local BM25 Operation Search Contracts

```ts
export interface OperationSearchMatch {
	specId: string;
	opId: string;
	resource: string;
	action: string;
	method: "GET" | "POST" | "PUT" | "PATCH" | "DELETE";
	pathTemplate: string;
	summary: string;
	readOnlyHint: boolean;
	score: number; // strictly > 0
}

export interface OperationSearchReport {
	query: string;
	totalIndexedOperations: number;
	matches: OperationSearchMatch[];
	emptyReason?: string; // non-empty when matches.length === 0
}
```

### Standardized Error Codes & CLI Exit Codes

| Error Code                   | Meaning                                                                                   | Retryable                         | CLI Exit Code |
| ---------------------------- | ----------------------------------------------------------------------------------------- | --------------------------------- | ------------- |
| `OK`                         | Execution succeeded                                                                       | `false`                           | `0`           |
| `VALIDATION_ERROR`           | Invalid arguments, brief, or spec input                                                   | `false`                           | `2`           |
| `SPEC_NOT_FOUND`             | Unknown `specId`                                                                          | `false`                           | `2`           |
| `OP_NOT_FOUND`               | Unknown `opId`                                                                            | `false`                           | `2`           |
| `WRITE_NOT_ALLOWED`          | Mutating op called without `--allow-writes`                                               | `false`                           | `4`           |
| `AUTH_REQUIRED`              | Missing/expired session or vault credentials                                              | `false`                           | `4`           |
| `CHALLENGE_BLOCKED`          | Anti-bot, CAPTCHA, or login wall encountered (hard stop)                                  | `false`                           | `4`           |
| `SSRF_BLOCKED`               | Target IP resolves to blocked private/loopback/metadata range                             | `false`                           | `4`           |
| `PATH_VIOLATION`             | Unsafe path traversal, symlink escape, or reserved filename                               | `false`                           | `4`           |
| `RATE_LIMITED`               | Upstream HTTP 429 or local outbound/inbound limiter                                       | `true`                            | `1`           |
| `UPSTREAM_TIMEOUT`           | Remote call timed out (`unknown` outcome; never auto-retried for writes)                  | `false` (writes) / `true` (reads) | `1`           |
| `SCHEMA_DRIFT`               | Upstream response shape diverged from `GraftSpec`                                         | `true`                            | `1`           |
| `HEAL_FAILED`                | Tier 2 & Tier 3 self-healing could not restore valid operation                            | `false`                           | `1`           |
| `BUDGET_EXCEEDED`            | Per-run or 24h rolling AI spend/step cap reached                                          | `false`                           | `4`           |
| `BREAKING_DIFF`              | `diff --fail-on-breaking` detected breaking contract changes                              | `false`                           | `3`           |
| `PLAYWRIGHT_BROWSER_MISSING` | `playwright-core` or local Chromium/Chrome/Edge executable unavailable for browser launch | `false`                           | `1`           |
| `INTERNAL_ERROR`             | Unexpected local runtime failure                                                          | `false`                           | `1`           |

---

## 3. Compiler, Grader (`G01`–`G16`), Eval & Diff Schemas

### Compile Manifest

```ts
export interface CompileManifest {
	schemaVersion: 1;
	specId: string;
	specRevision: number;
	target: "sdk-ts" | "sdk-py" | "mcp-ts" | "mcp-py";
	mode?: "static" | "meta"; // default: "static"; "meta" valid only for mcp-ts / mcp-py
	transport?: "stdio" | "http";
	outputDir: string;
	generatedFiles: string[]; // relative paths only
	toolCount: number;
	gradeScore: number | null;
}
```

### Client Installer & OpenAPI Export Contracts

```ts
export type SupportedClient =
	| "claude-code" // ~/.claude.json (JSON, root key "mcpServers")
	| "claude-desktop" // OS app-support claude_desktop_config.json (JSON, "mcpServers")
	| "cursor" // ~/.cursor/mcp.json (JSON, "mcpServers")
	| "vscode" // ~/.vscode/mcp.json (JSON, root key "servers")
	| "gemini-cli" // ~/.gemini/settings.json (JSON, "mcpServers")
	| "codex" // ~/.codex/config.toml (TOML, table [mcp_servers.<serverName>])
	| "windsurf" // ~/.codeium/windsurf/mcp_config.json (JSON, "mcpServers")
	| "cline"; // cline_mcp_settings.json (JSON, "mcpServers")

export interface ExportOpenApiOptions {
	format: "json" | "yaml";
	outPath?: string; // when omitted, prints OpenAPI 3.1.0 document to stdout
}
```

### Deterministic 16-Rule MCP Grader (`G01`–`G16`)

Base score starts at `100` and clamps to `[0, 100]`. Letter grades: `A+` (`>=95`), `A` (`90–94`), `B` (`80–89`), `C` (`70–79`), `D` (`60–69`), `F` (`<60`).

| Rule ID | Check                                                                                            | Deduction                      |
| ------- | ------------------------------------------------------------------------------------------------ | ------------------------------ |
| `G01`   | Tool count bloat (`> 20` tools: `-5`; `> 40` tools: `-12`)                                       | `-5` / `-12`                   |
| `G02`   | Tool list token budget (`> 4,000` est. tokens: `-5`; `> 8,000`: `-12`)                           | `-5` / `-12`                   |
| `G03`   | Missing tool description                                                                         | `-8` per tool (cap `-24`)      |
| `G04`   | Vague or too-short description (`< 15` chars or generic placeholder)                             | `-3` per tool (cap `-15`)      |
| `G05`   | Overlong description (`> 400` chars)                                                             | `-2` per tool (cap `-10`)      |
| `G06`   | Parameter missing `description`                                                                  | `-2` per param (cap `-16`)     |
| `G07`   | Parameter missing explicit JSON Schema `type`                                                    | `-4` per param (cap `-16`)     |
| `G08`   | Opaque `object` parameter without `properties`                                                   | `-3` per param (cap `-12`)     |
| `G09`   | Invalid or inconsistent tool naming (not `^[a-z][a-z0-9_]{1,63}$` or mixed conventions)          | `-4` per violation (cap `-12`) |
| `G10`   | Un-grouped CRUD sprawl (`>= 3` separate tools acting on same resource)                           | `-5` per resource (cap `-15`)  |
| `G11`   | Destructive tool (`delete`/`remove`/`drop`/`destroy`) missing `destructiveHint: true`            | `-4` per tool (cap `-12`)      |
| `G12`   | Read-only tool (`get`/`list`/`search`/`fetch`/`read`) missing `readOnlyHint: true`               | `-3` per tool (cap `-12`)      |
| `G13`   | Near-duplicate tools (high name/schema overlap `>= 0.85` Jaccard)                                | `-4` per pair (cap `-12`)      |
| `G14`   | Allowed values listed in prose (`"one of ..."`, `"e.g. a                                         | b                              | c"`) instead of schema `enum` | `-2` per param (cap `-10`) |
| `G15`   | Missing or invalid JSON Schema `inputSchema` (`type !== "object"`)                               | `-10` per tool (cap `-30`)     |
| `G16`   | Secret/credential leakage or unsafe raw URL/header exposure in tool schema defaults/descriptions | `-15` per finding (cap `-30`)  |

```ts
export interface GradeReport {
	schemaVersion: 1;
	target: string;
	score: number;
	letterGrade: "A+" | "A" | "B" | "C" | "D" | "F";
	toolCount: number;
	estimatedTokens: number;
	passedMinScore: boolean;
	findings: Array<{
		ruleId: `G${string}`;
		severity: "critical" | "warning" | "info";
		deduction: number;
		toolName?: string;
		message: string;
		remediation: string;
	}>;
}
```

### Eval & Contract Drift Diff Reports

```ts
export interface EvalCase {
	id: string;
	toolName: string; // "__none__" when shouldNotTrigger is true
	args: Record<string, unknown>;
	expectOk: boolean;
	expectJsonPaths?: string[];
	expectErrorCode?: string;
	naturalLanguagePrompt?: string; // used by `eval --agent`
	shouldNotTrigger?: boolean; // negative routing assertion
}

export interface EvalReport {
	schemaVersion: 1;
	mode: "direct" | "agent";
	total: number;
	passed: number;
	passRate: number;
	autoHealTriggered: boolean;
	postHealPassRate: number | null;
	results: Array<{
		caseId: string;
		passed: boolean;
		latencyMs: number;
		error?: string;
	}>;
}

export interface SpecDiffReport {
	schemaVersion: 1;
	fromRevision: number;
	toRevision: number;
	breaking: Array<{ opId: string; change: string; detail: string }>;
	nonBreaking: Array<{ opId: string; change: string; detail: string }>;
	unchangedCount: number;
}
```

---

## 4. Local Filesystem Layout & Vault Envelope

- **State Root:** `~/.apigraft/` (overridable via `APIGRAFT_HOME`)
  - `specs/<specId>/spec.json` — current active `GraftSpec`
  - `specs/<specId>/revisions/<rev>.json` — immutable revision history for `diff` & rollback
  - `vault/<authRef>.enc.json` — sealed credentials (`0o600` file permissions)
  - `cursors/<cursorId>.json` — continuation cache entries (`30 min` TTL, max `100` files)
  - `snapshots/<specId>.<opId>.json` — last response snapshot for `--changes`
  - `logs/runtime.jsonl` — pre-redacted structured logs
  - `ledger/ai-spend.jsonl` — append-only LLM spend ledger (`ts`, `runId`, `provider`, `model`, `costUsd`, `steps`)

```ts
export interface VaultEnvelope {
	schemaVersion: 1;
	kdf: "scrypt";
	cipher: "aes-256-gcm";
	salt: string; // base64
	iv: string; // base64
	authTag: string; // base64
	ciphertext: string; // base64
}
```

---

## 5. Observable Contract Semantics (T1+ Boundaries)

1. **Authoritative Owners & Consumers:**
   - `src/contracts/` owns all Zod schemas; `runtime`, `ingest`, `compile`, `grade`, `eval`, `diff`, and `mock` consume `z.infer` types from `src/contracts/`.
   - Compiled artifacts (`sdk-ts`, `sdk-py`, `mcp-ts`, `mcp-py`) consume `GraftSpec` at compile time and produce standalone runtime packages with zero dependency on `apigraft`'s internal source.
2. **Three-Outcome Remote Call Model (`success | failure | unknown`):**
   - `UPSTREAM_TIMEOUT` or mid-stream disconnect is modeled as **`unknown`**, never guaranteed failure.
   - Read-only operations (`readOnlyHint: true`) may escalate Tier 1 → Tier 2 → Tier 3 or retry bounded transient `429`/`503` responses with exponential backoff.
   - Mutating operations (`readOnlyHint: false`) **never** auto-retry on `unknown` outcomes and require explicit `--allow-writes`.
3. **Atomic Persistence & Revision Rollback:**
   - Every `GraftSpec` save, self-heal promotion, or client config install writes to a sibling temp file (`0o600` for sensitive files) and atomically renames (`fs.rename`). Any failure leaves the prior revision untouched.
4. **Compatibility & Untrusted Stored Data:**
   - Persisted `spec.json`, `vault`, `eval_cases.json`, and `ledger/*.jsonl` are parsed through strict Zod schemas on read as untrusted input. Unknown future `schemaVersion` values fail loudly with `VALIDATION_ERROR`.
5. **Triggered Requirements (`WHEN → THEN`) & Invariants:**
   - `WHEN` an upstream site returns an anti-bot challenge or login wall during `learn`, `capture`, `call`, or `heal` `→ THEN` halt immediately with `CHALLENGE_BLOCKED` or `AUTH_REQUIRED` (exit code `4`) without attempting circumvention.
   - `WHEN` a remote fetch or redirect resolves to loopback/private/link-local/metadata IP without CLI `--allow-local` `→ THEN` abort before socket data transfer with `SSRF_BLOCKED` and strip `Authorization` on any cross-origin redirect.
   - `WHEN` `eval --auto-heal` fails on a web-derived spec due to `SCHEMA_DRIFT` `→ THEN` invoke `heal`, generate a `SpecDiffReport`, and re-run `eval` once, reporting both pre-heal and post-heal pass rates.
   - `WHEN` `capture` or Tier 3 `heal` launches a local browser without `--cdp` and Playwright's bundled Chromium binary (plus headless system `msedge`/`chrome` fallback when no explicit `--channel` was specified) is unavailable `→ THEN` fail loudly with `PLAYWRIGHT_BROWSER_MISSING` (exit code `1`) and actionable `npx playwright install chromium`, `--channel`, or `--cdp` instructions.
   - `WHEN` `ingest` reads an `.html`/`.htm` file or `text/html` URL, or `capture` sees zero XHR/fetch JSON exchanges on a `200 OK` non-challenge page `→ THEN` run deterministic HTML structured extraction (`next-data`, `nuxt-data`, `json-ld`, `html-table`), halt with `CHALLENGE_BLOCKED` / `AUTH_REQUIRED` on challenge/login walls, and fail loudly with `VALIDATION_ERROR` (exit code `2`) if zero structured blocks exist.
   - `WHEN` `manage_specs(action="search")` or compiled `--mode meta` `search_operations` finds zero indexed operations clearing `bm25Score > 0` `→ THEN` return `matches: []` with a non-empty `emptyReason` explaining no operation matched the query.
   - `WHEN` `compile --mode meta` is invoked with a non-MCP target (`sdk-ts` or `sdk-py`) `→ THEN` fail loudly with `VALIDATION_ERROR` (exit code `2`).
   - `WHEN` an `EvalCase` sets `shouldNotTrigger: true` (`toolName: "__none__"`, `expectOk: false`, `expectErrorCode: "OP_NOT_FOUND"`) `→ THEN` `direct` mode expects `OP_NOT_FOUND` and `agent` mode passes only when the model outputs `toolName === "__none__"` with zero upstream invocation.
   - `WHEN` `learn` or `capture` detects rotating high-entropy headers or known signing/nonce/persisted-query fields (`x-signature`, `x-hmac-*`, `x-hub-signature*`, `x-nonce`, `x-timestamp`, `x-amz-signature`, `x-csrf-token`, GraphQL `extensions.persistedQuery.sha256Hash`) `→ THEN` omit static default baking and record pre-redacted observational messages in `OperationSpec.warnings` without attempting bundle deobfuscation or signing bypass.
   - **Invariant 1:** Zero raw secrets, cookies, or API keys ever appear in `GraftSpec`, `GradeReport`, `CompileManifest`, `SKILL.md`, or `runtime.jsonl`.
   - **Invariant 2:** Every compiled file path resolves strictly within the validated `outputDir` after symlink resolution and Windows reserved-name checks.
