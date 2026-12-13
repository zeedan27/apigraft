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
   - `isIdLikeSegment` deterministically identifies dynamic path segments: pure integers, UUIDs, `>= 8`-char hex tokens containing digits or `>= 16` hex chars, and `>= 16`-char mixed-case/digit base64url/alphanumeric tokens (never lowercase kebab-case or digit-bearing lowercase `snake_case` route slugs such as `generate-email`, `message-list`, or `export_v2_report`).
   - For `< 3`-example synthesis, `clusterExchangesToOperations` uses `parameterizeSinglePath` to replace ID-like segments with `{id}`/`{id2}` (`location: "path"`, `required: true`) and records captured path args in `examples[0].args`.
   - Both `learnOperationFromExamples` and `clusterExchangesToOperations` enforce a path/query parameter name collision guard: query parameter names matching any path parameter name are excluded from duplicate query `ParamSpec` entries and never overwrite path values in `examples[0].args`.
   - Both learning paths call `detectOperationWarnings` across candidate exchanges to detect known signing/nonce/CSRF headers (`x-signature`, `x-hmac-*`, `x-hub-signature*`, `x-nonce`, `x-timestamp`, `x-amz-signature`, `x-csrf-token`), GraphQL `extensions.persistedQuery.sha256Hash` (in `requestBody` or `queryParams.extensions`), and rotating per-request high-entropy non-standard headers across `>= 2` exchanges. Raw secret/token values are never interpolated or baked as static defaults; `<= 10` pre-redacted observational strings (`<= 240` chars each) are emitted on `OperationSpec.warnings`.
   - Both multi-example (`learnOperationFromExamples` when no `opIdOverride` is supplied) and `< 3`-example synthesis call `deriveResourceAndOpId`, stripping leading generic namespace prefixes (`api`, `rest`, `graphql`, `v\d+`) and deriving semantic `resource` nouns and `opId`s from the full normalized static path segments (including verb-prefixed slugs like `generate-email` → `generate_email` and trailing `-list`/`-search` slugs like `message-list` → `list_messages`).

3. **Lazy Browser Capture (`src/learn/browser-capture.ts`):**
   - Validates non-empty `options.channel` (throwing `VALIDATION_ERROR`, exit code `2`) **before** DNS/SSRF/loader/`cdpUrl` branches.
   - Validates target URL protocol and SSRF policy (blocking loopback/private/link-local/metadata IPs unless `allowLocal: true` is explicitly passed) **before** launching a browser.
   - Lazy-loads `playwright-core` via dynamic `import("playwright-core")` (or an injected loader for deterministic testing) and supports headless launch, optional `channel?: string` (CLI `--channel <channel>` on `capture` and `heal`), and `cdpUrl` (`connectOverCDP`).
   - Captures redacted `navRes` page metadata (`pageBody` capped at `10 MB`, `pageStatus`, `pageHeaders`, `pageUrl`) and passively observes W3C `document.modelContext` / `navigator.modelContext` tool descriptors (`modelContextTools`, sanitized via `redactString`, never invoked) on `BrowserCaptureResult` for downstream zero-XHR HTML extraction fallback.
   - When neither `cdpUrl` nor an explicit `channel` is provided and Playwright's bundled Chromium binary is missing, automatically attempts headless system browser fallback in order: `msedge` → `chrome`. Explicit `channel` values never fall back to a different channel.
   - Fails loudly with `ApigraftError("PLAYWRIGHT_BROWSER_MISSING")` (`retryable: false`, CLI exit code `1`) when `playwright-core` is missing, when an explicit `channel` binary is unavailable, or when default Chromium and fallback channels are all unavailable—always preserving `cause` and providing actionable `npx playwright install chromium`, `--channel`, and `--cdp` next steps. Non-missing-browser launch errors and `connectOverCDP` errors propagate unchanged. Tier 3 `healOperation` forwards `browserChannel` and propagates `PLAYWRIGHT_BROWSER_MISSING` cleanly without masking it as `HEAL_FAILED` or `INTERNAL_ERROR`.
   - Runs `detectChallengeOrAuthWall` on navigations and responses:
     - Halts immediately with `ApigraftError("CHALLENGE_BLOCKED")` (CLI exit code `4`) on Cloudflare Turnstile, reCAPTCHA, `cf-mitigated`, or `"Just a moment..."` challenge pages.
     - Halts immediately with `ApigraftError("AUTH_REQUIRED")` (CLI exit code `4`) on HTTP `401`, `www-authenticate`, or `/login` redirect walls.
   - Always closes page, context, and browser in `finally` blocks.

4. **Orchestrator (`src/learn/index.ts`):**
   - `learnFromHar` and `captureAndLearn` run `assertNoSecretsInSpec` and `GraftSpecSchema.safeParse`, optionally saving atomically to `SpecStore`.
