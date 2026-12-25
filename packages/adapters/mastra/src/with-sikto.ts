/**
 * `withSikto(agent, options)`: one line that puts a Mastra agent behind Sikto's
 * Copy-on-Write staging proxy.
 *
 * Every tool of the agent is wrapped with `siktoWrap` from `@sikto/sdk`, so
 * reads pass through (and are served from the overlay after a staged write) and
 * writes are staged into a symbolic change set instead of reaching the SaaS.
 * Each `generate()` or `stream()` call gets its own staging session, so one run
 * produces one Business PR. The session flushes when the run finishes
 * successfully. A run that fails flushes nothing: a half-finished plan must not
 * reach the reviewer as if it were complete.
 *
 * The run is tied to its tools through Mastra's `requestContext`, which Mastra
 * hands to every tool call of the run. That keeps concurrent runs on one agent
 * from sharing a session, and it survives streaming, where the tool calls run
 * after `stream()` has already returned.
 */

import { RequestContext } from "@mastra/core/request-context";
import {
  createSiktoSession,
  siktoWrap,
  type SiktoSessionOptions,
  type SiktoStagingSession,
  type SiktoToolMap,
  type StagedChangeSet,
} from "@sikto/sdk";

/** The `requestContext` key that carries the id of the current Sikto run. */
export const SIKTO_RUN_CONTEXT_KEY = "sikto.runId";

/**
 * How long a run may stay open. A stream that nobody reads or cancels never
 * calls `onFinish` or `onAbort`, so this timer is what frees its session.
 */
export const DEFAULT_RUN_TTL_MS = 10 * 60 * 1000;

export interface WithSiktoOptions
  extends Omit<SiktoSessionOptions, "onFlush"> {
  /** Drop a run that has not finished after this long. Default 10 minutes. */
  runTtlMs?: number;
  /** Called once per run with the change set the run staged. */
  onFlush?: (changeSet: StagedChangeSet) => void | Promise<void>;
  /** Called when flushing a finished run fails. Defaults to `console.error`. */
  onError?: (error: unknown) => void;
}

