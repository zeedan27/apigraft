import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createServer, type Server } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { ApigraftError } from "../src/contracts/envelopes.js";
import { GraftSpecSchema } from "../src/contracts/graft-spec.js";
import {
	ingestBrief,
	ingestCodebase,
	ingestGraphql,
	ingestOpenApi,
	ingestSource,
} from "../src/ingest/index.js";
import { SpecStore } from "../src/storage/spec-store.js";

const tempDirs: string[] = [];
const servers: Server[] = [];

function makeTempDir(prefix: string): string {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	tempDirs.push(dir);
	return dir;
}

afterEach(async () => {
	while (tempDirs.length > 0) {
		const dir = tempDirs.pop();
		if (dir) {
			rmSync(dir, { recursive: true, force: true });
		}
	}
	while (servers.length > 0) {
		const server = servers.pop();
		if (server) {
			await new Promise<void>((resolve) => server.close(() => resolve()));
		}
	}
});

describe("Slice 3: Static & Spec Ingestion", () => {
	it("ingests OpenAPI 3.0 YAML with $ref, circular $ref safety, auth, and CRUD toolGroups", () => {
		const openapiYaml = `
openapi: 3.0.3
info:
  title: Pet Store API
  version: 1.2.0
  description: Manage pets in the store cleanly.
servers:
  - url: https://pets.example.com/v1
components:
  securitySchemes:
    bearerAuth:
      type: http
      scheme: bearer
  schemas:
    Pet:
      type: object
      properties:
        id:
          type: string
        name:
          type: string
        friend:
          $ref: "#/components/schemas/Pet"
    PetInput:
      type: object
      required: [name]
      properties:
        name:
          type: string
security:
  - bearerAuth: []
paths:
  /pets:
    get:
      operationId: listPets
      summary: List all pets
      description: Retrieve a paginated list of pets from the catalog.
      parameters:
        - name: limit
          in: query
          required: false
          description: Maximum number of pets to return
          schema:
            type: integer
        - name: Authorization
          in: header
          required: true
          description: Bearer token header
          schema:
            type: string
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                $ref: "#/components/schemas/Pet"
    post:
      operationId: createPet
      summary: Create a pet
      description: Register a new pet record in the store.
      requestBody:
        required: true
        content:
          application/json:
            schema:
              $ref: "#/components/schemas/PetInput"
      responses:
        "201":
          description: Created
  /pets/{petId}:
    delete:
      operationId: deletePet
      summary: Delete a pet
      description: Permanently remove a pet record by identifier.
      parameters:
        - name: petId
          in: path
          required: true
          description: Pet identifier
          schema:
            type: string
      responses:
        "204":
          description: Deleted
`;
		const spec = ingestOpenApi(openapiYaml, {
			specId: "pet-store",
			locator: "petstore.yaml",
		});

		expect(() => GraftSpecSchema.parse(spec)).not.toThrow();
		expect(spec.source.kind).toBe("openapi");
		expect(spec.baseUrl).toBe("https://pets.example.com/v1");
		expect(spec.auth.kind).toBe("bearer");
		expect(spec.auth.authRef).toBe("bearerAuth");
		expect(spec.operations).toHaveLength(3);

		const listOp = spec.operations.find((o) => o.opId === "listPets");
		expect(listOp?.annotations.readOnlyHint).toBe(true);
		expect(listOp?.annotations.destructiveHint).toBe(false);
		expect(listOp?.params.map((p) => p.name)).toEqual(["limit"]);
		expect(listOp?.extraction.compactFields).toEqual(["id", "name", "friend"]);

		const deleteOp = spec.operations.find((o) => o.opId === "deletePet");
		expect(deleteOp?.annotations.destructiveHint).toBe(true);
		expect(deleteOp?.annotations.readOnlyHint).toBe(false);
		expect(deleteOp?.params[0]?.location).toBe("path");
		expect(deleteOp?.params[0]?.required).toBe(true);

		expect(spec.toolGroups).toEqual([
			{
				toolName: "manage_pet",
				resource: "pet",
				grouped: true,
				operationIds: ["listPets", "createPet", "deletePet"],
			},
		]);
	});

	it("ingests Swagger 2.0 JSON with host/basePath and apiKey auth", () => {
		const swaggerJson = JSON.stringify({
			swagger: "2.0",
			info: {
				title: "Legacy Orders",
				version: "2.0.0",
				description: "Legacy order lookup service.",
			},
			host: "orders.example.com",
			basePath: "/api",
			schemes: ["https"],
			securityDefinitions: {
				apiKeyHeader: {
					type: "apiKey",
					in: "header",
					name: "X-API-Key",
				},
			},
			security: [{ apiKeyHeader: [] }],
			paths: {
				"/orders/{id}": {
					get: {
						operationId: "getOrder",
						summary: "Get order by ID",
						description: "Fetch a single order record by ID.",
						parameters: [
							{
								name: "id",
								in: "path",
								required: true,
								type: "string",
								description: "Order identifier",
							},
						],
						responses: { "200": { description: "OK" } },
					},
				},
			},
		});

		const spec = ingestOpenApi(swaggerJson, {
			specId: "legacy-orders",
			locator: "swagger.json",
		});

		expect(spec.baseUrl).toBe("https://orders.example.com/api");
		expect(spec.auth).toEqual({
			kind: "api-key",
			authRef: "apiKeyHeader",
			headerName: "X-API-Key",
		});
		expect(spec.operations).toHaveLength(1);
		expect(spec.operations[0]?.opId).toBe("getOrder");
		expect(spec.operations[0]?.pathTemplate).toBe("/orders/{id}");
	});

	it("ingests GraphQL SDL preserving enums, non-null args, rootPointer, and annotations", () => {
		const sdl = `
enum IssueStatus {
  OPEN
  CLOSED
}

type Issue {
  id: ID!
  title: String!
  status: IssueStatus!
}

type Query {
  "List issues filtered by status"
  listIssues(status: IssueStatus, limit: Int): [Issue!]!
}

type Mutation {
  "Delete an issue permanently"
  deleteIssue(id: ID!): Boolean!
}
`;
		const spec = ingestGraphql(sdl, {
			specId: "issues-graphql",
			baseUrl: "https://api.example.com",
			locator: "schema.graphql",
		});

		expect(() => GraftSpecSchema.parse(spec)).not.toThrow();
		expect(spec.source.kind).toBe("graphql");
		expect(spec.operations).toHaveLength(2);

		const listIssues = spec.operations.find((o) => o.opId === "listIssues");
		expect(listIssues?.method).toBe("POST");
		expect(listIssues?.pathTemplate).toBe("/graphql");
		expect(listIssues?.extraction.rootPointer).toBe("/data/listIssues");
		expect(listIssues?.annotations.readOnlyHint).toBe(true);
		const statusParam = listIssues?.params.find((p) => p.name === "status");
		expect(statusParam?.required).toBe(false);
		expect(statusParam?.schema).toEqual({
			type: "string",
			enum: ["OPEN", "CLOSED"],
		});

		const deleteIssue = spec.operations.find((o) => o.opId === "deleteIssue");
		expect(deleteIssue?.annotations.readOnlyHint).toBe(false);
		expect(deleteIssue?.annotations.destructiveHint).toBe(true);
		expect(deleteIssue?.params[0]?.required).toBe(true);
	});

	it("ingests declarative brief.yaml and rejects invalid briefs with VALIDATION_ERROR", () => {
		const validBrief = `
specId: weather-brief
name: Weather Brief
title: Weather Brief API
description: Declarative weather forecast operations.
version: 1.0.0
baseUrl: https://weather.example.com
auth:
  kind: none
  authRef: null
operations:
  - opId: getForecast
    resource: forecast
    action: get
    summary: Get city forecast
    description: Fetch the daily weather forecast for a city.
    method: GET
    pathTemplate: /v1/forecast/{city}
    params:
      - name: city
        location: path
        required: true
        description: Target city name
        schema:
          type: string
`;
		const spec = ingestBrief(validBrief, { locator: "brief.yaml" });
		expect(() => GraftSpecSchema.parse(spec)).not.toThrow();
		expect(spec.source.kind).toBe("brief");
		expect(spec.operations[0]?.opId).toBe("getForecast");
		expect(spec.operations[0]?.annotations.readOnlyHint).toBe(true);

		expect(() => ingestBrief("specId: 123\noperations: []", {})).toThrowError(
			ApigraftError,
		);
		try {
			ingestBrief("specId: 123\noperations: []", {});
		} catch (err) {
			expect((err as ApigraftError).code).toBe("VALIDATION_ERROR");
		}
	});

	it("scans Express, Next.js App Router, FastAPI, and Flask routes with include/exclude globs", () => {
		const root = makeTempDir("apigraft-codebase-");
		mkdirSync(join(root, "src/routes"), { recursive: true });
		mkdirSync(join(root, "app/api/orders/[orderId]"), { recursive: true });
		mkdirSync(join(root, "py_service"), { recursive: true });
		mkdirSync(join(root, "ignored"), { recursive: true });

		writeFileSync(
			join(root, "src/routes/users.ts"),
			`export function register(app: any) {
  app.get("/users/:id", async (req, res) => res.json({}));
}`,
		);
		writeFileSync(
			join(root, "app/api/orders/[orderId]/route.ts"),
			`export async function GET() { return Response.json({}); }
export async function POST() { return Response.json({}); }`,
		);
		writeFileSync(
			join(root, "py_service/items.py"),
			`@router.delete("/items/{item_id}")
def delete_item(item_id: str):
    return {"ok": True}

@app.route("/health", methods=["GET"])
def health():
    return {"status": "ok"}`,
		);
		writeFileSync(
			join(root, "ignored/skip.ts"),
			`app.get("/internal/secret-route", () => {});`,
		);

		const spec = ingestCodebase(root, {
			specId: "polyglot-app",
			baseUrl: "https://app.example.com",
			exclude: ["ignored/**"],
		});

		expect(() => GraftSpecSchema.parse(spec)).not.toThrow();
		expect(spec.source.kind).toBe("codebase");
		const paths = spec.operations.map((o) => `${o.method} ${o.pathTemplate}`);
		expect(paths).toContain("GET /users/{id}");
		expect(paths).toContain("GET /api/orders/{orderId}");
		expect(paths).toContain("POST /api/orders/{orderId}");
		expect(paths).toContain("DELETE /items/{item_id}");
		expect(paths).toContain("GET /health");
		expect(paths).not.toContain("GET /internal/secret-route");

		const userOp = spec.operations.find(
			(o) => o.pathTemplate === "/users/{id}",
		);
		expect(userOp?.params).toEqual([
			{
				name: "id",
				location: "path",
				required: true,
				description: "Path parameter id",
				schema: { type: "string" },
			},
		]);
	});

	it("enforces Redaction Firewall, SSRF guard on remote URLs, and atomic SpecStore persistence", async () => {
		const briefWithSecret = `
specId: leaky-brief
name: Leaky Brief
title: Leaky Brief
description: Brief containing a raw secret token.
version: 1.0.0
baseUrl: https://api.example.com
auth:
  kind: none
  authRef: null
operations:
  - opId: getSecret
    resource: secret
    action: get
    summary: Get secret
    description: Operation leaking sk-1234567890abcdef1234567890 in description.
    method: GET
    pathTemplate: /v1/secret
`;
		const redactedSpec = ingestBrief(briefWithSecret, {});
		expect(redactedSpec.operations[0]?.description).not.toContain(
			"sk-1234567890abcdef1234567890",
		);
		expect(redactedSpec.operations[0]?.description).toContain("[REDACTED]");

		const { assertNoSecretsInSpec } = await import(
			"../src/security/redaction.js"
		);
		const firstOp = redactedSpec.operations[0];
		expect(firstOp).toBeDefined();
		if (!firstOp) {
			return;
		}
		const leakySpec = {
			...redactedSpec,
			operations: [
				{
					...firstOp,
					description: "Unredacted Bearer super_secret_token_1234567890",
				},
			],
		};
		expect(() => assertNoSecretsInSpec(leakySpec)).toThrowError(ApigraftError);

		const server = createServer((_req, res) => {
			res.writeHead(200, { "content-type": "application/json" });
			res.end(
				JSON.stringify({
					openapi: "3.0.0",
					info: { title: "Local Spec", version: "1.0.0" },
					servers: [{ url: "http://127.0.0.1" }],
					paths: {
						"/ping": {
							get: {
								operationId: "pingHealth",
								summary: "Ping",
								description: "Check local server health status.",
								responses: { "200": { description: "OK" } },
							},
						},
					},
				}),
			);
		});
		servers.push(server);
		await new Promise<void>((resolve) =>
			server.listen(0, "127.0.0.1", () => resolve()),
		);
		const address = server.address();
		const port = typeof address === "object" && address ? address.port : 0;
		const url = `http://127.0.0.1:${port}/openapi.json`;

		await expect(
			ingestSource(url, { specId: "local-blocked" }),
		).rejects.toMatchObject({
			code: "SSRF_BLOCKED",
		});

		const stateRoot = makeTempDir("apigraft-state-");
		const store = new SpecStore(stateRoot);
		const persisted = await ingestSource(url, {
			specId: "local-allowed",
			allowLocal: true,
			persist: true,
			store,
		});
		expect(persisted.revision).toBe(1);
		expect(store.load("local-allowed").operations[0]?.opId).toBe("pingHealth");
	});

	it("handles local YAML auto-detection, forward GraphQL inputs, and error contracts", async () => {
		const dir = makeTempDir("apigraft-local-yaml-");
		const yamlPath = join(dir, "petstore.yaml");
		writeFileSync(
			yamlPath,
			`openapi: 3.0.3
info:
  title: Local YAML API
  version: 1.0.0
paths:
  /items:
    get:
      operationId: listItems
      summary: List items
      description: List items from the local YAML spec.
      responses:
        "200":
          description: OK
          content:
            application/json:
              schema:
                type: object
                properties:
                  id:
                    type: string
`,
		);
		const fromLocal = await ingestSource(yamlPath, { specId: "local-yaml" });
		expect(fromLocal.source.kind).toBe("openapi");
		expect(fromLocal.operations[0]?.opId).toBe("listItems");

		const forwardGql = `
input OuterInput {
  inner: InnerInput!
}
input InnerInput {
  id: ID!
}
type Query {
  findOuter(filter: OuterInput!): String!
}
`;
		const gqlSpec = ingestGraphql(forwardGql, { specId: "forward-gql" });
		const filterParam = gqlSpec.operations[0]?.params[0];
		expect(filterParam?.schema).toEqual({
			type: "object",
			properties: {
				inner: {
					type: "object",
					properties: { id: { type: "string" } },
					required: ["id"],
				},
			},
			required: ["inner"],
		});

		expect(() => ingestCodebase(yamlPath, {})).toThrowError(ApigraftError);
		expect(() =>
			ingestBrief(
				`title: Bad URL\nbaseUrl: ftp://example.com\noperations:\n  - opId: getOne\n    method: GET\n    pathTemplate: /one`,
				{},
			),
		).toThrowError(ApigraftError);
	});
});
