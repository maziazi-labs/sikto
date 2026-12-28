/**
 * The Billing Ops demo agent: handles the Double-Billing Incident through
 * Stripe, Linear and email tools, all behind `withSikto`.
 *
 * With an `openaiApiKey` it uses a real model. Without one it falls back to
 * the deterministic mock model, so local dev, CI and the public demo never
 * depend on quota.
 */

import { Agent } from "@mastra/core/agent";
import { Mastra } from "@mastra/core/mastra";
import { InMemoryStore } from "@mastra/core/storage";
import type { StagedChangeSet } from "@sikto/sdk";

import { createBillingOpsTools } from "./billing-tools.js";
import { ALREADY_REFUNDED, createBillingMockModel } from "./mock-model.js";
import { createSiktoObservability } from "./observability.js";
import {
  withSikto,
  type SiktoAgent,
  type SiktoRunOptions,
  type SiktoRunResult,
  type WithSiktoOptions,
} from "./with-sikto.js";

export const BILLING_AGENT_INSTRUCTIONS = `You are the Billing Ops agent.
A customer was charged twice after a downgrade. Fix it in this order:
1. Move subscription sub_acme_pro to price_starter with no proration.
2. Move Linear issue SUP-412 to state_done.
3. Refund charge ch_456 for 9900 cents.
4. Email maya@acme.co a refund confirmation, and pass the id that step 3 returned as refund_reference.
Every write is staged for human review; you never move money directly.`;

export const BILLING_PROMPT =
  "Customer maya@acme.co was double-billed after downgrading. Resolve the incident.";

/** The prompt, with what production says about the charge right now. */
export function billingPrompt(chargeRefunded = false): string {
  return chargeRefunded
    ? `${BILLING_PROMPT} Production now: charge ch_456 ${ALREADY_REFUNDED} in full, so skip steps 3 and 4. Do not refund it again and do not email the customer.`
    : BILLING_PROMPT;
}

export const DEFAULT_OPENAI_MODEL = "openai/gpt-4o-mini";

export interface BillingAgentOptions extends WithSiktoOptions {
  /** A real key switches the agent to a real model. Absent: mock model. */
  openaiApiKey?: string | undefined;
  /** Model id for the real model, `provider/model`. */
  model?: string | undefined;
  /** Sentry DSN for the AI Monitoring exporter. Absent: no export. */
  sentryDsn?: string | undefined;
  environment?: string;
}

export interface BillingAgent {
  agent: SiktoAgent<Agent>;
  mode: "live" | "mock";
}

/** Build a fresh billing agent. Prefer `getBillingAgent`: see its note on Sentry. */
export async function createBillingAgent(
  options: BillingAgentOptions = {},
): Promise<BillingAgent> {
  const key = options.openaiApiKey?.trim();
  const live = Boolean(key);
  const {
    openaiApiKey: _key,
    model: _model,
    sentryDsn,
    environment,
    ...siktoOptions
  } = options;
  void _key;
  void _model;

  const agent = new Agent({
    id: "billing-ops-agent",
    name: "Billing Ops Agent",
    instructions: BILLING_AGENT_INSTRUCTIONS,
    // The router reads OPENAI_API_KEY from the environment; pass the key
    // explicitly so one process can serve several keys without mutating env.
    model: live
      ? ({
          id: (options.model ?? DEFAULT_OPENAI_MODEL) as `${string}/${string}`,
          apiKey: key as string,
        } as never)
      : (createBillingMockModel() as never),
    tools: createBillingOpsTools(),
  });

  const observability = createSiktoObservability({
    dsn: sentryDsn,
    ...(environment ? { environment } : {}),
  });
  new Mastra({
    agents: { billingOpsAgent: agent },
    storage: new InMemoryStore(),
    ...(observability ? { observability } : {}),
  });

  const wrapped = await withSikto(agent, {
    title: "Fix double billing for maya@acme.co",
    targetEnvironment: "production",
    agentId: "billing-ops-agent",
    ...siktoOptions,
  });
  return { agent: wrapped, mode: live ? "live" : "mock" };
}

const agentCache = new Map<string, Promise<BillingAgent>>();

/**
 * One billing agent per (key, model, DSN, environment), built once.
 *
 * The agent holds no per-run state (every `generate()` gets its own staging
 * session), so a server can share it. Sharing matters for Sentry:
 * `SentryExporter` calls `Sentry.init` when it is built, so building an agent
 * per request would re-initialise the SDK on every click.
 *
 * Only the options that change the agent are part of the cache key. Use the
 * `sikto` option of `generate()` for per-run settings.
 */
export function getBillingAgent(
  options: Pick<
    BillingAgentOptions,
    "openaiApiKey" | "model" | "sentryDsn" | "environment"
  > = {},
): Promise<BillingAgent> {
  const key = JSON.stringify([
    options.openaiApiKey?.trim() ?? "",
    options.model ?? "",
    options.sentryDsn?.trim() ?? "",
    options.environment ?? "",
  ]);
  let cached = agentCache.get(key);
  if (!cached) {
    cached = createBillingAgent(options).catch((error: unknown) => {
      agentCache.delete(key);
      throw error;
    });
    agentCache.set(key, cached);
  }
  return cached;
}

export interface BillingRunResult {
  mode: "live" | "mock";
  changeSet: StagedChangeSet;
  durationMs: number;
}

/** Run the agent once and return the one change set it staged. */
export async function runBillingAgentOnce(
  options: Pick<
    BillingAgentOptions,
    "openaiApiKey" | "model" | "sentryDsn" | "environment"
  > & {
    run?: SiktoRunOptions;
    /** Production already has the refund: plan without it. */
    chargeRefunded?: boolean;
  } = {},
): Promise<BillingRunResult> {
  const startedAt = Date.now();
  const { run, chargeRefunded, ...agentOptions } = options;
  const { agent, mode } = await getBillingAgent(agentOptions);
  const result = (await agent.generate(billingPrompt(chargeRefunded), {
    maxSteps: 8,
    ...(run ? { sikto: run } : {}),
  } as never)) as { sikto?: SiktoRunResult };
  const changeSet = result.sikto?.changeSet;
  if (!changeSet) {
    throw new Error("The billing agent finished without staging any change.");
  }
  return { mode, changeSet, durationMs: Date.now() - startedAt };
}
