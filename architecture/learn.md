# Web Traffic Learning & Capture Architecture (`src/learn/`)

## Goal

Convert HTTP Archive (HAR 1.2) captures and guided Playwright / Chrome CDP browser traffic into validated, secret-free `GraftSpec` operations using deterministic multi-example diff learning.

## Pipeline

1. **HAR 1.2 Parser (`src/learn/har.ts`):**
   - Validates HAR 1.2 JSON via `HarLogSchema` (Zod).
   - Filters out static assets (`.js`, `.css`, `.png`, `.jpg`, `.svg`, `.woff2`, `.ico`, etc.) and non-HTTP(S) schemes.
   - Detects and strips XSSI prefixes (`)]}',\n`, `while(1);`, `for(;;);`) before JSON parsing.
   - Applies the **Redaction Firewall** (`redactValue`, `redactString`) at the ingestion boundary: strips `Authorization`, `Cookie`, `Set-Cookie`, `X-API-Key`, and high-entropy token patterns from headers, query parameters, and bodies while inferring `AuthPolicy` (`bearer`, `cookie-vault`, `api-key`, `none`) without storing raw secrets.
   - Computes deterministic `expectedShapeHash` (`sha256:<hex>`) from normalized JSON key/type structure.

2. **Multi-Example Diff Learner (`src/learn/diff-learner.ts`):**
   - `learnOperationFromExamples` requires `>= 3` examples (`>= 2` learning examples + `1` held-out verification example), failing loudly with `ApigraftError("VALIDATION_ERROR")` otherwise.
   - Diffs URL path segments across learning examples to parameterize varying segments into `{param}` path templates, and diffs query/body inputs to infer typed `ParamSpec` / `requestBodySchema`.
   - Infers `extraction.rootPointer` (e.g., `/data/items`) and `compactFields` from response JSON payloads.
   - Validates the held-out verification example against the inferred `pathTemplate` and `expectedShapeHash`, rejecting mismatched shapes or paths with `ApigraftError("VALIDATION_ERROR")`.
   - `clusterExchangesToOperations` groups HAR exchanges by `(method, structuralPathKey)` and synthesizes `OperationSpec[]` + `ToolGroupSpec[]`.
   - `isIdLikeSegment` deterministically identifies dynamic path segments: pure integers, UUIDs, `>= 8`-char hex tokens containing digits or `>= 16` hex chars, and `>= 16`-char mixed-case/digit base64url/alphanumeric tokens (never lowercase kebab-case route slugs such as `generate-email` or `message-list`).
   - For `< 3`-example synthesis, `clusterExchangesToOperations` uses `parameterizeSinglePath` to replace ID-like segments with `{id}`/`{id2}` (`location: "path"`, `required: true`) and records captured path args in `examples[0].args`.
   - Both multi-example (`learnOperationFromExamples` when no `opIdOverride` is supplied) and `< 3`-example synthesis call `deriveResourceAndOpId`, stripping leading generic namespace prefixes (`api`, `rest`, `graphql`, `v\d+`) and deriving semantic `resource` nouns and `opId`s from the full normalized static path segments (including verb-prefixed slugs like `generate-email` → `generate_email` and trailing `-list`/`-search` slugs like `message-list` → `list_messages`).

3. **Lazy Browser Capture (`src/learn/browser-capture.ts`):**
   - Validates target URL protocol and SSRF policy (blocking loopback/private/link-local/metadata IPs unless `allowLocal: true` is explicitly passed) **before** launching a browser.
   - Lazy-loads `playwright-core` via dynamic `import("playwright-core")` (or an injected loader for deterministic testing) and supports both headless launch and `cdpUrl` (`connectOverCDP`).
   - Runs `detectChallengeOrAuthWall` on navigations and responses:
     - Halts immediately with `ApigraftError("CHALLENGE_BLOCKED")` (CLI exit code `4`) on Cloudflare Turnstile, reCAPTCHA, `cf-mitigated`, or `"Just a moment..."` challenge pages.
     - Halts immediately with `ApigraftError("AUTH_REQUIRED")` (CLI exit code `4`) on HTTP `401`, `www-authenticate`, or `/login` redirect walls.
   - Always closes page, context, and browser in `finally` blocks.

4. **Orchestrator (`src/learn/index.ts`):**
   - `learnFromHar` and `captureAndLearn` run `assertNoSecretsInSpec` and `GraftSpecSchema.safeParse`, optionally saving atomically to `SpecStore`.