/** The part of a Mastra `Agent` that `withSikto` relies on. */
export interface MastraAgentLike {
  listTools(): Promise<Record<string, unknown>>;
  /** Mastra marks this `@internal`; it is the only way to swap tools in place. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  __setTools?(tools: any): void;
  generate: (...args: never[]) => Promise<unknown>;
  stream: (...args: never[]) => Promise<unknown>;
}

/**
 * Per-run overrides, passed as the `sikto` key of the options of `generate()`
 * or `stream()`. They apply to that one run and are not forwarded to Mastra.
 */
export interface SiktoRunOptions {
  title?: string;
  summary?: string;
  sessionId?: string;
  changeSetId?: string;
  /** Called with the change set of this run, in addition to the agent's `onFlush`. */
  onFlush?: (changeSet: StagedChangeSet) => void | Promise<void>;
}

export interface SiktoRun {
  readonly runId: string;
  readonly session: SiktoStagingSession;
  /** The change set this run flushed, once it has flushed. */
  readonly changeSet?: StagedChangeSet | undefined;
}

/** The result of `generate()` carries the change set the run staged. */
export interface SiktoRunResult {
  /** Absent when the run staged nothing or failed to flush. */
  changeSet?: StagedChangeSet;
}

export type SiktoAgent<T extends MastraAgentLike> = T;

interface ToolLike {
  execute?: (input: unknown, context?: unknown) => unknown;
}

interface RunCallbacks {
  sikto?: SiktoRunOptions;
  onFinish?: (event: unknown) => unknown;
  onError?: (event: unknown) => unknown;
  onAbort?: (event: unknown) => unknown;
  requestContext?: RequestContext;
  [key: string]: unknown;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null;
}

/** Clone a tool, keeping its prototype and non-enumerable members. */
function cloneTool(tool: object, execute: unknown): object {
  const clone = Object.create(
    Object.getPrototypeOf(tool) as object | null,
    Object.getOwnPropertyDescriptors(tool),
  ) as Record<string, unknown>;
  Object.defineProperty(clone, "execute", {
    value: execute,
    writable: true,
    configurable: true,
    enumerable: true,
  });
  return clone;
}

function readRunId(context: unknown): string | undefined {
  if (!isRecord(context)) return undefined;
  const requestContext = context.requestContext;
  if (!isRecord(requestContext)) return undefined;
  const get = requestContext.get;
  if (typeof get !== "function") return undefined;
  const value: unknown = get.call(requestContext, SIKTO_RUN_CONTEXT_KEY);
  return typeof value === "string" ? value : undefined;
}

let runCounter = 0;

/**
 * Put `agent` behind Sikto's CoW staging proxy and return the same agent.
 *
 * Tools are read once, here. A tool set that Mastra resolves per request is
 * not supported; pass the tools to the agent directly.
 */
export async function withSikto<T extends MastraAgentLike>(
  agent: T,
  options: WithSiktoOptions = {},
): Promise<SiktoAgent<T>> {
  if (typeof agent.__setTools !== "function") {
    throw new TypeError(
      "withSikto needs a @mastra/core Agent with __setTools (@mastra/core >=1.16).",
    );
  }
  const original = (await agent.listTools()) as SiktoToolMap &
    Record<string, ToolLike>;
  const runs = new Map<string, SiktoRun>();
  const wrappedByRun = new Map<string, Map<string, (input: unknown, context?: unknown) => unknown>>();
  const reportError =
    options.onError ??
    ((error: unknown) => {
      console.error("Sikto flush failed:", error);
    });

  const {
    onFlush: _onFlush,
    onError: _onError,
    runTtlMs: _runTtlMs,
    ...sessionOptions
  } = options;
  void _onFlush;
  void _onError;
  void _runTtlMs;

  const wrapForRun = (run: SiktoRun, toolName: string) => {
    let byName = wrappedByRun.get(run.runId);
    if (!byName) {
      byName = new Map();
      wrappedByRun.set(run.runId, byName);
    }
    let wrapped = byName.get(toolName);
    if (!wrapped) {
      const source = original[toolName] as ToolLike;
      const map = siktoWrap(
        { [toolName]: source as SiktoToolMap[string] },
        { session: run.session, idleMs: 0 },
      );
      wrapped = (map[toolName] as ToolLike).execute as (
        input: unknown,
        context?: unknown,
      ) => unknown;
      byName.set(toolName, wrapped);
    }
    return wrapped;
  };

  const wrappedTools: Record<string, unknown> = {};
  for (const [toolName, tool] of Object.entries(original)) {
    if (!isRecord(tool) || typeof tool.execute !== "function") {
      wrappedTools[toolName] = tool;
      continue;
    }
    const sourceExecute = tool.execute;
    wrappedTools[toolName] = cloneTool(tool, async (input: unknown, context?: unknown) => {
      const runId = readRunId(context);
      const run = runId === undefined ? undefined : runs.get(runId);
      if (!run) {
        // Called outside withSikto's generate/stream: never run a write unstaged.
        throw new Error(
          `Sikto: tool "${toolName}" was called outside a withSikto run. Use agent.generate() or agent.stream().`,
        );
      }
      return wrapForRun(run, toolName)(input, context);
    });
    void sourceExecute;
  }
  agent.__setTools(wrappedTools);

  const openRun = (callOptions: RunCallbacks | undefined) => {
    runCounter += 1;
    const runId = `sikto-run-${runCounter}`;
    const perRun = callOptions?.sikto ?? {};
    const { onFlush: runOnFlush, ...runSession } = perRun;
    let flushedChangeSet: StagedChangeSet | undefined;
    const session = createSiktoSession({
      ...sessionOptions,
      ...runSession,
      onFlush: async (changeSet) => {
        flushedChangeSet = changeSet;
        await options.onFlush?.(changeSet);
        await runOnFlush?.(changeSet);
      },
    });
    const run: SiktoRun = {
      runId,
      session,
      get changeSet() {
        return flushedChangeSet;
      },
    };
    runs.set(runId, run);
    const timer = setTimeout(() => closeRun(run), options.runTtlMs ?? DEFAULT_RUN_TTL_MS);
    if (typeof timer.unref === "function") timer.unref();
    expiry.set(runId, timer);
    const requestContext = callOptions?.requestContext ?? new RequestContext();
    requestContext.set(SIKTO_RUN_CONTEXT_KEY, runId);
    return { run, requestContext };
  };

  const expiry = new Map<string, ReturnType<typeof setTimeout>>();
  const closeRun = (run: SiktoRun) => {
    runs.delete(run.runId);
    wrappedByRun.delete(run.runId);
    const timer = expiry.get(run.runId);
    if (timer !== undefined) clearTimeout(timer);
    expiry.delete(run.runId);
  };

  const finishRun = async (run: SiktoRun, succeeded: boolean) => {
    try {
      if (succeeded && run.session.getSnapshot().steps.length > 0) {
        await run.session.flush();
      }
    } catch (error) {
      reportError(error);
    } finally {
      closeRun(run);
    }
  };

  const generate = agent.generate as unknown as (
    messages: unknown,
    callOptions?: RunCallbacks,
  ) => Promise<unknown>;
  const stream = agent.stream as unknown as (
    messages: unknown,
    callOptions?: RunCallbacks,
  ) => Promise<unknown>;

  const patched = agent as unknown as Record<string, unknown>;
  patched.generate = async function siktoGenerate(
    messages: unknown,
    callOptions?: RunCallbacks,
  ): Promise<unknown> {
    const { run, requestContext } = openRun(callOptions);
    const { sikto: _sikto, ...forwarded } = callOptions ?? {};
    void _sikto;
    try {
      const result = await generate.call(agent, messages, {
        ...forwarded,
        requestContext,
      });
      await finishRun(run, true);
      if (isRecord(result)) {
        (result as Record<string, unknown>).sikto = {
          ...(run.changeSet ? { changeSet: run.changeSet } : {}),
        } satisfies SiktoRunResult;
      }
      return result;
    } catch (error) {
      await finishRun(run, false);
      throw error;
    }
  };
  patched.stream = async function siktoStream(
    messages: unknown,
    callOptions?: RunCallbacks,
  ): Promise<unknown> {
    const { run, requestContext } = openRun(callOptions);
    let settled = false;
    const settle = async (succeeded: boolean) => {
      if (settled) return;
      settled = true;
      await finishRun(run, succeeded);
    };
    const { sikto: _sikto, ...forwarded } = callOptions ?? {};
    void _sikto;
    try {
      return await stream.call(agent, messages, {
        ...forwarded,
        requestContext,
        onFinish: async (event: unknown) => {
          try {
            await callOptions?.onFinish?.(event);
          } finally {
            await settle(true);
          }
        },
        onError: async (event: unknown) => {
          try {
            await callOptions?.onError?.(event);
          } finally {
            await settle(false);
          }
        },
        onAbort: async (event: unknown) => {
          try {
            await callOptions?.onAbort?.(event);
          } finally {
            await settle(false);
          }
        },
      });
    } catch (error) {
      await settle(false);
      throw error;
    }
  };
  return agent as SiktoAgent<T>;
}
