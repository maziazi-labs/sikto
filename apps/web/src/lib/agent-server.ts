/**
 * Server functions behind the interactive sandbox.
 *
 * `runBillingAgent` is the one-click "Run Billing Agent (Mastra)" action. It
 * runs the deterministic `@sikto/registry` Double-Billing scenario on the
 * server (the Mastra adapter ships in a follow-up PR; the tool contract is the
 * same) and captures a simulated Step 3 dispatch failure in Sentry so the
 * Recovery PR can deep-link to the real event.
 *
 * With no `OPENAI_API_KEY` the deterministic simulator is the fallback, which
 * keeps `npx sikto demo`, local dev, and CI keyless.
 */

import { createServerFn } from "@tanstack/react-start";
import * as Sentry from "@sentry/tanstackstart-react";
import {
  createDoubleBillingScenario,
  DOUBLE_BILLING_REFUND_LIVE_ID,
  type DoubleBillingSimulation,
} from "@sikto/registry";

export interface RunBillingAgentInput {
  simulatedDrift?: boolean;
  simulatedFailureStepKey?: string | null;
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
}

function normalizeInput(input: unknown): RunBillingAgentInput {
  if (typeof input !== "object" || input === null) {
    return {};
  }
  const value = input as RunBillingAgentInput;
  return {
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
    };
  });
