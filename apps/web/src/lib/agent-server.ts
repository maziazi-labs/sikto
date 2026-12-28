/**
 * Server functions behind the interactive sandbox.
 *
 * `runBillingAgent` is the one-click "Run Billing Agent (Mastra)" action. It
 * runs the Mastra Billing Ops agent behind `withSikto`, so the agent's four
 * writes are staged, not executed, and opens the plan in Convex as one
 * Business PR. It also keeps the deterministic `@sikto/registry`
 * Double-Billing scenario for the simulator flags, and captures a simulated
 * Step 3 dispatch failure in Sentry so the Recovery PR can deep-link to the
 * real event.
 *
 * With no `OPENAI_API_KEY` the agent uses a deterministic mock model, which
 * keeps `npx sikto demo`, local dev, and CI keyless. Runs are limited to 10
 * per hour per client, shared with keyed Hedra runs; a failed, rate-limited or
 * unpushed run opens the seeded case instead, so the visitor always sees a
 * pull request.
 *
 * `runHedraAgent` is the Hedra campaign agent: with a visitor key it calls
 * Hedra's OpenAI-compatible chat completions endpoint and stages every tool
 * call as one step of a single Business PR; without a key it runs the
 * deterministic scripted agent labelled `Scripted agent`.
 */

import { createServerFn } from "@tanstack/react-start";
import { getRequestHeaders } from "@tanstack/react-start/server";
import * as Sentry from "@sentry/tanstackstart-react";
import {
  createDoubleBillingScenario,
  DOUBLE_BILLING_REFUND_LIVE_ID,
  type DoubleBillingSimulation,
} from "@sikto/registry";

import { openBillingCase, type MastraRunResult } from "./agent-run";
import {
  runHedraAgent as runHedraAgentCore,
  type RunHedraAgentInput,
  type RunHedraAgentResult,
} from "./hedra-agent";
import { clientKey, createRateLimiter, hedraRunIsMetered } from "./rate-limit";

export interface RunBillingAgentInput {
  simulatedDrift?: boolean;
  simulatedFailureStepKey?: string | null;
  /** Visitor session that owns the Business PR in Convex Sandbox Mode. */
  demoSessionId?: string;
  /** Run the Mastra agent and open its PR. Off for the simulator-only flags. */
  stageWithMastra?: boolean;
}

/** 10 runs per hour per client: the public demo can call a paid model. */
const agentRateLimiter = createRateLimiter({ limit: 10 });

export class RateLimitedError extends Error {
  readonly retryAfterMs: number;
  constructor(retryAfterMs: number) {
    super(
      `Rate limit reached: 10 agent runs per hour. Try again in ${Math.ceil(retryAfterMs / 60_000)} minute(s).`,
    );
    this.name = "RateLimitedError";
    this.retryAfterMs = retryAfterMs;
  }
}

export interface RunBillingAgentResult {
  status: DoubleBillingSimulation["status"];
  revision: number;
  planHash: string;
  stepKeys: string[];
  highestTier: DoubleBillingSimulation["highestTier"];
  estimatedCostUsd: number;
  sentryEventId?: string;
  sentryIssueUrl?: string;
  sentryTraceId?: string;
  refundLiveId: string;
  duplicateEmails: number;
  sentEmails: DoubleBillingSimulation["sentEmails"];
  /** Set when `stageWithMastra` ran the agent. */
  mastra?: {
    mode: MastraRunResult["mode"];
    durationMs: number;
    changeSetId?: string;
    stepKeys: string[];
    planHash: string;
    pushSkippedReason?: string;
  };
}

function normalizeInput(input: unknown): RunBillingAgentInput {
  if (typeof input !== "object" || input === null) {
    return {};
  }
  const value = input as RunBillingAgentInput;
  return {
    stageWithMastra: Boolean(value.stageWithMastra),
    ...(typeof value.demoSessionId === "string" && value.demoSessionId.length > 0
      ? { demoSessionId: value.demoSessionId.slice(0, 128) }
      : {}),
    simulatedDrift: Boolean(value.simulatedDrift),
    simulatedFailureStepKey:
      typeof value.simulatedFailureStepKey === "string" &&
      value.simulatedFailureStepKey.length > 0
        ? value.simulatedFailureStepKey
        : null,
  };
}

