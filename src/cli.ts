#!/usr/bin/env node
import { runCli } from "./cli-commands.js";

const exitCode = await runCli(process.argv);
process.exitCode = exitCode;
