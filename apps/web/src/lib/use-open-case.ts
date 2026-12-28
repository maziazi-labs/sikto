import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import type { useConvex } from "convex/react";
import { makeFunctionReference } from "convex/server";

import { runBillingAgent, runHedraAgent } from "./agent-server";
import { ConvexTransport } from "./convex-transport";
import { readHedraKey } from "./hedra-key";
import { HEDRA_DEMO_BRIEF, openHedraPr } from "./open-hedra-case";
import { teammateUpdates, type DemoCase } from "./teammate-change";
import { useDemoSessionId } from "./use-sandbox";

const updateFieldRef = makeFunctionReference<"mutation">(
  "sandboxProduction:updateField",
);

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

/** Plan the Hedra campaign again from the wallet as it is now. */
export async function replanHedraCampaign(
  demoSessionId: string,
): Promise<string | undefined> {
  const apiKey = readHedraKey() ?? undefined;
  const result = await runHedraAgent({
    data: {
      demoSessionId,
      brief: HEDRA_DEMO_BRIEF,
      ...(apiKey ? { apiKey } : {}),
    },
  });
  return result.changeSetId;
}

/** Opens one of the two demo cases and goes to its pull request. */
export function useOpenCase(convex: ReturnType<typeof useConvex> | null) {
  const navigate = useNavigate();
  const { demoSessionId, resetDemoSessionId } = useDemoSessionId();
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

  function sandboxTransport(client: NonNullable<typeof convex>) {
    return new ConvexTransport(
      {
        list: undefined,
        bundle: undefined,
        invokeMutation: (ref, args) =>
          client.mutation(
            ref as Parameters<typeof client.mutation>[0],
            args as never,
          ),
      },
      { sessionId: demoSessionId, demoSessionId },
    );
  }

  /** A case opened from Start begins before the teammate changed anything. */
  async function restoreProduction(demoCase: DemoCase) {
    if (!convex || !demoSessionId) return;
    try {
      await Promise.all(
        teammateUpdates(demoCase, false).map((update) =>
          convex.mutation(updateFieldRef, { demoSessionId, ...update }),
        ),
      );
    } catch {
      // The case still opens; it shows that production changed.
    }
  }

  const openHedra = () =>
    open("hedra", async () => {
      await restoreProduction("hedra");
      const apiKey = readHedraKey() ?? undefined;
      return openHedraPr({
        ...(apiKey ? { apiKey } : {}),
        run: () =>
          runHedraAgent({
            data: {
              demoSessionId: demoSessionId || "anonymous",
              brief: HEDRA_DEMO_BRIEF,
              ...(apiKey ? { apiKey } : {}),
            },
          }),
        ...(convex && demoSessionId
          ? {
              seed: () =>
                sandboxTransport(convex).seedScenario(
                  demoSessionId,
                  "hedra-campaign",
                ),
            }
          : {}),
      });
    });

  const openBilling = () =>
    open("billing", async () => {
      if (!convex || !demoSessionId) return undefined;
      await restoreProduction("double-billing");
      const openedId = await openBillingPr(demoSessionId);
      if (openedId) return openedId;
      return sandboxTransport(convex).seedScenario(
        demoSessionId,
        "double-billing",
      );
    });

  /** The Mastra billing agent plans again and opens a new pull request. */
  const rerunBillingAgent = (simulatedFailureStepKey: string | null) =>
    open("rerun", async () => {
      const result = await runBillingAgent({
        data: { demoSessionId, simulatedFailureStepKey, stageWithMastra: true },
      });
      return result.mastra?.changeSetId;
    });

  /** The Hedra agent reads the wallet and opens a new pull request. */
  const rerunHedraAgent = () =>
    open("rerun", () => replanHedraCampaign(demoSessionId));

  /** A new session, for a visitor who reached the limit of the old one. */
  const startFresh = () => {
    resetDemoSessionId();
    setError(null);
  };

  return {
    busy,
    error,
    startFresh,
    openHedra,
    openBilling,
    rerunBillingAgent,
    rerunHedraAgent,
  };
}