async function captureStepFailure(stepKey: string): Promise<{
  eventId?: string;
  traceId?: string;
}> {
  const error = new Error(
    `Simulated ${stepKey} dispatch failure: 504 Gateway Timeout from the upstream provider.`,
  );
  const eventId = Sentry.captureException(error, {
    tags: {
      "sikto.step": stepKey,
      "sikto.scenario": "double-billing-incident",
      "sikto.environment": "sandbox",
    },
  });
  const traceId = Sentry.getTraceData()["sentry-trace"]?.split("-")[0];
  await Sentry.flush(2000);
  return {
    ...(typeof eventId === "string" && eventId.length > 0 ? { eventId } : {}),
    ...(traceId ? { traceId } : {}),
  };
}

export const runBillingAgent = createServerFn({ method: "POST" })
  .validator((input: unknown) => normalizeInput(input))
  .handler(async ({ data }): Promise<RunBillingAgentResult> => {
    const scenario = createDoubleBillingScenario({
      simulatedDrift: data.simulatedDrift ?? false,
      simulatedFailureStepKey: data.simulatedFailureStepKey ?? null,
    });

    let mastra: RunBillingAgentResult["mastra"];
    if (data.stageWithMastra) {
      const decision = agentRateLimiter.consume(
        clientKey(new Headers(getRequestHeaders() as HeadersInit)),
      );
      const opened = await openBillingCase({
        ...(data.demoSessionId ? { demoSessionId: data.demoSessionId } : {}),
        ...(decision.allowed
          ? {}
          : { rateLimitRetryAfterMs: decision.retryAfterMs }),
      });
      mastra = {
        mode: opened.mode,
        durationMs: opened.durationMs,
        stepKeys: opened.stepKeys,
        planHash: opened.planHash,
        ...(opened.changeSetId ? { changeSetId: opened.changeSetId } : {}),
        ...(opened.fallbackReason
          ? { pushSkippedReason: opened.fallbackReason }
          : {}),
      };
    }

    let sentryEventId: string | undefined;
    let sentryTraceId: string | undefined;
    if (data.simulatedFailureStepKey) {
      const captured = await captureStepFailure(data.simulatedFailureStepKey);
      sentryEventId = captured.eventId;
      sentryTraceId = captured.traceId;
    }

    return {
      status: scenario.status,
      revision: scenario.revision,
      planHash: scenario.planHash,
      stepKeys: scenario.steps.map((step) => step.stepKey),
      highestTier: scenario.highestTier,
      estimatedCostUsd: scenario.estimatedCostUsd,
      ...(sentryEventId ? { sentryEventId } : {}),
      ...(sentryTraceId ? { sentryTraceId } : {}),
      refundLiveId: DOUBLE_BILLING_REFUND_LIVE_ID,
      duplicateEmails: scenario.duplicateEmails,
      sentEmails: scenario.sentEmails,
      ...(mastra ? { mastra } : {}),
    };
  });

function normalizeHedraAgentInput(input: unknown): RunHedraAgentInput {
  const value =
    typeof input === "object" && input !== null
      ? (input as Record<string, unknown>)
      : {};
  const demoSessionId =
    typeof value.demoSessionId === "string"
      ? value.demoSessionId.slice(0, 128)
      : "";
  const brief = typeof value.brief === "string" ? value.brief.slice(0, 4000) : "";
  const apiKey =
    typeof value.apiKey === "string" && value.apiKey.trim().length > 0
      ? value.apiKey.trim()
      : undefined;
  return {
    demoSessionId,
    brief,
    ...(apiKey ? { apiKey } : {}),
  };
}

/**
 * Run the Hedra campaign agent. With an `apiKey` it calls Hedra's
 * OpenAI-compatible `POST /v3/chat/completions` and stages every tool call
 * into one Business PR; without a key it runs the deterministic scripted
 * agent, which calls no model and is not rate limited. The key is never
 * stored.
 */
export const runHedraAgent = createServerFn({ method: "POST" })
  .validator((input: unknown) => normalizeHedraAgentInput(input))
  .handler(async ({ data }): Promise<RunHedraAgentResult> => {
    if (hedraRunIsMetered(data)) {
      const decision = agentRateLimiter.consume(
        clientKey(new Headers(getRequestHeaders() as HeadersInit)),
      );
      if (!decision.allowed) throw new RateLimitedError(decision.retryAfterMs);
    }
    return await runHedraAgentCore(data);
  });
