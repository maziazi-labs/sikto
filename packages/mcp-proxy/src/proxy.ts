/**
 * Sikto MCP `stdio` proxy.
 *
 * Downstream MCP clients (Claude Code, Cursor, custom agents) speak MCP to
 * this proxy. Upstream is any MCP server spawned over stdio. Every tool call
 * is intercepted by the shared {@link SiktoStagingSession}:
 *
 *   - `tools/list` forwards the upstream tools and injects the synthetic
 *     `sikto_request_review` tool;
 *   - READ tools are served from the CoW overlay after a staged write (no 404
 *     for a not-yet-committed resource) or passed through and recorded as a
 *     read-set snapshot;
 *   - WRITE tools (and fail-safe unknown tools) are staged as symbolic
 *     handles and never forwarded;
 *   - `sikto_request_review` flushes DRAFTING -> OPEN immediately;
 *   - a 5 second idle debounce flushes the session after the last write.
 */

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";
import { Server } from "@modelcontextprotocol/sdk/server/index.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import {
  CallToolRequestSchema,
  ListToolsRequestSchema,
  type CallToolResult,
  type Tool,
} from "@modelcontextprotocol/sdk/types.js";

import { hedraManifest, type ConnectorManifest } from "@sikto/registry";
import {
  createSiktoSession,
  DEFAULT_MANIFESTS,
  resolveSiktoTool,
  SIKTO_REQUEST_REVIEW_TOOL_NAME,
  type ImplicitReadRequest,
  type SiktoSessionOptions,
  type SiktoStagingSession,
} from "@sikto/sdk";

const HEDRA_MCP_DISCOVERY_TOOLS = [
  "list_models",
  "get_model",
  "estimate",
] as const;

function isHedraPrefixedTool(toolName: string): boolean {
  return /^hedra[._-]/i.test(toolName);
}

/**
 * Strong Hedra-upstream signal: a `hedra`-prefixed tool name or the confirmed
 * Hedra MCP discovery trio (`list_models`, `get_model`, `estimate`). Generic
 * names such as `estimate` or `generate_image` alone never trigger it.
 */
function looksLikeHedraToolList(
  tools: ReadonlyArray<{ name: string }>,
): boolean {
  if (tools.some((tool) => isHedraPrefixedTool(tool.name))) return true;
  const names = new Set(tools.map((tool) => tool.name));
  return HEDRA_MCP_DISCOVERY_TOOLS.every((name) => names.has(name));
}

export const DEFAULT_IDLE_DEBOUNCE_MS = 5000;
export const SIKTO_PROXY_SERVER_INFO = {
  name: "sikto-mcp-proxy",
  version: "0.0.0",
} as const;

/** Manifests used by the stdio proxy by default, including Hedra. */
export const DEFAULT_PROXY_MANIFESTS: readonly ConnectorManifest[] = [
  ...DEFAULT_MANIFESTS,
  hedraManifest,
];

/** Synthetic tool injected into the upstream `tools/list`. */
export const SIKTO_REQUEST_REVIEW_TOOL: Tool = {
  name: SIKTO_REQUEST_REVIEW_TOOL_NAME,
  description:
    "Open the staged Sikto Business PR for human review. Flushes the current staging session (DRAFTING -> OPEN) immediately.",
  inputSchema: {
    type: "object",
    properties: {
      title: {
        type: "string",
        description: "Title of the Business PR to open for review.",
      },
      summary: {
        type: "string",
        description: "Short summary shown to the human reviewer.",
      },
    },
    additionalProperties: false,
  },
  annotations: {
    readOnlyHint: false,
    destructiveHint: false,
    idempotentHint: true,
    openWorldHint: false,
  },
};

export interface UpstreamServerConfig {
  command: string;
  args?: string[];
  env?: Record<string, string>;
  cwd?: string;
}

