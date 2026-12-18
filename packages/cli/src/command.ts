/**
 * `sikto` CLI command dispatcher.
 *
 *   sikto demo [--no-open] [--port N] [--host H] [--store FILE]
 *   sikto proxy -- <mcp-cmd> [args...]
 */

import { spawn } from "node:child_process";
import os from "node:os";
import path from "node:path";

import { runStdioProxy } from "@sikto/mcp-proxy";

import { LocalStorageDriver } from "./storage.js";
import { seedDoubleBillingDemo } from "./demo.js";
import {
  DEFAULT_LOCAL_HOST,
  DEFAULT_LOCAL_PORT,
  ensureLocalServer,
  type LocalServerHandle,
} from "./server.js";

export interface CliIo {
  stdout?: (text: string) => void;
  stderr?: (text: string) => void;
  /** Force browser opening on/off (default: only when stdout is a TTY). */
  openBrowser?: boolean;
  /** Test hook: resolve early instead of waiting for SIGINT. */
  signal?: AbortSignal;
  env?: NodeJS.ProcessEnv;
  /** Injected local-server wait for tests. */
  waitForever?: () => Promise<void>;
}

const USAGE = `sikto — local Business PR staging, demo, and MCP proxy

Usage:
  sikto demo [--no-open] [--port 4321] [--host 127.0.0.1] [--store FILE]
      Seed the Double-Billing Incident showcase offline and serve the local
      HTTP + SSE API and static UI on http://localhost:4321.

  sikto proxy -- <mcp-cmd> [args...]
      Wrap an upstream MCP server over stdio with Sikto CoW staging,
      mcpToolBindings, sikto_request_review, and a 5s idle debounce.

Options:
  --no-open   Do not open the browser for \`sikto demo\`.
  --port N    Override the local server port (default 4321).
  --host H    Override the bind host (default 127.0.0.1).
  --store F   Persist LocalStorageDriver state to a JSON file.
  -h, --help  Show this help.
`;

function openInBrowser(url: string): void {
  const command =
    process.platform === "darwin"
      ? "open"
      : process.platform === "win32"
        ? "cmd"
        : "xdg-open";
  const args =
    process.platform === "win32" ? ["/c", "start", "", url] : [url];
  try {
    const child = spawn(command, args, { stdio: "ignore", detached: true });
    child.on("error", () => undefined);
    child.unref();
  } catch {
    // Opening a browser is best-effort; the URL is printed regardless.
  }
}

function parseDemoArgs(args: string[]): {
  noOpen: boolean;
  port: number;
  host: string;
  store?: string;
} {
  let noOpen = false;
  let port = Number(process.env.SIKTO_PORT ?? DEFAULT_LOCAL_PORT);
  let host = process.env.SIKTO_HOST ?? DEFAULT_LOCAL_HOST;
  let store: string | undefined = process.env.SIKTO_STORE_PATH;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index] as string;
    if (arg === "--no-open") {
      noOpen = true;
    } else if (arg === "--port" || arg.startsWith("--port=")) {
      const raw = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++index];
      const parsed = Number(raw);
      if (!Number.isInteger(parsed) || parsed < 0 || parsed > 65535) {
        throw new Error(`Invalid --port value "${raw ?? ""}".`);
      }
      port = parsed;
    } else if (arg === "--host" || arg.startsWith("--host=")) {
      const raw = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++index];
      if (!raw) throw new Error("--host requires a value.");
      host = raw;
    } else if (arg === "--store" || arg.startsWith("--store=")) {
      const raw = arg.includes("=") ? arg.slice(arg.indexOf("=") + 1) : args[++index];
      if (!raw) throw new Error("--store requires a file path.");
      store = raw;
    } else {
      throw new Error(`Unknown demo option "${arg}".`);
    }
  }
  return { noOpen, port, host, ...(store ? { store } : {}) };
}

function waitForSignal(signal?: AbortSignal): Promise<void> {
  return new Promise<void>((resolve) => {
    if (signal?.aborted) {
      resolve();
      return;
    }
    const done = (): void => {
      process.off("SIGINT", done);
      process.off("SIGTERM", done);
      signal?.removeEventListener("abort", done);
      resolve();
    };
    process.once("SIGINT", done);
    process.once("SIGTERM", done);
    signal?.addEventListener("abort", done, { once: true });
  });
}

function displayUrl(handle: LocalServerHandle): string {
  const localHost =
    handle.host === "127.0.0.1" || handle.host === "0.0.0.0" || handle.host === "::"
      ? "localhost"
      : handle.host;
  return `http://${localHost}:${handle.port}`;
}

