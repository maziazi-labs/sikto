/**
 * Hedra LLM agent: plans a Hedra media campaign with Hedra's OpenAI-compatible
 * `POST /v3/chat/completions` endpoint and stages every tool call as one step
 * of a single Sikto Business PR.
 *
 * The agent never executes a generate action. Each valid tool call becomes a
 * `changeSets:stageStep` mutation; the PR still needs approval and the separate
 * `hedra:executeApproved` path before anything runs.
 *
 * Without an API key the same flow runs a deterministic scripted agent instead
 * and labels the result `Scripted agent`. The key is kept in this module's
 * local variables and the `Authorization` header only: it is never written to
 * Convex, included in a tool result, logged, or returned.
 */

import {
  evaluateAction,
  HEDRA_DEFAULT_MODELS,
  HEDRA_DEFAULT_QUALITY_BY_MEDIA,
  HEDRA_WALLET_STARTING_BALANCE_USD,
  hedraManifest,
  validateHedraToolArguments,
  type HedraAction,
  type HedraGenerateAction,
  type HedraMediaKind,
  type ReversibilityTier,
} from "@sikto/registry";
import { HEDRA_TOOL_DEFINITIONS } from "@sikto/registry/hedra";

import {
  convexStagingApi,
  DEFAULT_DEMO_SESSION_ID,
  DEMO_ORG_ID,
  readProductionField,
  type ConvexStagingApi,
} from "./agent-run";
import { HEDRA_DEMO_BRIEF } from "./open-hedra-case";

/** Confirmed against Hedra v3 chat catalog: `POST /v3/chat/completions`. */
export const HEDRA_CHAT_COMPLETIONS_URL =
  "https://api.hedra.com/v3/chat/completions";
/** First catalog chat model in Hedra's v3 docs; overridable with HEDRA_CHAT_MODEL. */
export const HEDRA_CHAT_MODEL = "glm-5.3";
export const HEDRA_AGENT_MAX_TOOL_CALLS = 8;
export const HEDRA_AGENT_MAX_DURATION_MS = 30_000;
export const HEDRA_SCRIPTED_LABEL = "Scripted agent";
export const HEDRA_LIVE_LABEL = "Hedra LLM";
export const HEDRA_LLM_LABEL = HEDRA_LIVE_LABEL;
export const HEDRA_AGENT_ID = "agent_hedra";

/**
 * Simulated Hedra API wallet read by a keyless campaign. A run with the
 * visitor's own key uses the live estimate instead and never saves this
 * snapshot, so the simulated wallet is never compared with it.
 */
export const HEDRA_SIMULATED_WALLET = {
  connector: "hedra",
  resourceType: "wallet",
  resourceId: "hedra_wallet",
  watchedFields: ["wallet.balanceUsd"],
  balanceUsd: HEDRA_WALLET_STARTING_BALANCE_USD,
} as const;

/** All generate actions (and the manifest's estimate action) are resolvable. */
const ACTION_ALIASES: ReadonlyMap<string, HedraAction> = (() => {
  const map = new Map<string, HedraAction>();
  const add = (alias: string, action: HedraAction) => {
    const key = alias.trim().toLowerCase();
    if (key.length > 0 && !map.has(key)) map.set(key, action);
  };
  for (const action of Object.keys(hedraManifest.actions) as HedraAction[]) {
    add(action, action);
    add(action.replace(/\./g, "_"), action);
    add(action.replace(/\./g, "-"), action);
    const parts = action.split(".");
    if (parts.length >= 2) {
      const tail = parts.slice(-2);
      add(tail.join("_"), action);
      add(tail.join("."), action);
      add(tail.join("-"), action);
      add(`${tail[0]}_${tail[1]}`, action);
    }
    for (const [toolName, binding] of Object.entries(
      hedraManifest.mcpToolBindings,
    )) {
      if (binding.canonicalAction === action) add(toolName, action);
    }
  }
  return map;
})();