export interface SiktoMcpProxyOptions extends SiktoSessionOptions {
  /** Idle debounce after the last staged write. Defaults to 5000 ms. */
  idleMs?: number;
  /** Injected timer functions for deterministic tests. */
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Called when an idle flush fails. */
  onError?: (error: unknown) => void;
  /** Enable best-effort implicit pre-write reads (default true). */
  implicitReads?: boolean;
  /**
   * Block unbound tools instead of staging them through the fail-safe default.
   * `true` always blocks, `false` never blocks, and omitted blocks once a
   * Hedra upstream tool is detected (the Hedra MCP proxy policy).
   */
  blockUnboundTools?: boolean;
}

export interface SiktoProxyHandle {
  server: Server;
  session: SiktoStagingSession;
  /** Flush any pending staged session immediately and clear the debounce. */
  flush(): Promise<void>;
  /** Clear timers and close the MCP server connection. */
  close(): Promise<void>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** Extract the JSON value carried by an MCP `CallToolResult`. */
export function parseToolResult(result: unknown): unknown {
  if (!isRecord(result)) return result;
  if (result.structuredContent !== undefined) return result.structuredContent;
  const content = result.content;
  if (!Array.isArray(content)) return result;
  const textBlocks = content.filter(
    (block): block is { type: "text"; text: string } =>
      isRecord(block) && block.type === "text" && typeof block.text === "string",
  );
  if (textBlocks.length === 1) {
    const text = textBlocks[0]!.text;
    try {
      return JSON.parse(text) as unknown;
    } catch {
      return { text };
    }
  }
  if (textBlocks.length > 1) {
    return { texts: textBlocks.map((block) => block.text) };
  }
  return result;
}

/** Wrap a JSON value as a plain MCP text tool result. */
export function formatToolResult(value: unknown): CallToolResult {
  const text = typeof value === "string" ? value : JSON.stringify(value);
  return {
    content: [{ type: "text", text: text ?? "null" }],
  };
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

const READ_ACTION_BY_RESOURCE: Record<string, Record<string, readonly string[]>> = {
  stripe: {
    charge: ["charges.retrieve"],
    invoice: ["invoices.retrieve"],
    subscription: ["subscriptions.retrieve"],
  },
  linear: {
    issue: ["issues.get"],
  },
  github: {
    issue: ["issues.get"],
    pull: ["pulls.get"],
  },
};

function buildImplicitRead(
  upstream: Client,
  manifests: NonNullable<SiktoSessionOptions["manifests"]>,
): (request: ImplicitReadRequest) => Promise<unknown> {
  return async (request) => {
    const candidates =
      READ_ACTION_BY_RESOURCE[request.connector]?.[request.resourceType] ?? [];
    if (candidates.length === 0) {
      throw new Error("No read tool mapping for resource.");
    }
    const manifest = manifests.find(
      (candidate) => candidate.connector === request.connector,
    );
    if (!manifest) throw new Error("Unknown connector manifest.");

    let readToolName: string | undefined;
    for (const [toolName, binding] of Object.entries(manifest.mcpToolBindings)) {
      if (candidates.includes(binding.canonicalAction)) {
        readToolName = toolName;
        break;
      }
    }
    if (!readToolName) throw new Error("No bound read tool.");

    // Prefer the identity argument key already used by the write call.
    let identityKey = "id";
    for (const [key, value] of Object.entries(request.args)) {
      if (value === request.resourceId || String(value) === request.resourceId) {
        identityKey = key;
        break;
      }
    }
    return upstream.callTool({
      name: readToolName,
      arguments: { [identityKey]: request.resourceId },
    });
  };
}

/**
 * Build the proxy MCP server around an already-connected upstream client.
 * The caller connects the returned `server` to a transport (stdio or
 * in-memory in tests).
 */
export function createSiktoProxyServer(
  upstream: Client,
  options: SiktoMcpProxyOptions = {},
): SiktoProxyHandle {
  const idleMs = Math.max(
    0,
    options.idleMs ?? DEFAULT_IDLE_DEBOUNCE_MS,
  );
  const setTimer =
    options.setTimer ??
    ((callback: () => void, ms: number): unknown => setTimeout(callback, ms));
  const clearTimer =
    options.clearTimer ??
    ((handle: unknown): void => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    });

  const manifests = options.manifests ?? DEFAULT_PROXY_MANIFESTS;
  const session = createSiktoSession({
    ...options,
    manifests,
    onFlush: options.onFlush,
  });

  /** An unbound tool whose own name is a `READ` action in a manifest. */
  const isManifestReadAction = (toolName: string): boolean =>
    manifests.some((manifest) => {
      if (
        Object.prototype.hasOwnProperty.call(
          manifest.mcpToolBindings,
          toolName,
        )
      ) {
        return false;
      }
      return manifest.actions[toolName]?.mode === "READ";
    });

  let hedraUpstreamDetected =
    options.manifests?.some((manifest) => manifest.connector === "hedra") ===
    true;

  const detectHedraUpstream = async (): Promise<boolean> => {
    if (hedraUpstreamDetected) return true;
    try {
      const listed = await upstream.listTools();
      if (looksLikeHedraToolList(listed.tools)) {
        hedraUpstreamDetected = true;
      }
    } catch {
      // Discovery failure leaves the policy on the static manifest/prefix signal.
    }
    return hedraUpstreamDetected;
  };

  const shouldBlockUnboundTools = async (): Promise<boolean> => {
    if (options.blockUnboundTools !== undefined) {
      return options.blockUnboundTools;
    }
    return detectHedraUpstream();
  };

  const implicitReadsEnabled = options.implicitReads !== false;
  const implicitRead = implicitReadsEnabled
    ? buildImplicitRead(upstream, session.manifests)
    : undefined;

  let timer: unknown;
  let closed = false;

  const clearDebounce = (): void => {
    if (timer !== undefined) {
      clearTimer(timer);
      timer = undefined;
    }
  };

  const reportError = (error: unknown): void => {
    if (options.onError) {
      options.onError(error);
    } else {
      // stdout is reserved for MCP JSON-RPC frames; diagnostics go to stderr.
      console.error("Sikto proxy flush failed:", error);
    }
  };

  const scheduleDebounce = (): void => {
    if (closed || idleMs === 0) return;
    clearDebounce();
    timer = setTimer(() => {
      timer = undefined;
      if (closed || session.status === "OPEN") return;
      void session.flush().catch(reportError);
    }, idleMs);
  };

  const flushNow = async (): Promise<void> => {
    clearDebounce();
    if (session.status === "OPEN") return;
    await session.flush();
  };

  const server = new Server(SIKTO_PROXY_SERVER_INFO, {
    capabilities: { tools: {} },
  });

  server.setRequestHandler(ListToolsRequestSchema, async (request) => {
    const upstreamList = await upstream.listTools(request.params);
    if (looksLikeHedraToolList(upstreamList.tools)) {
      hedraUpstreamDetected = true;
    }
    const tools = upstreamList.tools.filter(
      (tool) => tool.name !== SIKTO_REQUEST_REVIEW_TOOL_NAME,
    );
    return {
      ...upstreamList,
      tools: [...tools, SIKTO_REQUEST_REVIEW_TOOL],
    };
  });

  server.setRequestHandler(CallToolRequestSchema, async (request) => {
    const toolName = request.params.name;
    const rawArgs = isRecord(request.params.arguments)
      ? { ...request.params.arguments }
      : {};

    if (toolName === SIKTO_REQUEST_REVIEW_TOOL_NAME) {
      const title =
        typeof rawArgs.title === "string" && rawArgs.title.length > 0
          ? rawArgs.title
          : undefined;
      const summary =
        typeof rawArgs.summary === "string" ? rawArgs.summary : undefined;
      try {
        clearDebounce();
        const snapshot = await session.flush({
          ...(title !== undefined ? { title } : {}),
          ...(summary !== undefined ? { summary } : {}),
        });
        return formatToolResult({
          status: "OPEN",
          changeSetId: snapshot.changeSetId,
          planHash: snapshot.planHash,
          title: snapshot.title,
          stepCount: snapshot.steps.length,
        });
      } catch (error) {
        return {
          isError: true,
          content: [{ type: "text", text: errorMessage(error) }],
        };
      }
    }

    if (isHedraPrefixedTool(toolName)) {
      hedraUpstreamDetected = true;
    }

    try {
      const resolved = resolveSiktoTool(toolName, rawArgs, session.manifests);
      if (resolved.failSafe) {
        if (isManifestReadAction(toolName)) {
          // The manifest marks this unbound tool's action as READ: pass it
          // through without staging it. It has no mcpToolBinding/resource
          // identity, so it is not recorded as a read-set snapshot.
          return (await upstream.callTool({
            name: toolName,
            arguments: rawArgs,
          })) as CallToolResult;
        }
        if (await shouldBlockUnboundTools()) {
          return {
            isError: true,
            content: [
              {
                type: "text",
                text: `Tool "${toolName}" is not bound by a connector manifest and is blocked by this proxy. Only manifest-bound actions and manifest READ tools may run.`,
              },
            ],
          };
        }
      }

      const outcome = await session.callTool(toolName, rawArgs, {
        invoke: async (name, args) =>
          upstream.callTool({ name, arguments: args }),
        parseValue: parseToolResult,
        formatValue: formatToolResult,
        ...(implicitRead ? { implicitRead } : {}),
      });
      if (outcome.outcome === "staged") {
        scheduleDebounce();
      }
      return outcome.result as CallToolResult;
    } catch (error) {
      return {
        isError: true,
        content: [{ type: "text", text: errorMessage(error) }],
      };
    }
  });

  return {
    server,
    session,
    flush: flushNow,
    close: async () => {
      closed = true;
      clearDebounce();
      await server.close();
    },
  };
}

/** Spawn and connect the upstream MCP server over real stdio. */
export async function connectUpstreamServer(
  config: UpstreamServerConfig,
): Promise<Client> {
  const transport = new StdioClientTransport({
    command: config.command,
    ...(config.args ? { args: config.args } : {}),
    ...(config.env ? { env: config.env } : {}),
    ...(config.cwd ? { cwd: config.cwd } : {}),
    stderr: "inherit",
  });
  const client = new Client({ name: "sikto-mcp-proxy", version: "0.0.0" });
  await client.connect(transport);
  return client;
}

export interface RunningStdioProxy {
  proxy: SiktoProxyHandle;
  upstream: Client;
  /** Resolves when the downstream stdio transport closes. */
  waitForClose(): Promise<void>;
  close(): Promise<void>;
}

/**
 * Run the full proxy: upstream over stdio child process, downstream over the
 * current process's stdio.
 */
export async function runStdioProxy(
  config: UpstreamServerConfig,
  options: SiktoMcpProxyOptions = {},
): Promise<RunningStdioProxy> {
  const upstream = await connectUpstreamServer(config);
  const proxy = createSiktoProxyServer(upstream, options);
  const transport = new StdioServerTransport();
  await proxy.server.connect(transport);

  let resolveClosed: () => void = () => {};
  const closed = new Promise<void>((resolve) => {
    resolveClosed = resolve;
  });
  const originalOnClose = transport.onclose;
  transport.onclose = () => {
    originalOnClose?.();
    resolveClosed();
  };
  const originalUpstreamClose = upstream.onclose;
  upstream.onclose = () => {
    originalUpstreamClose?.();
    resolveClosed();
  };

  return {
    proxy,
    upstream,
    waitForClose: () => closed,
    close: async () => {
      try {
        await proxy.close();
      } finally {
        await upstream.close().catch(() => undefined);
        resolveClosed();
      }
    },
  };
}
