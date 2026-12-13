# SOP: Contracts, Error Envelopes & Atomic Spec Store

## 1. Single Canonical Schema Artifact (`src/contracts/`)

- All domain contracts (`GraftSpec` v1.0.0, `HtmlSourceSpec`, `CallRequest`, `CallEnvelope`, `OperationSearchMatch`, `OperationSearchReport`, `GradeReport`, `EvalCase`, `EvalReport`, `SpecDiffReport`, `CompileManifest`, `VaultEnvelope`) are defined once using `zod` (`zod@4.6.7`).
- Additive Cycle 3 extensions in `src/contracts/`:
  - `graft-spec.ts`: `source.kind` adds `"html-extract"`; exports `HtmlSourceKindSchema`/`HtmlSourceKind` (`"next-data" | "nuxt-data" | "json-ld" | "html-table"`) and `HtmlSourceSpecSchema`/`HtmlSourceSpec` (optional `selectorIndex >= 0`); `OperationSpec.extraction` adds optional `htmlSource`; `OperationSpec` adds optional `warnings` (`<= 10` pre-redacted strings, `1..240` chars each).
  - `envelopes.ts`: exports `CompileModeSchema`/`CompileMode` (`"static" | "meta"`) and adds optional `mode` to `CompileManifestSchema`; adds optional `shouldNotTrigger: boolean` to `EvalCaseSchema`; exports `OperationSearchMatchSchema`/`OperationSearchMatch` (strict `score > 0`) and `OperationSearchReportSchema`/`OperationSearchReport` (optional non-empty `emptyReason`).
- TypeScript types are derived exclusively via `z.infer<typeof Schema>`.
- JSON Schemas are generated via `z.toJSONSchema(Schema)`.
- Unknown `schemaVersion` values on persisted data fail loudly with `ApigraftError("VALIDATION_ERROR")`.

## 2. Error & Exit Code Mapping (`src/contracts/envelopes.ts`)

- `ApigraftError` carries `code`, `message`, `retryable`, `nextStep`, and optional `cause`.
- `exitCodeForError(code)` deterministically maps:
  - `OK` → `0`
  - `RATE_LIMITED | UPSTREAM_TIMEOUT | SCHEMA_DRIFT | HEAL_FAILED | PLAYWRIGHT_BROWSER_MISSING | INTERNAL_ERROR` → `1`
  - `VALIDATION_ERROR | SPEC_NOT_FOUND | OP_NOT_FOUND` → `2`
  - `BREAKING_DIFF` → `3`
  - `WRITE_NOT_ALLOWED | AUTH_REQUIRED | CHALLENGE_BLOCKED | SSRF_BLOCKED | PATH_VIOLATION | BUDGET_EXCEEDED` → `4`

## 3. Portable Path Containment (`src/storage/paths.ts`)

- `assertSafePath(baseDir, untrustedRelPath)` resolves `baseDir` and rejects:
  - Empty paths, null bytes, absolute paths, Windows drive letters or NTFS Alternate Data Streams (`:`), and `..` segments.
  - Windows reserved device names (`CON`, `PRN`, `AUX`, `NUL`, `COM1`–`COM9`, `LPT1`–`LPT9`, with or without extensions) and trailing dots/spaces in any path segment.
  - Sibling-prefix escapes (verified via component-aware `path.relative(resolvedBase, candidate)`).
  - Symlinks inside `baseDir` whose `realpathSync` target escapes `realpathSync(baseDir)`.

## 4. Atomic Revisioned Persistence (`src/storage/spec-store.ts`)

- State root defaults to `~/.apigraft` or `process.env.APIGRAFT_HOME`.
- Saving a `GraftSpec` increments `revision` (or writes `revision: 1` for new specs), writes to a sibling `.tmp-<pid>-<rand>` file (`0o600` mode), and atomically renames to `specs/<specId>/spec.json` and `specs/<specId>/revisions/<rev>.json`.
- Prior revisions are immutable; `rollback(specId, targetRev)` saves a new incremented revision with the target revision's contents.
