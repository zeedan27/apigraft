# SOP: Security Containment (Redaction, Vault, SSRF, Logger & AI Budget)

## 1. Ingestion Redaction Firewall (`src/security/redaction.ts`)

- Scrubs sensitive headers (`authorization`, `cookie`, `set-cookie`, `x-api-key`, `proxy-authorization`, `x-auth-token`) and token patterns (`Bearer ...`, JWTs, `sk-...`, `ghp_...`, `gho_...`, high-entropy tokens) in strings and nested objects/arrays.
- `assertNoSecretsInSpec(spec)` inspects `GraftSpec` (`source.locator`, `auth`, `operations[].examples`, `operations[].params`, `operations[].healMeta`) and throws `ApigraftError("VALIDATION_ERROR")` if any raw credential pattern is detected.

## 2. Sealed Local Vault (`src/security/vault.ts`)

- Stores credentials under `<stateRoot>/vault/<authRef>.enc.json` (`0o600` atomic write) using `VaultEnvelope` (`scrypt` KDF + `aes-256-gcm`).
- `authRef` is strictly validated (`^[a-zA-Z0-9][a-zA-Z0-9._-]{0,63}$`) and resolved through `assertSafePath`.
- Tampered `ciphertext`/`authTag` or wrong passphrase fails loudly with `ApigraftError("AUTH_REQUIRED")`.

## 3. Connection-Time SSRF & Redirect Guard (`src/security/ssrf.ts`)

- `isBlockedIp(ip)` blocks IPv4 loopback (`127.0.0.0/8`), private (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), link-local/cloud-metadata (`169.254.0.0/16`), CGNAT (`100.64.0.0/10`), `0.0.0.0/8`, IPv6 loopback (`::1`), unspecified (`::`), ULA (`fc00::/7`), link-local (`fe80::/10`), and IPv4-mapped IPv6 (`::ffff:...`) addresses.
- `safeFetch(url, options)` allowlists `http:`/`https:`, rejects embedded URL credentials (`user:pass@host`), resolves DNS and checks `isBlockedIp` before connecting **and on every redirect hop** (max 5 redirects), strips `Authorization` and `Cookie` headers on cross-origin redirects, and enforces `maxBytes` streaming body cap (`10 MB` default).
- `allowLocal` is a CLI-operator-only option (`false` by default) and is never exposed to MCP/LLM tool arguments.

## 4. Pre-Redacted JSONL Logger & Two-Tier AI Spend Guard (`src/security/logger.ts`)

- `RuntimeLogger` redacts every log entry before appending to `<stateRoot>/logs/runtime.jsonl`, recording bounded-cardinality latency stats (`p50`/`p99`) without raw URLs or secrets.
- `AiBudgetGuard` enforces per-run limits (`maxSteps = 8`, `maxDurationMs = 60_000`, `maxCostUsd = 0.50` evaluated at `85%` ceiling before dispatching a step) and a global rolling 24h append-only ledger (`<stateRoot>/ledger/ai-spend.jsonl`, default `$5.00`), throwing `ApigraftError("BUDGET_EXCEEDED")` when exceeded.
