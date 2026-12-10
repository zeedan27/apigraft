# Ingestion Architecture (`src/ingest/`)

## Goal

Deterministically convert static API specifications, declarative briefs, and backend source codebases into a validated Canonical Operation IR (`GraftSpec` v1.0.0) without any LLM calls.

## Supported Sources

1. **OpenAPI 3.0 / 3.1 & Swagger 2.0 (`src/ingest/openapi.ts`):**
   - Parses JSON or YAML documents via `yaml`.
   - Resolves local `#/...` JSON Pointer `$ref` references with cycle detection.
   - Extracts `baseUrl`, `AuthPolicy` (bearer, api-key, cookie-vault, custom-header, or none — never raw secrets), operations (`GET | POST | PUT | PATCH | DELETE`), path/query/header/cookie parameters (excluding sensitive auth headers `authorization`, `cookie`, `proxy-authorization`), `requestBodySchema`, `responseSchema`, `extraction.compactFields`, safety `annotations`, and CRUD `toolGroups`.
2. **GraphQL SDL (`src/ingest/graphql.ts`):**
   - Parses `.graphql` / `.gql` SDL via `graphql` (`parse`, `Kind`).
   - Collects `EnumTypeDefinition`, `InputObjectTypeDefinition`, `ObjectTypeDefinition`, `Query`, and `Mutation` (including `ObjectTypeExtension`).
   - Maps each field to a `POST` operation targeting `endpointPath` (default `/graphql`) with `extraction.rootPointer = "/data/<field>"`, typed argument `params` + `requestBodySchema`, and `readOnlyHint`/`destructiveHint` annotations.
3. **Declarative Brief (`src/ingest/brief.ts`):**
   - Validates `brief.yaml` / `brief.json` via `BriefSpecSchema` (Zod), failing loudly with `ApigraftError("VALIDATION_ERROR")` on malformed input.
   - Normalizes operations, parameters, and `toolGroups` into `GraftSpec` v1.0.0.
4. **Static Codebase Route Scanner (`src/ingest/codebase.ts`):**
   - Walks a local directory deterministically (skipping `node_modules`, `.git`, `dist`, `__pycache__`, `.venv`, `.tmp`) with `--include`/`--exclude` glob scoping.
   - Extracts routes from Express/Fastify/Hono (`app.get(...)`, `router.post(...)`), Next.js App Router (`app/**/route.{ts,js,mts,mjs}`), FastAPI (`@router.get(...)`, `@app.delete(...)`), and Flask (`@app.route(..., methods=[...])`).
   - Normalizes `:id`, `<type:id>`, `[id]`, and `[...slug]` path parameters into `{id}` / `{slug}` with required `ParamSpec` entries.

## Normalization & Grouping Rules

- **Operation IDs (`opId`):** Normalized to match `^[a-zA-Z][a-zA-Z0-9_]{1,63}$` and deduplicated deterministically.
- **Descriptions:** Redacted via `redactString`, normalized to `15..300` characters, with `summary` capped at `80` characters.
- **CRUD Tool Grouping (`toolGroups`):** Operations sharing the same normalized `resource` with `>= 3` operations are grouped into `manage_<resource>` (`grouped: true`); smaller resources remain individual snake_case tools (`grouped: false`).

## Security & Error Boundaries

- **Redaction Firewall:** Every produced `GraftSpec` passes `assertNoSecretsInSpec` and `GraftSpecSchema.parse` before returning or persisting to `SpecStore`.
- **SSRF Protection:** Remote `http://` / `https://` ingestion fetches strictly through `safeFetch` (blocking loopback/private/link-local/metadata IPs and redirect hops unless `allowLocal: true` is explicitly passed).
- **Path Containment:** Local file/directory ingestion and optional `SpecStore` persistence validate paths safely.
- **Failures:** Invalid inputs raise `ApigraftError("VALIDATION_ERROR", ..., false, nextStep)`; blocked remote hosts raise `ApigraftError("SSRF_BLOCKED", ...)`.
