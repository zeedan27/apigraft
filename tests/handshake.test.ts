import {
	createCipheriv,
	createDecipheriv,
	randomBytes,
	scryptSync,
} from "node:crypto";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { parse as parseGraphql } from "graphql";
import { describe, expect, it } from "vitest";
import { parse as parseYaml } from "yaml";
import { z } from "zod";
import { APIGRAFT_VERSION } from "../src/index.js";

describe("Phase 2 runtime and dependency handshakes", () => {
	it("runs on Node >= 22.13 with native fetch and package version", () => {
		const [majorStr = "0", minorStr = "0"] = process.versions.node.split(".");
		const major = Number(majorStr);
		const minor = Number(minorStr);
		expect(major > 22 || (major === 22 && minor >= 13)).toBe(true);
		expect(typeof globalThis.fetch).toBe("function");
		expect(APIGRAFT_VERSION).toBe("0.1.0");
	});

	it("validates schemas via zod", () => {
		const schema = z.object({
			specId: z.string().min(1),
			revision: z.number().int().positive(),
		});
		const parsed = schema.parse({ specId: "example-api", revision: 1 });
		expect(parsed).toEqual({ specId: "example-api", revision: 1 });
		expect(schema.safeParse({ specId: "", revision: 0 }).success).toBe(false);
	});

	it("completes MCP server/client InMemoryTransport handshake", async () => {
		const server = new McpServer({
			name: "apigraft-handshake",
			version: "0.1.0",
		});
		server.registerTool(
			"ping",
			{
				description: "Health ping tool",
				inputSchema: { message: z.string() },
			},
			async ({ message }) => ({
				content: [{ type: "text", text: `pong:${message}` }],
			}),
		);

		const [clientTransport, serverTransport] =
			InMemoryTransport.createLinkedPair();
		const client = new Client({ name: "handshake-client", version: "0.1.0" });

		await Promise.all([
			server.connect(serverTransport),
			client.connect(clientTransport),
		]);

		try {
			const listed = await client.listTools();
			expect(listed.tools.map((t) => t.name)).toContain("ping");

			const called = await client.callTool({
				name: "ping",
				arguments: { message: "ok" },
			});
			expect(called.content).toEqual([{ type: "text", text: "pong:ok" }]);
		} finally {
			await Promise.all([client.close(), server.close()]);
		}
	});

	it("seals and unseals secrets with scrypt + aes-256-gcm", () => {
		const salt = randomBytes(16);
		const key = scryptSync("handshake-passphrase", salt, 32);
		const iv = randomBytes(12);
		const cipher = createCipheriv("aes-256-gcm", key, iv);
		const plaintext = JSON.stringify({ token: "secret-value" });
		const ciphertext = Buffer.concat([
			cipher.update(plaintext, "utf8"),
			cipher.final(),
		]);
		const authTag = cipher.getAuthTag();

		const decipher = createDecipheriv("aes-256-gcm", key, iv);
		decipher.setAuthTag(authTag);
		const decrypted = Buffer.concat([
			decipher.update(ciphertext),
			decipher.final(),
		]).toString("utf8");
		expect(JSON.parse(decrypted)).toEqual({ token: "secret-value" });
	});

	it("parses YAML and GraphQL SDL deterministically", () => {
		const yamlObj = parseYaml("server_name: test-mcp\nversion: 1\n") as {
			server_name: string;
			version: number;
		};
		expect(yamlObj).toEqual({ server_name: "test-mcp", version: 1 });

		const doc = parseGraphql("type Query { hello(name: String!): String! }");
		expect(doc.definitions).toHaveLength(1);
	});

	it("binds loopback HTTP server on 127.0.0.1 and tears down cleanly", async () => {
		const server = createServer((req, res) => {
			if (req.url === "/healthz/live") {
				res.writeHead(200, { "content-type": "application/json" });
				res.end(JSON.stringify({ ok: true }));
				return;
			}
			res.writeHead(404).end();
		});

		await new Promise<void>((resolve) => {
			server.listen(0, "127.0.0.1", () => resolve());
		});

		try {
			const addr = server.address() as AddressInfo;
			const response = await fetch(
				`http://127.0.0.1:${addr.port}/healthz/live`,
			);
			expect(response.status).toBe(200);
			expect(await response.json()).toEqual({ ok: true });
		} finally {
			await new Promise<void>((resolve, reject) => {
				server.close((err) => (err ? reject(err) : resolve()));
			});
		}
	});
});
