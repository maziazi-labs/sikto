/**
 * `sikto` executable entrypoint (`bin: { sikto: ./dist/cli.js }`).
 */

import { runCli } from "./command.js";

const exitCode = await runCli(process.argv.slice(2));
process.exitCode = exitCode;