export function resolveHedraToolAction(toolName: string): HedraAction | undefined {
  return ACTION_ALIASES.get(toolName.trim().toLowerCase());
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/** Remove the key and its id/secret segments from any surfaced error text. */
export function redactHedraApiKey(text: string, apiKey: string): string {
  let output = text;
  const key = apiKey.trim();
  if (key.length === 0) return output;
  output = output.split(key).join("[redacted]");
  const segments = key
    .split(":")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const segment of segments) {
    output = output.split(segment).join("[redacted]");
  }
  return output;
}

export class HedraAgentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "HedraAgentError";
  }
}

export interface RunHedraAgentInput {
  demoSessionId: string;
  brief: string;
  /** The visitor's Hedra key. Omitted/blank runs the scripted agent. */
  apiKey?: string;
}

export interface HedraAgentRunOptions {
  /** Injected for offline tests; defaults to the global `fetch`. */
  fetch?: typeof fetch;
  /** Injected Convex staging API; otherwise built from CONVEX_URL. */
  api?: ConvexStagingApi;
  now?: () => number;
  env?: Record<string, string | undefined>;
  chatModel?: string;
  maxToolCalls?: number;
  maxDurationMs?: number;
}

export interface StagedHedraToolCall {
  /** 1-based order in the change set. */
  index: number;
  stepKey: string;
  toolName: string;
  action: HedraAction;
  /** JSON object passed to the tool; `any` satisfies TanStack's serializer type. */
  // eslint-disable-next-line @typescript-eslint/no-explicit-any
  args: Record<string, any>;
  reversibilityTier: ReversibilityTier;
  staged: boolean;
  status: "STAGED" | "PLANNED" | "REJECTED";
  error?: string;
}

export interface RunHedraAgentResult {
  mode: "hedra" | "scripted";
  label: typeof HEDRA_SCRIPTED_LABEL | typeof HEDRA_LIVE_LABEL;
  agentLabel: typeof HEDRA_SCRIPTED_LABEL | typeof HEDRA_LIVE_LABEL;
  model: string | null;
  brief: string;
  durationMs: number;
  toolCalls: StagedHedraToolCall[];
  steps: StagedHedraToolCall[];
  stepKeys: string[];
  toolCallCount: number;
  stagedSteps: number;
  /** Always zero: this agent only stages tool calls. */
  executedSteps: 0;
  hitToolCallLimit: boolean;
  hitTimeout: boolean;
  staged: boolean;
  changeSetId?: string;
  planHash?: string;
  pushSkippedReason?: string;
  finalMessage?: string;
}

interface OpenAiToolCall {
  id?: string;
  type?: string;
  function?: {
    name?: string;
    arguments?: string | Record<string, unknown>;
  };
}

interface OpenAiMessage {
  role?: string;
  content?: string | null;
  tool_calls?: OpenAiToolCall[];
}

interface OpenAiChatCompletion {
  choices?: Array<{
    message?: OpenAiMessage;
    finish_reason?: string;
  }>;
  error?: { code?: string; message?: string; type?: string };
}

type ChatMessage =
  | { role: "system"; content: string }
  | { role: "user"; content: string }
  | {
      role: "assistant";
      content: string | null;
      tool_calls: OpenAiToolCall[];
    }
  | { role: "tool"; tool_call_id: string; content: string };

export const HEDRA_AGENT_SYSTEM_PROMPT =
  "You plan a Hedra media campaign by calling the Hedra tools. Every tool call is " +
  "staged into one Sikto Business PR and is NOT executed, so never claim an asset " +
  "was generated. Call the generate tools you need (video, image, audio), then " +
  "stop with a short plan summary.";

