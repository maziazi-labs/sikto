import {
  execFileSync,
  spawn,
  type ChildProcessWithoutNullStreams,
} from "node:child_process";
import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

import { beforeAll, describe, expect, it } from "vitest";

import { runCli } from "../command.js";
import { DEMO_CHANGE_SET_ID } from "../demo.js";

const PACKAGE_ROOT = fileURLToPath(new URL("../..", import.meta.url));
const CLI_JS = fileURLToPath(new URL("../../dist/cli.js", import.meta.url));
const UPSTREAM_FIXTURE = fileURLToPath(
  new URL(
    "../../../mcp-proxy/src/__tests__/fixtures/upstream-server.mjs",
    import.meta.url,
  ),
);

beforeAll(() => {
  // CI runs `test` before `build`; build the CLI bundle here so the spawned
  // `dist/cli.js` tests are self-contained on a fresh checkout.
  execFileSync(process.execPath, [path.join(PACKAGE_ROOT, "scripts/build.mjs")], {
    cwd: PACKAGE_ROOT,
    stdio: "pipe",
  });
});

function cleanEnv(extra: Record<string, string> = {}): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of Object.keys(env)) {
    if (key.startsWith("SIKTO_")) delete env[key];
  }
  return { ...env, ...extra };
}

interface JsonRpcResponse {
  jsonrpc: string;
  id?: number;
  result?: unknown;
  error?: { code: number; message: string };
}

async function waitForLine(
  child: ChildProcessWithoutNullStreams,
  predicate: (line: string) => boolean,
  timeoutMs = 10_000,
): Promise<string> {
  let buffer = "";
  return new Promise<string>((resolve, reject) => {
    const timer = setTimeout(() => {
      cleanup();
      reject(
        new Error(`Timed out waiting for child output. Buffer: ${buffer}`),
      );
    }, timeoutMs);
    const onData = (chunk: Buffer): void => {
      buffer += chunk.toString("utf8");
      const lines = buffer.split("\n");
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        if (predicate(line)) {
          cleanup();
          resolve(line);
          return;
        }
      }
    };
    const onExit = (code: number | null, signal: NodeJS.Signals | null): void => {
      cleanup();
      reject(
        new Error(
          `Child exited before expected output (code=${String(code)}, signal=${String(signal)}). Buffer: ${buffer}`,
        ),
      );
    };
    const onError = (error: Error): void => {
      cleanup();
      reject(error);
    };
    const cleanup = (): void => {
      clearTimeout(timer);
      child.stdout.off("data", onData);
      child.off("exit", onExit);
      child.off("error", onError);
    };
    child.stdout.on("data", onData);
    child.once("exit", onExit);
    child.once("error", onError);
  });
}

function parseJsonRpc(line: string): JsonRpcResponse {
  return JSON.parse(line) as JsonRpcResponse;
}

async function rpc(
  child: ChildProcessWithoutNullStreams,
  request: Record<string, unknown>,
): Promise<JsonRpcResponse> {
  const id = request.id as number;
  child.stdin.write(`${JSON.stringify(request)}\n`);
  const line = await waitForLine(child, (candidate) => {
    if (!candidate.trim().startsWith("{")) return false;
    try {
      const parsed = JSON.parse(candidate) as JsonRpcResponse;
      return parsed.id === id;
    } catch {
      return false;
    }
  });
  return parseJsonRpc(line);
}

function toolText(response: JsonRpcResponse): unknown {
  const result = response.result as {
    content?: Array<{ type: string; text?: string }>;
  };
  const text = result.content?.find((block) => block.type === "text")?.text;
  return JSON.parse(text ?? "null");
}

async function stopChild(child: ChildProcessWithoutNullStreams): Promise<number> {
  if (child.exitCode !== null) return child.exitCode;
  const exited = new Promise<number>((resolve) =>
    child.once("exit", (code) => resolve(code ?? 0)),
  );
  child.kill("SIGTERM");
  return Promise.race([
    exited,
    new Promise<number>((resolve) =>
      setTimeout(() => {
        child.kill("SIGKILL");
        resolve(child.exitCode ?? 1);
      }, 3000),
    ),
  ]);
}

