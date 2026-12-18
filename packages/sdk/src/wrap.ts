/**
 * `siktoWrap(tools, opts)` — CoW staging wrapper for Vercel AI SDK and custom
 * TypeScript agents.
 *
 * Tool names are resolved through the same registry `mcpToolBindings` as the
 * MCP proxy. READ tools pass through to the wrapped implementation (with CoW
 * read-after-write served from the overlay); WRITE tools and unregistered
 * fail-safe tools are staged and return a symbolic handle without invoking
 * the original implementation. A 5 second idle debounce flushes the staged
 * session, and callers may pass `onFlush` or inject a session for manual
 * `flush()` control.
 */

import {
  createSiktoSession,
  type SiktoSessionOptions,
  type SiktoStagingSession,
} from "./session.js";

export const DEFAULT_SIKTO_IDLE_MS = 5000;

export type SiktoToolExecute = (
  input: unknown,
  options?: unknown,
) => unknown | Promise<unknown>;

export interface SiktoToolObject {
  description?: string;
  inputSchema?: unknown;
  parameters?: unknown;
  execute?: SiktoToolExecute;
  [key: string]: unknown;
}

export type SiktoTool = SiktoToolExecute | SiktoToolObject;
export type SiktoToolMap = Record<string, SiktoTool>;

export interface SiktoWrapOptions extends SiktoSessionOptions {
  /**
   * Idle debounce after the last staged write before the session flushes.
   * Set to `0` to disable the automatic flush (use a session and call
   * `flush()` yourself). Defaults to 5000 ms.
   */
  idleMs?: number;
  /** Injected timer functions for deterministic tests. */
  setTimer?: (callback: () => void, ms: number) => unknown;
  clearTimer?: (handle: unknown) => void;
  /** Called when the automatic idle flush fails. */
  onError?: (error: unknown) => void;
  /** Reuse an existing staging session instead of creating one. */
  session?: SiktoStagingSession;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Wrap every tool in `tools` with Sikto's speculative CoW staging semantics.
 *
 * The returned map has the same keys and tool metadata; only `execute` (or a
 * function tool itself) is replaced with the intercepting implementation.
 */
export function siktoWrap<T extends SiktoToolMap>(
  tools: T,
  opts: SiktoWrapOptions = {},
): T {
  const idleMs = Math.max(0, opts.idleMs ?? DEFAULT_SIKTO_IDLE_MS);
  const setTimer =
    opts.setTimer ??
    ((callback: () => void, ms: number): unknown => {
      const timer = setTimeout(callback, ms);
      if (typeof (timer as { unref?: () => void }).unref === "function") {
        (timer as { unref: () => void }).unref();
      }
      return timer;
    });
  const clearTimer =
    opts.clearTimer ??
    ((handle: unknown): void => {
      clearTimeout(handle as ReturnType<typeof setTimeout>);
    });

  const session =
    opts.session ??
    createSiktoSession({
      ...(opts.manifests ? { manifests: opts.manifests } : {}),
      ...(opts.orgId ? { orgId: opts.orgId } : {}),
      ...(opts.changeSetId ? { changeSetId: opts.changeSetId } : {}),
      ...(opts.title ? { title: opts.title } : {}),
      ...(opts.summary ? { summary: opts.summary } : {}),
      ...(opts.agentId ? { agentId: opts.agentId } : {}),
      ...(opts.sessionId ? { sessionId: opts.sessionId } : {}),
      ...(opts.targetEnvironment
        ? { targetEnvironment: opts.targetEnvironment }
        : {}),
      ...(opts.now ? { now: opts.now } : {}),
      ...(opts.generateStagedId
        ? { generateStagedId: opts.generateStagedId }
        : {}),
      ...(opts.onFlush ? { onFlush: opts.onFlush } : {}),
    });

  let timerHandle: unknown;

  const scheduleIdleFlush = () => {
    if (idleMs === 0) return;
    if (timerHandle !== undefined) {
      clearTimer(timerHandle);
      timerHandle = undefined;
    }
    timerHandle = setTimer(() => {
      timerHandle = undefined;
      if (session.status === "OPEN") return;
      void session.flush().catch((error: unknown) => {
        if (opts.onError) {
          opts.onError(error);
        } else {
          console.error("Sikto idle flush failed:", error);
        }
      });
    }, idleMs);
  };

  const invoke = (toolName: string, tool: SiktoTool) => {
    return async (input: unknown, callOptions?: unknown): Promise<unknown> => {
      const originalExecute =
        typeof tool === "function"
          ? tool
          : isRecord(tool) && typeof tool.execute === "function"
            ? tool.execute
            : undefined;
      const rawArgs = isRecord(input) ? input : {};
      const outcome = await session.callTool(toolName, rawArgs, {
        invoke: async (name, args) => {
          if (!originalExecute) {
            throw new Error(
              `Sikto tool "${name}" is a read tool but has no execute function.`,
            );
          }
          return originalExecute.call(tool, isRecord(input) ? input : args, callOptions);
        },
      });
      if (outcome.outcome === "staged") {
        // Reset the idle debounce after every staged write.
        scheduleIdleFlush();
      }
      return outcome.result;
    };
  };

  const wrapped: Record<string, SiktoTool> = {};
  for (const [toolName, tool] of Object.entries(tools)) {
    if (typeof tool === "function") {
      const execute = invoke(toolName, tool);
      const wrappedFunction = Object.assign(
        function siktoWrappedTool(input: unknown, callOptions?: unknown) {
          return execute(input, callOptions);
        },
        tool,
      ) as SiktoToolExecute;
      wrapped[toolName] = wrappedFunction;
    } else if (isRecord(tool) && typeof tool.execute === "function") {
      wrapped[toolName] = {
        ...tool,
        execute: invoke(toolName, tool),
      };
    } else {
      wrapped[toolName] = tool;
    }
  }
  return wrapped as T;
}