function parseArguments(raw: unknown): Record<string, unknown> | undefined {
  if (isRecord(raw)) return raw;
  if (typeof raw !== "string" || raw.trim().length === 0) return {};
  try {
    const parsed: unknown = JSON.parse(raw);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function normalizeArgs(raw: Record<string, unknown>): Record<string, unknown> {
  const args = { ...raw };
  if (args.duration === undefined && typeof args.duration_ms === "number") {
    args.duration = args.duration_ms;
  }
  delete args.duration_ms;
  if (args.prompt === undefined && typeof args.text === "string") {
    args.prompt = args.text;
  }
  delete args.text;
  return args;
}

function mediaForAction(action: HedraAction): HedraMediaKind | undefined {
  if (action === "hedra.video.generate") return "video";
  if (action === "hedra.image.generate") return "image";
  if (action === "hedra.audio.generate") return "audio";
  return undefined;
}

function buildToolCall(
  index: number,
  toolName: string,
  action: HedraAction,
  args: Record<string, unknown>,
): StagedHedraToolCall {
  const evaluation = evaluateAction({ manifest: hedraManifest, action, args });
  return {
    index,
    stepKey: `step_${index}`,
    toolName,
    action,
    args,
    reversibilityTier: evaluation.reversibilityTier,
    staged: false,
    status: "PLANNED",
  };
}

/** What the scripted agent asks for in the demo campaign. */
const DEMO_PROMPTS = {
  video:
    "A can of cold brew opens on a sunny kitchen counter. Ice falls into a glass and the coffee pours over it in slow motion.",
  image:
    "A tall glass of cold brew with ice on a pale stone counter, morning light, room for a headline on the left.",
  audio:
    "Cold brew, ready when you are. Steeped for eighteen hours, smooth to the last sip. Find it in the fridge aisle this week.",
} as const;

/** Deterministic no-key campaign: one video, one image, one voice-over. */
function scriptedToolCalls(
  brief: string,
  videoQuality: string = HEDRA_DEFAULT_QUALITY_BY_MEDIA.video,
): StagedHedraToolCall[] {
  const summary = brief.trim() || "Hedra campaign";
  const prompts =
    summary === HEDRA_DEMO_BRIEF
      ? DEMO_PROMPTS
      : { video: summary, image: summary, audio: summary };
  const specs: Array<{
    action: HedraGenerateAction;
    toolName: string;
    args: Record<string, unknown>;
  }> = [
    {
      action: "hedra.video.generate",
      toolName: "hedra_video_generate",
      args: {
        model: HEDRA_DEFAULT_MODELS.video,
        quality: videoQuality,
        duration: 4000,
        count: 1,
        prompt: prompts.video,
      },
    },
    {
      action: "hedra.image.generate",
      toolName: "hedra_image_generate",
      args: {
        model: HEDRA_DEFAULT_MODELS.image,
        quality: HEDRA_DEFAULT_QUALITY_BY_MEDIA.image,
        count: 1,
        prompt: prompts.image,
      },
    },
    {
      action: "hedra.audio.generate",
      toolName: "hedra_audio_generate",
      args: {
        model: HEDRA_DEFAULT_MODELS.audio,
        quality: HEDRA_DEFAULT_QUALITY_BY_MEDIA.audio,
        duration: 15000,
        count: 1,
        prompt: prompts.audio,
      },
    },
  ];
  return specs.map((spec, index) =>
    buildToolCall(index + 1, spec.toolName, spec.action, spec.args),
  );
}

/** Simulated cost of the plan, from the same prices the reviewer sees. */
function planCostUsd(calls: readonly StagedHedraToolCall[]): number {
  return calls.reduce(
    (total, call) =>
      total +
      (evaluateAction({
        manifest: hedraManifest,
        action: call.action,
        args: call.args,
      }).blastRadius.estimatedCostUsd ?? 0),
    0,
  );
}

function readJsonSafely(response: Response): Promise<unknown> {
  try {
    return Promise.resolve(response.json());
  } catch {
    return Promise.resolve(undefined);
  }
}

async function requestCompletion(input: {
  fetchImpl: typeof fetch;
  apiKey: string;
  model: string;
  messages: ChatMessage[];
  signal: AbortSignal;
}): Promise<OpenAiMessage> {
  const response = await input.fetchImpl(HEDRA_CHAT_COMPLETIONS_URL, {
    method: "POST",
    headers: {
      Authorization: `Key ${input.apiKey}`,
      "Content-Type": "application/json",
      Accept: "application/json",
    },
    body: JSON.stringify({
      model: input.model,
      messages: input.messages,
      tools: HEDRA_TOOL_DEFINITIONS,
      tool_choice: "auto",
    }),
    signal: input.signal,
  });
  const parsed = await readJsonSafely(response);
  if (!response.ok) {
    const envelope =
      isRecord(parsed) && isRecord(parsed.error)
        ? (parsed.error as { code?: unknown; message?: unknown })
        : undefined;
    const code =
      typeof envelope?.code === "string" ? ` ${envelope.code}` : "";
    const message =
      typeof envelope?.message === "string" && envelope.message.length > 0
        ? envelope.message
        : "request failed";
    throw new HedraAgentError(
      `Hedra chat completion failed with HTTP ${response.status}${code}: ${message}`,
    );
  }
  const completion = parsed as OpenAiChatCompletion | undefined;
  const message = completion?.choices?.[0]?.message;
  if (!message || typeof message !== "object") {
    throw new HedraAgentError("Hedra returned an unexpected chat completion.");
  }
  return message;
}

function highestTier(steps: readonly StagedHedraToolCall[]): ReversibilityTier {
  if (steps.some((step) => step.reversibilityTier === "IRREVERSIBLE_OUTBOX")) {
    return "IRREVERSIBLE_OUTBOX";
  }
  if (steps.some((step) => step.reversibilityTier === "NATIVE_DRAFT")) {
    return "NATIVE_DRAFT";
  }
  return "REVERSIBLE";
}

function agentTitle(label: string, brief: string): string {
  const summary = brief.trim().slice(0, 120) || "Hedra campaign";
  return `${label}: ${summary}`;
}

/**
 * Run the Hedra agent (or its deterministic scripted fallback) and stage all
 * planned tool calls on one Business PR.
 *
 * `options` is optional so production can call `runHedraAgent({ demoSessionId,
 * brief, apiKey })` directly with env-based Convex; tests can inject `fetch`,
 * `api`, `now`, and the loop caps.
 */
export async function runHedraAgent(
  input: RunHedraAgentInput,
  options: HedraAgentRunOptions = {},
): Promise<RunHedraAgentResult> {
  const now = options.now ?? (() => Date.now());
  const startedAt = now();
  const env = options.env ?? process.env;
  const demoSessionId =
    input.demoSessionId?.trim() || DEFAULT_DEMO_SESSION_ID;
  const brief = typeof input.brief === "string" ? input.brief.trim() : "";
  const apiKey = typeof input.apiKey === "string" ? input.apiKey.trim() : "";
  const maxToolCalls =
    options.maxToolCalls !== undefined && options.maxToolCalls > 0
      ? Math.floor(options.maxToolCalls)
      : HEDRA_AGENT_MAX_TOOL_CALLS;
  const maxDurationMs =
    options.maxDurationMs !== undefined && options.maxDurationMs > 0
      ? Math.floor(options.maxDurationMs)
      : HEDRA_AGENT_MAX_DURATION_MS;
  const liveModel =
    options.chatModel?.trim() ||
    env.HEDRA_CHAT_MODEL?.trim() ||
    HEDRA_CHAT_MODEL;

  const staging =
    options.api ??
    (() => {
      const convexUrl = env.CONVEX_URL?.trim() || env.VITE_CONVEX_URL?.trim();
      return convexUrl ? convexStagingApi(convexUrl) : undefined;
    })();
  const balance = apiKey
    ? undefined
    : await readProductionField(
        staging,
        demoSessionId,
        HEDRA_SIMULATED_WALLET.resourceId,
        "wallet.balanceUsd",
      );
  const walletBalanceUsd =
    typeof balance === "number" ? balance : HEDRA_SIMULATED_WALLET.balanceUsd;

  let planned: StagedHedraToolCall[] = [];
  let mode: "hedra" | "scripted" = apiKey ? "hedra" : "scripted";
  let hitToolCallLimit = false;
  let hitTimeout = false;
  let finalMessage: string | undefined;

  if (mode === "scripted") {
    planned = scriptedToolCalls(brief);
    // A plan the wallet cannot pay for gets the cheaper video tier.
    if (planCostUsd(planned) > walletBalanceUsd) {
      planned = scriptedToolCalls(brief, "fast");
    }
    if (planned.length > maxToolCalls) {
      planned = planned.slice(0, maxToolCalls);
      hitToolCallLimit = true;
    }
  } else {
    const fetchImpl = options.fetch ?? globalThis.fetch;
    if (typeof fetchImpl !== "function") {
      throw new HedraAgentError("No fetch implementation is available.");
    }
    const messages: ChatMessage[] = [
      { role: "system", content: HEDRA_AGENT_SYSTEM_PROMPT },
      { role: "user", content: brief || "Plan a short Hedra media campaign." },
    ];
    const seenToolCallIds = new Set<string>();
    const seenBatchSignatures = new Set<string>();
    let iteration = 0;
    let processedToolCalls = 0;

    while (processedToolCalls < maxToolCalls) {
      if (now() - startedAt >= maxDurationMs) {
        hitTimeout = true;
        break;
      }
      iteration += 1;
      const remainingMs = Math.max(1, maxDurationMs - (now() - startedAt));
      const controller = new AbortController();
      let timer: ReturnType<typeof setTimeout> | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new HedraAgentError("Hedra agent timed out."));
        }, remainingMs);
      });
      let message: OpenAiMessage;
      try {
        message = await Promise.race([
          requestCompletion({
            fetchImpl,
            apiKey,
            model: liveModel,
            messages,
            signal: controller.signal,
          }),
          timeout,
        ]);
      } catch (error) {
        if (controller.signal.aborted) {
          hitTimeout = true;
          break;
        }
        throw new HedraAgentError(
          redactHedraApiKey(errorMessage(error), apiKey),
        );
      } finally {
        if (timer !== undefined) clearTimeout(timer);
      }

      const responseToolCalls = Array.isArray(message.tool_calls)
        ? message.tool_calls.filter(
            (call): call is OpenAiToolCall =>
              call !== null && typeof call === "object" && !Array.isArray(call),
          )
        : [];
      if (responseToolCalls.length === 0) {
        finalMessage =
          typeof message.content === "string"
            ? redactHedraApiKey(message.content, apiKey)
            : undefined;
        break;
      }

      messages.push({
        role: "assistant",
        content: typeof message.content === "string" ? message.content : null,
        tool_calls: responseToolCalls,
      });

      const batchSignature = responseToolCalls
        .map((call) => {
          const rawArgs =
            typeof call.function?.arguments === "string"
              ? call.function.arguments
              : JSON.stringify(call.function?.arguments ?? null);
          return `${call.id ?? ""}:${call.function?.name ?? ""}:${rawArgs}`;
        })
        .join("|");
      if (seenBatchSignatures.has(batchSignature)) {
        // The model repeated the exact same batch; stop instead of staging
        // duplicate steps forever.
        break;
      }
      seenBatchSignatures.add(batchSignature);

      let handledInBatch = 0;
      for (const [callIndex, call] of responseToolCalls.entries()) {
        if (processedToolCalls >= maxToolCalls) {
          hitToolCallLimit = true;
          break;
        }
        processedToolCalls += 1;
        handledInBatch += 1;
        if (now() - startedAt >= maxDurationMs) {
          hitTimeout = true;
          break;
        }
        const callId =
          typeof call.id === "string" && call.id.length > 0
            ? call.id
            : `call_${iteration}_${callIndex + 1}`;
        if (seenToolCallIds.has(callId)) {
          messages.push({
            role: "tool",
            tool_call_id: callId,
            content: JSON.stringify({
              staged: false,
              error: "Duplicate tool call id skipped.",
            }),
          });
          continue;
        }
        seenToolCallIds.add(callId);

        const toolName =
          typeof call.function?.name === "string"
            ? call.function.name.trim()
            : "";
        const action = resolveHedraToolAction(toolName);
        if (!action) {
          messages.push({
            role: "tool",
            tool_call_id: callId,
            content: JSON.stringify({
              staged: false,
              error: `Unknown Hedra tool: ${toolName || "(empty)"}`,
            }),
          });
          continue;
        }
        const parsedArgs = parseArguments(call.function?.arguments);
        if (!parsedArgs) {
          messages.push({
            role: "tool",
            tool_call_id: callId,
            content: JSON.stringify({
              staged: false,
              error: "Tool arguments must be a JSON object.",
            }),
          });
          continue;
        }
        const args = normalizeArgs(parsedArgs);
        const validation = validateHedraToolArguments(action, args);
        if (!validation.ok) {
          messages.push({
            role: "tool",
            tool_call_id: callId,
            content: JSON.stringify({
              staged: false,
              error: validation.error,
            }),
          });
          continue;
        }
        const index = planned.length + 1;
        const stagedCall = buildToolCall(index, toolName, action, args);
        planned.push(stagedCall);
        messages.push({
          role: "tool",
          tool_call_id: callId,
          content: JSON.stringify({
            staged: true,
            status: "STAGED",
            stepKey: stagedCall.stepKey,
            action,
            note: "Staged in the Sikto Business PR; not executed.",
          }),
        });
      }

      if (hitToolCallLimit) break;
      if (hitTimeout) break;
      if (handledInBatch === 0) break;
      if (now() - startedAt >= maxDurationMs) {
        hitTimeout = true;
        break;
      }
    }
    if (processedToolCalls >= maxToolCalls) hitToolCallLimit = true;
  }

  const label = mode === "hedra" ? HEDRA_LIVE_LABEL : HEDRA_SCRIPTED_LABEL;
  const resultBase: Omit<
    RunHedraAgentResult,
    "staged" | "stagedSteps" | "changeSetId" | "planHash" | "pushSkippedReason"
  > = {
    mode,
    label,
    agentLabel: label,
    model: mode === "hedra" ? liveModel : null,
    brief,
    durationMs: now() - startedAt,
    toolCalls: planned,
    steps: planned,
    stepKeys: planned.map((step) => step.stepKey),
    toolCallCount: planned.length,
    executedSteps: 0,
    hitToolCallLimit,
    hitTimeout,
    ...(finalMessage !== undefined ? { finalMessage } : {}),
  };

  if (planned.length === 0) {
    return {
      ...resultBase,
      staged: false,
      stagedSteps: 0,
      pushSkippedReason: hitTimeout
        ? "The Hedra agent timed out before proposing tool calls."
        : "The Hedra model proposed no tool calls.",
    };
  }
  if (!staging) {
    return {
      ...resultBase,
      staged: false,
      stagedSteps: 0,
      pushSkippedReason:
        "CONVEX_URL is not set; the plan was staged in memory only.",
    };
  }

  const changeSetId = await staging.createDraft({
    orgId: DEMO_ORG_ID,
    targetEnvironment: "sandbox",
    title: agentTitle(label, brief),
    agentId: HEDRA_AGENT_ID,
    sessionId: demoSessionId,
    planHash: "initial",
    highestTier: highestTier(planned),
    demoSessionId,
  });

  for (const step of planned) {
    const evaluation = evaluateAction({
      manifest: hedraManifest,
      action: step.action,
      args: step.args,
    });
    const media = mediaForAction(step.action) ?? "generation";
    await staging.stageStep({
      changeSetId,
      stepKey: step.stepKey,
      connector: "hedra",
      manifestVersion: hedraManifest.version,
      action: step.action,
      reversibilityTier: step.reversibilityTier,
      symbolicHandle: `staged://hedra/${media}/${step.stepKey}`,
      argsJson: JSON.stringify(step.args),
      beforeSnapshotJson: JSON.stringify({}),
      semanticDiffJson: JSON.stringify(evaluation.diff),
      dependsOnStepKeys: [],
      orderIndex: step.index,
      demoSessionId,
    });
    step.staged = true;
    step.status = "STAGED";
  }

  if (mode === "scripted") {
    await staging.saveReadSnapshot({
      changeSetId,
      connector: HEDRA_SIMULATED_WALLET.connector,
      resourceType: HEDRA_SIMULATED_WALLET.resourceType,
      resourceId: HEDRA_SIMULATED_WALLET.resourceId,
      watchedFields: [...HEDRA_SIMULATED_WALLET.watchedFields],
      record: {
        wallet: { balanceUsd: walletBalanceUsd },
      },
      demoSessionId,
    });
  }

  const opened = await staging.finalizeDraftToOpen({
    changeSetId,
    demoSessionId,
  });
  return {
    ...resultBase,
    staged: true,
    stagedSteps: planned.length,
    changeSetId,
    planHash: opened.planHash,
  };
}
