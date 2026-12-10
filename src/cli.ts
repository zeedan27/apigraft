#!/usr/bin/env node
import { Command } from "commander";
import { APIGRAFT_VERSION } from "./index.js";

const program = new Command();

program
	.name("apigraft")
	.description(
		"Graft a self-healing API, typed SDK, and graded MCP server onto any website, spec, or codebase.",
	)
	.version(APIGRAFT_VERSION);

program.parse(process.argv);
