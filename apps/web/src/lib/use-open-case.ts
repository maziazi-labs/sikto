import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { useConvex } from "convex/react";

import { runBillingAgent, runHedraAgent } from "./agent-server";
import { ConvexTransport } from "./convex-transport";
import { readHedraKey } from "./hedra-key";
import { useDemoSessionId } from "./use-sandbox";

export type CaseAction = "hedra" | "billing" | "rerun";

/**
 * Open the double-billing case with the Mastra agent. The server falls back
 * to `sandbox:seedScenario` for a failed, rate-limited or unpushed run; this
 * returns `undefined` so the caller seeds as well when the request itself
 * failed, and the visitor still lands on a pull request.
 */
export async function openBillingPr(
  demoSessionId: string,
): Promise<string | undefined> {
  try {
    const result = await runBillingAgent({
      data: { demoSessionId, stageWithMastra: true },
    });
    return result.mastra?.changeSetId;
  } catch {
    return undefined;
  }
}

/** Opens one of the two demo cases and goes to its pull request. */
export function useOpenCase(convex: ReturnType<typeof useConvex> | null) {
  const navigate = useNavigate();
  const { demoSessionId } = useDemoSessionId();
  const [busy, setBusy] = useState<CaseAction | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function open(
    action: CaseAction,
    stage: () => Promise<string | null | undefined>,
  ) {
    setBusy(action);
    setError(null);
    try {
      const changeSetId = await stage();
      await navigate({
        to: "/review",
        search: changeSetId ? { changeSetId } : {},
      });
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(null);
    }
  }

  const openHedra = () =>
    open("hedra", async () => {
      const apiKey = readHedraKey() ?? undefined;
      const result = await runHedraAgent({
        data: {
          demoSessionId: demoSessionId || "anonymous",
          brief: "Hedra campaign",
          ...(apiKey ? { apiKey } : {}),
        },
      });
      return result.changeSetId;
    });

  const openBilling = () =>
    open("billing", async () => {
      if (!convex || !demoSessionId) return undefined;
      const transport = new ConvexTransport(
        {
          list: undefined,
          bundle: undefined,
          invokeMutation: (ref, args) =>
            convex.mutation(
              ref as Parameters<typeof convex.mutation>[0],
              args as never,
            ),
        },
        { sessionId: demoSessionId, demoSessionId },
      );
      const openedId = await openBillingPr(demoSessionId);
      if (openedId) return openedId;
      return transport.seedScenario(demoSessionId, "double-billing");
    });

  /** The Mastra billing agent plans again and opens a new pull request. */
  const rerunBillingAgent = (simulatedFailureStepKey: string | null) =>
    open("rerun", async () => {
      const result = await runBillingAgent({
        data: { demoSessionId, simulatedFailureStepKey, stageWithMastra: true },
      });
      return result.mastra?.changeSetId;
    });

  return { busy, error, openHedra, openBilling, rerunBillingAgent };
}