describe("sikto CLI (dist/cli.js)", () => {
  it("prints help without requiring any environment variables", async () => {
    const child = spawn(process.execPath, [CLI_JS, "--help"], {
      env: cleanEnv(),
    });
    let stdout = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    const code = await new Promise<number>((resolve) =>
      child.once("exit", (exitCode) => resolve(exitCode ?? 0)),
    );
    expect(code).toBe(0);
    expect(stdout).toContain("sikto demo [--no-open]");
    expect(stdout).toContain("sikto proxy -- <mcp-cmd> [args...]");
  });

  it("runs `sikto demo` end-to-end offline in under 60s (no env vars / API keys)", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sikto-cli-demo-"));
    const store = path.join(dir, "store.json");
    const startedAt = Date.now();
    const child = spawn(
      process.execPath,
      [CLI_JS, "demo", "--no-open", "--port", "0", "--store", store],
      { env: cleanEnv() },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString("utf8");
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    try {
      const line = await waitForLine(
        child,
        (candidate) => candidate.includes("Sikto demo ready at http://"),
      );
      const url = /(http:\/\/localhost:\d+)/.exec(line)?.[1];
      expect(url).toBeDefined();

      const health = (await (
        await fetch(`${url}/health`)
      ).json()) as { ok: boolean; service: string };
      expect(health).toMatchObject({ ok: true, service: "sikto-local" });

      const list = (await (
        await fetch(`${url}/api/changesets`)
      ).json()) as Array<{ changeSetId: string; stepCount: number }>;
      expect(list).toHaveLength(1);
      expect(list[0]).toMatchObject({
        changeSetId: DEMO_CHANGE_SET_ID,
        stepCount: 4,
      });

      const html = await (await fetch(`${url}/`)).text();
      // Serves the built `@sikto/ui` SPA when present, or the inline fallback
      // SPA on a fresh checkout where `packages/ui/build/demo` is absent.
      expect(html).toContain("<script");
      expect(
        html.includes("Double-Billing Incident") ||
          html.includes("@sikto/ui"),
      ).toBe(true);

      // Demo is seeded and starts the SSE stream with no API keys.
      const sse = await fetch(`${url}/api/events`, {
        headers: { accept: "text/event-stream" },
      });
      expect(sse.headers.get("content-type")).toContain("text/event-stream");
      const reader = sse.body!.getReader();
      const first = await reader.read();
      expect(new TextDecoder().decode(first.value)).toContain(
        "event: connected",
      );
      await reader.cancel();

      expect(Date.now() - startedAt).toBeLessThan(60_000);
      // The store persisted to the requested JSON file.
      const persisted = JSON.parse(await fs.readFile(store, "utf8"));
      expect(persisted.changeSets).toHaveLength(1);
      expect(stderr).toBe("");
    } finally {
      const code = await stopChild(child);
      expect(code).toBe(0);
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("runs `sikto proxy -- <cmd>` over stdio, stages writes, and posts flush to the local server", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sikto-cli-proxy-"));
    const store = path.join(dir, "store.json");
    const child = spawn(
      process.execPath,
      [CLI_JS, "proxy", "--", process.execPath, UPSTREAM_FIXTURE],
      {
        env: cleanEnv({
          SIKTO_STORE_PATH: store,
          SIKTO_PORT: "0",
        }),
      },
    );
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    try {
      const init = await rpc(child, {
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-06-18",
          capabilities: {},
          clientInfo: { name: "cli-proxy-test", version: "0.0.0" },
        },
      });
      expect(init.error).toBeUndefined();
      child.stdin.write(
        `${JSON.stringify({ jsonrpc: "2.0", method: "notifications/initialized" })}\n`,
      );

      const listed = await rpc(child, {
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      });
      const names = (
        listed.result as { tools: Array<{ name: string }> }
      ).tools.map((tool) => tool.name);
      expect(names).toContain("linear_issues_get");
      expect(names).toContain("sikto_request_review");

      const staged = await rpc(child, {
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: {
          name: "linear_issues_update",
          arguments: { issue_id: "SUP-412", stateId: "state_done" },
        },
      });
      expect(toolText(staged)).toMatchObject({
        status: "staged",
        action: "issues.update",
        reversibilityTier: "REVERSIBLE",
      });

      const review = await rpc(child, {
        jsonrpc: "2.0",
        id: 4,
        method: "tools/call",
        params: {
          name: "sikto_request_review",
          arguments: { title: "CLI proxy PR", summary: "From stdio test" },
        },
      });
      expect(toolText(review)).toMatchObject({
        status: "OPEN",
        title: "CLI proxy PR",
        stepCount: 1,
      });

      const persisted = JSON.parse(await fs.readFile(store, "utf8"));
      expect(persisted.changeSets).toHaveLength(1);
      expect(persisted.changeSets[0]).toMatchObject({
        title: "CLI proxy PR",
        status: "OPEN",
        stepCount: 1,
      });
      expect(persisted.steps).toHaveLength(1);
      expect(JSON.parse(persisted.steps[0].argsJson)).toEqual({
        id: "SUP-412",
        stateId: "state_done",
      });
      expect(stderr).toBe("");
    } finally {
      const code = await stopChild(child);
      expect(code).toBe(0);
      await fs.rm(dir, { recursive: true, force: true });
    }
  }, 20_000);

  it("supports runCli programmatically with injected stdout and wait hook", async () => {
    const stdout: string[] = [];
    const stderr: string[] = [];
    let fetched: { status: number; stepCount: number } | undefined;
    const code = await runCli(["demo", "--no-open", "--port", "0"], {
      env: {},
      stdout: (text) => stdout.push(text),
      stderr: (text) => stderr.push(text),
      waitForever: async () => {
        const ready = stdout.join("");
        const url = /(http:\/\/localhost:\d+)/.exec(ready)?.[1];
        if (!url) throw new Error("URL not printed");
        const list = (await (
          await fetch(`${url}/api/changesets`)
        ).json()) as Array<{ stepCount: number }>;
        fetched = { status: 200, stepCount: list[0]?.stepCount ?? 0 };
      },
    });
    expect(code).toBe(0);
    expect(stderr).toEqual([]);
    expect(stdout.join("")).toContain("Sikto demo ready at http://");
    expect(fetched).toEqual({ status: 200, stepCount: 4 });
  });

  it("reports usage errors with exit code 1", async () => {
    const stderr: string[] = [];
    const code = await runCli(["unknown"], {
      stdout: () => undefined,
      stderr: (text) => stderr.push(text),
    });
    expect(code).toBe(1);
    expect(stderr.join("")).toContain('Unknown command "unknown"');
    const badPort = await runCli(["demo", "--port", "nope"], {
      stdout: () => undefined,
      stderr: (text) => stderr.push(text),
    });
    expect(badPort).toBe(1);
    expect(stderr.join("")).toContain("Invalid --port");
  });
});
