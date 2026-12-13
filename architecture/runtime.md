# Tiered Self-Healing Runtime Architecture (`src/runtime/`)

## Goal

Execute `GraftSpec` operations reliably at sub-second HTTP speeds (Tier 1), automatically recover from upstream endpoint or selector drift via Tier 2 (browserless rescan) and Tier 3 (lazy Playwright/CDP recapture), and deliver agent-ergonomic responses with strict safety and observability.

## Execution Tiers

1. **Tier 1 — Plain HTTP (`src/runtime/executor.ts`):**
   - Executes via `safeFetch` (connection-time SSRF guard, redirect hop validation, cross-origin credential stripping, `15,000 ms` default timeout, `10 MB` streaming cap).
   - Injects credentials from `SealedVault` based on `spec.auth` (`bearer`, `api-key`, `cookie-vault`, `custom-header`).
   - When `op.extraction.htmlSource` is set, sends `accept: "text/html,application/xhtml+xml"`, extracts the structured block via `extractHtmlBlockBySource` (falling through to Tier 2/3 heal or `SCHEMA_DRIFT` when missing), then applies `extractByPointer` + projection/cursoring.
   - Strips XSSI prefixes (`op.extraction.xssiPrefix` or auto-detected) and extracts via `op.extraction.rootPointer` (RFC 6901 JSON Pointer).
   - Runs `detectChallengeOrAuthWall` on upstream responses: `CHALLENGE_BLOCKED` and `AUTH_REQUIRED` halt immediately with exit code `4` (never bypassed or healed).
2. **Tier 2 — Browserless Rescan (`src/runtime/healer.ts`):**
   - Triggered only on read-only operations (`op.annotations.readOnlyHint === true`) when `maxTier >= 2` and Tier 1 encounters `404`/`410` or `SCHEMA_DRIFT`.
   - Fetches `spec.baseUrl` (or `healMeta.triggerUrlTemplate`), scans HTML/script references for candidate API paths matching `op.resource`, probes candidates via `safeFetch`, verifies 2xx JSON response, and atomically promotes a new `GraftSpec` revision via `SpecStore.save`.
   - For `op.extraction.htmlSource` operations, fetches the operation's HTML page (`accept: "text/html,application/xhtml+xml"`), checks `detectChallengeOrAuthWall`, rescans embedded structured blocks (`next-data`, `nuxt-data`, `json-ld`, `html-table`) without launching Playwright, and atomically promotes updated `extraction.htmlSource` + `rootPointer` when the block kind or `selectorIndex` shifts.
3. **Tier 3 — Lazy Browser Recapture (`src/runtime/healer.ts`):**
   - Triggered only when Tier 2 fails and `maxTier >= 3`.
   - Lazy-loads `playwright-core` via `captureBrowserTraffic`, clusters captured exchanges, promotes a new `GraftSpec` revision atomically if a matching endpoint is found, or fails loudly with `ApigraftError("HEAL_FAILED")`.

## Safety & Ergonomics

- **Three-Outcome Model (`success | failure | unknown`):**
  - Mutating operations (`readOnlyHint: false`) require `allowWrites: true` (`WRITE_NOT_ALLOWED`, exit code `4`).
  - Mutating timeouts (`UPSTREAM_TIMEOUT`) are modeled as `unknown`: `retryable: false`, zero auto-retry, zero self-heal.
- **Projection & Continuation (`src/runtime/projection.ts`):**
  - `--fields` projects top-level and dot-path fields on objects and arrays.
  - Payloads exceeding `maxBytes` (default `32,768`) are truncated and stored in `CursorStore` (`~/.apigraft/cursors/<cursorId>.json`, `30 min` TTL, max `100` entries with oldest-first eviction).
  - `--changes` diffs the current payload against `SnapshotStore` (`~/.apigraft/snapshots/<specId>.<opId>.json`) and returns `{ added, removed, modified }`.
- **Rate Limiting & Caching (`src/runtime/rate-limit.ts`):**
  - `OriginRateLimiter` enforces a per-origin token bucket (`RATE_LIMITED`, `retryable: true`).
  - `InboundRateLimiter` enforces fixed-window limits for loopback `serve`.
  - `ResponseTtlCache` caches read-only responses within `maxAgeMs`.
- **Pre-Redacted Logging:** Every call is logged to `RuntimeLogger` (`runtime.jsonl`), scrubbing all secrets before disk write.
