# SOP: Live Eval, Closed-Loop Auto-Heal & Offline Mock Sandbox

> **Layer 1 Architecture SOP** for `src/eval/{direct,agent,index}.ts` and `src/mock/server.ts`.

## 1. Goal

1. **Direct Eval (`src/eval/direct.ts`):** Execute deterministic `EvalCase[]` assertions (`expectOk`, `expectErrorCode`, `shouldNotTrigger`, `expectJsonPaths` supporting JSON Pointer `/a/0/b`, JSONPath-lite `$.a[0].b`, and dot paths `a.0.b`) against a `ToolInvoker` or `RuntimeContext`. When `shouldNotTrigger: true`, explicitly requires `OP_NOT_FOUND` (or `expectErrorCode`) and fails if any call succeeds or returns a different code.
2. **Agent Eval (`src/eval/agent.ts`):** Evaluate opt-in natural-language tool selection via `AgentModelProvider` with strict data-only boundary framing (`<UNTRUSTED_TOOL_CATALOG>` / `<UNTRUSTED_EVAL_PROMPT>`), Zod-validated `{ toolName, args }` outputs, and two-tier `AiBudgetGuard` enforcement (`assertCanContinue` before every call, `recordStep` after every call). System prompt instructs returning `{"toolName": "__none__", "args": {}}` when no tool applies; `shouldNotTrigger: true` cases pass ONLY when the model returns `"__none__"` with zero `invoke()` calls, and fail if any real tool is selected.
3. **Closed-Loop Auto-Heal (`src/eval/index.ts`):** When `autoHeal: true` and initial eval fails with `SCHEMA_DRIFT` on a read-only operation, invoke `healOperation`, compute `SpecDiffReport` (`diffSpecs(beforeSpec, afterSpec)`), re-run eval once, and report `autoHealTriggered: true` and `postHealPassRate`.
4. **Offline Loopback Mock Server (`src/mock/server.ts`):** Serve deterministic HTTP + MCP JSON-RPC (`initialize`, `tools/list`, `tools/call`) fixtures on `127.0.0.1` derived from a `GraftSpec` or redacted `HAR 1.2` capture.

## 2. Security & Safety Invariants

1. **Prototype-Pollution Guard:** `evaluateJsonPath` rejects `__proto__`, `constructor`, and `prototype` segments and only traverses own properties (`Object.hasOwn`).
2. **Untrusted Data Framing:** `runAgentEval` never executes model-supplied shell strings, validates `toolName` against the provided catalog, and enforces `AiBudgetGuard` caps before and after each step.
3. **Loopback Hardening:** `startMockServer` binds strictly to `127.0.0.1`, validates `Host` header against `/^(?:127\.0\.0\.1|localhost|\[::1\])(?::\d+)?$/i` (`403` on mismatch), omits permissive CORS headers, enforces `InboundRateLimiter` (`429`), and caps request bodies at `1 MB` (`413`).
4. **Redacted HAR Replay:** HAR fixtures are parsed via `parseHar` so no raw secrets are ever replayed or exposed.