async function runDemo(
  args: string[],
  io: Required<Pick<CliIo, "stdout" | "stderr">> & CliIo,
): Promise<number> {
  const options = parseDemoArgs(args);
  const driver = new LocalStorageDriver(
    options.store ? { filePath: path.resolve(options.store) } : {},
  );
  const handle = await ensureLocalServer({
    driver,
    port: options.port,
    host: options.host,
  });
  if (!handle.existing) {
    await seedDoubleBillingDemo(driver);
  }
  const url = displayUrl(handle);
  io.stdout(`Sikto demo ready at ${url}\n`);
  io.stdout(`  Double-Billing Incident seeded (changeSet ${"cs_double_billing_demo"})\n`);
  io.stdout("  Press Ctrl+C to stop.\n");

  const shouldOpen =
    io.openBrowser ??
    (!options.noOpen &&
      (io.env ?? process.env).SIKTO_NO_OPEN !== "1" &&
      process.stdout.isTTY === true);
  if (shouldOpen) {
    openInBrowser(url);
  }

  if (io.waitForever) {
    await io.waitForever();
  } else {
    await waitForSignal(io.signal);
  }
  await handle.close();
  return 0;
}

async function runProxy(
  args: string[],
  io: Required<Pick<CliIo, "stdout" | "stderr">> & CliIo,
): Promise<number> {
  const separatorIndex = args.indexOf("--");
  const commandArgs =
    separatorIndex === -1 ? args : args.slice(separatorIndex + 1);
  if (separatorIndex === -1 && args.length > 0) {
    // Accept `sikto proxy npx ...` as a convenience while preferring `--`.
    commandArgs.splice(0, commandArgs.length, ...args);
  }
  const [command, ...rest] = commandArgs;
  if (!command) {
    throw new Error("Usage: sikto proxy -- <mcp-cmd> [args...]");
  }

  const storePath =
    (io.env ?? process.env).SIKTO_STORE_PATH ??
    path.join(os.homedir(), ".sikto", "local-store.json");
  const driver = new LocalStorageDriver({ filePath: storePath });
  const handle = await ensureLocalServer({
    driver,
    port: Number((io.env ?? process.env).SIKTO_PORT ?? DEFAULT_LOCAL_PORT),
    host: (io.env ?? process.env).SIKTO_HOST ?? DEFAULT_LOCAL_HOST,
  });

  const upstreamEnv: Record<string, string> = {};
  for (const [key, value] of Object.entries(io.env ?? process.env)) {
    if (typeof value === "string") upstreamEnv[key] = value;
  }

  const running = await runStdioProxy(
    { command, args: rest, env: upstreamEnv },
    {
      onFlush: async (snapshot) => {
        const response = await fetch(`${handle.url}/api/changesets`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify(snapshot),
        });
        if (!response.ok && response.status !== 409) {
          io.stderr(
            `Sikto proxy flush failed with HTTP ${response.status}: ${await response.text()}\n`,
          );
        }
      },
      onError: (error) => {
        io.stderr(`Sikto proxy idle flush failed: ${String(error)}\n`);
      },
    },
  );

  const onSignal = (): void => {
    void running.close().finally(() => {
      void handle.close();
    });
  };
  process.once("SIGINT", onSignal);
  process.once("SIGTERM", onSignal);
  try {
    await running.waitForClose();
  } finally {
    process.off("SIGINT", onSignal);
    process.off("SIGTERM", onSignal);
    await running.close().catch(() => undefined);
    await handle.close();
  }
  return 0;
}

export async function runCli(argv: string[], io: CliIo = {}): Promise<number> {
  const stdout = io.stdout ?? ((text: string) => process.stdout.write(text));
  const stderr = io.stderr ?? ((text: string) => process.stderr.write(text));
  const resolvedIo = { ...io, stdout, stderr };
  const [command, ...args] = argv;

  if (!command || command === "--help" || command === "-h" || command === "help") {
    stdout(USAGE);
    return 0;
  }
  try {
    switch (command) {
      case "demo":
        return await runDemo(args, resolvedIo);
      case "proxy":
        return await runProxy(args, resolvedIo);
      default:
        stderr(`Unknown command "${command}".\n\n${USAGE}`);
        return 1;
    }
  } catch (error) {
    stderr(`Error: ${error instanceof Error ? error.message : String(error)}\n`);
    return 1;
  }
}
