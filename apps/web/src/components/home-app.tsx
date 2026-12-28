import { useEffect, useMemo, useRef, useState } from "react";

import { Button, type ReconcileDecision } from "@sikto/ui";

import { runBillingAgent } from "../lib/agent-server";
import { useConvexSiktoData } from "../lib/convex-transport";
import { demoCaseOf } from "../lib/teammate-change";
import { openBillingPr, replanHedraCampaign } from "../lib/use-open-case";
import { useDemoSessionId, useSandboxSiktoData } from "../lib/use-sandbox";
import { type HomeData, type RunAgentSummary } from "./home-screen";
import { ReviewScreen } from "./review-screen";

function summarizeRun(
  result: Awaited<ReturnType<typeof runBillingAgent>>,
): RunAgentSummary | void {
  if (!result.mastra) return;
  return {
    mode: result.mastra.mode,
    durationMs: result.mastra.durationMs,
    stepCount: result.mastra.stepKeys.length,
  };
}

function SandboxHome({ initialChangeSetId }: { initialChangeSetId?: string }) {
  const [selectedId, setSelectedId] = useState<string | undefined>(initialChangeSetId);
  const data = useSandboxSiktoData(selectedId);
  const record = data.record;
  const parentRecord = (() => {
    if (!record?.parentChangeSetId) return undefined;
    try {
      return data.transport.getRecord(record.parentChangeSetId);
    } catch {
      return undefined;
    }
  })();

  const homeData = useMemo<HomeData>(
    () => ({
      items: data.items,
      loading: data.loading,
      bundle: data.bundle,
      editorSteps: (record?.steps ?? []).map((step) => ({
        stepKey: step.stepKey,
        args: step.args,
        ...(step.editableFields
          ? { editableFields: step.editableFields }
          : {}),
        omitted: step.omitted,
        revision: record?.revision ?? 1,
        planHash: record?.planHash ?? "",
      })),
      simulatedDrift: record?.simulatedDrift ?? false,
      simulatedFailureStepKey: record?.simulatedFailureStepKey ?? null,
      ...(parentRecord
        ? { recoverySteps: parentRecord.steps }
        : {}),
      ...(record?.recoveryPr
        ? {
            recovery: {
              changeSetId: record.recoveryPr.changeSetId,
              title: record.recoveryPr.title,
              failedStepKey: record.recoveryPr.failedStepKey,
              sentryEventId: record.recoveryPr.sentryEventId,
            },
          }
        : {}),
      ...(record?.revertPr
        ? {
            revert: {
              changeSetId: record.revertPr.changeSetId,
              title: record.revertPr.title,
              planHash: record.revertPr.planHash,
            },
          }
        : {}),
    }),
    [data.bundle, data.items, data.loading, record],
  );

  const changeSetId = data.bundle?.changeSet.changeSetId;

  return (
    <ReviewScreen
      onResetSandbox={() => setSelectedId(undefined)}
      transport={data.transport}
      data={homeData}
      actions={{
        onSelect: setSelectedId,
        onToggleDrift: (enabled) => {
          if (changeSetId) data.transport.toggleDrift(changeSetId, enabled);
        },
        onToggleFailure: (enabled) => {
          if (changeSetId) {
            data.transport.toggleFailure(changeSetId, enabled ? "step_3" : null);
          }
        },
        onMerge: async () => {
          if (!changeSetId || !data.bundle) return;
          let sentryEventId: string | undefined;
          if (record?.simulatedFailureStepKey) {
            try {
              const result = await runBillingAgent({
                data: { simulatedFailureStepKey: record.simulatedFailureStepKey },
              });
              sentryEventId = result.sentryEventId;
            } catch {
              // Sentry is optional; the deterministic local event id still
              // produces a working recovery link.
            }
          }
          await data.transport.approveAndLock(
            changeSetId,
            data.bundle.changeSet.planHash,
            sentryEventId ? { sentryEventId } : {},
          );
        },
        onRevert: () => {
          if (!changeSetId) return;
          const created = data.transport.materializeRevert(changeSetId);
          setSelectedId(created.changeSet.changeSetId);
        },
        onRunAgent: async (): Promise<RunAgentSummary | void> => {
          const result = await runBillingAgent({
            data: {
              simulatedDrift: record?.simulatedDrift ?? false,
              simulatedFailureStepKey: record?.simulatedFailureStepKey ?? null,
              stageWithMastra: true,
            },
          });
          return summarizeRun(result);
        },
        onReconcile: async (stepKey: string, decision: ReconcileDecision) => {
          if (changeSetId) {
            await data.transport.reconcileStep(changeSetId, stepKey, decision);
          }
        },
        onOpenRecovery: setSelectedId,
      }}
    />
  );
}

function ConvexHome({ initialChangeSetId }: { initialChangeSetId?: string }) {
  const { demoSessionId, resetDemoSessionId } = useDemoSessionId();
  const [selectedId, setSelectedId] = useState<string | undefined>(initialChangeSetId);
  const data = useConvexSiktoData(selectedId, demoSessionId || undefined);
  const record = data.record;
  const seededRef = useRef<string | null>(null);
  const mountedRef = useRef(true);
  const activeSessionRef = useRef(demoSessionId);
  activeSessionRef.current = demoSessionId;
  const [seedError, setSeedError] = useState<string | null>(null);
  const [seeding, setSeeding] = useState(false);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  useEffect(() => {
    if (initialChangeSetId) setSelectedId(initialChangeSetId);
  }, [initialChangeSetId]);

  // First visit (or after "Reset sandbox"): open the visitor's double-billing
  // case with the Mastra agent. A run that cannot push is seeded by the
  // server; a failed request is seeded here, so the visitor still sees a pull
  // request. The session is empty for a brand-new `demoSessionId`, so exactly
  // one run is issued per session. A failed seed is not retried automatically
  // (no tight loop): the error stays visible until the visitor retries.
  useEffect(() => {
    if (!demoSessionId) return;
    if (data.loading) return;
    if (data.items.length > 0) return;
    if (seedError) return;
    if (seededRef.current === demoSessionId) return;
    seededRef.current = demoSessionId;
    setSeeding(true);
    void openBillingPr(demoSessionId)
      .then(
        (openedId) =>
          openedId ?? data.transport.seedScenario(demoSessionId, "double-billing"),
      )
      .then((changeSetId) => {
        if (!mountedRef.current || activeSessionRef.current !== demoSessionId) return;
        setSelectedId(changeSetId);
      })
      .catch((cause: unknown) => {
        if (!mountedRef.current || activeSessionRef.current !== demoSessionId) return;
        setSeedError(cause instanceof Error ? cause.message : String(cause));
        setSeeding(false);
      });
  }, [
    data.loading,
    data.items.length,
    data.transport,
    demoSessionId,
    seedError,
  ]);

  // Keep the loading state up until the seeded rows arrive from Convex.
  useEffect(() => {
    if (data.items.length > 0) setSeeding(false);
  }, [data.items.length]);

  const resetSandbox = () => {
    seededRef.current = null;
    setSelectedId(undefined);
    setSeedError(null);
    setSeeding(false);
    resetDemoSessionId();
  };

  const retrySeed = () => {
    seededRef.current = null;
    setSeedError(null);
    setSeeding(true);
  };

  // Cover the render before the seed effect starts: an empty session that is
  // about to be seeded must already show the loading state, not the empty
  // inbox message.
  const inboxLoading =
    data.items.length === 0 &&
    (data.loading ||
      seeding ||
      (Boolean(demoSessionId) &&
        !seedError &&
        seededRef.current !== demoSessionId));

  const homeData = useMemo<HomeData>(
    () => ({
      items: data.items,
      loading: inboxLoading,
      bundle: data.bundle,
      editorSteps: data.editorSteps,
      simulatedDrift: data.simulatedDrift,
      simulatedFailureStepKey: data.simulatedFailureStepKey,
      ...data.related,
      ...(data.parentBundle ? { recoverySteps: data.parentBundle.steps } : {}),
      ...(record?.recoveryPr
        ? {
            recovery: {
              changeSetId: record.recoveryPr.changeSetId,
              title: record.recoveryPr.title,
              failedStepKey: record.recoveryPr.failedStepKey,
              sentryEventId: record.recoveryPr.sentryEventId,
            },
          }
        : {}),
      ...(record?.revertPr
        ? {
            revert: {
              changeSetId: record.revertPr.changeSetId,
              title: record.revertPr.title,
              planHash: record.revertPr.planHash,
            },
          }
        : {}),
    }),
    [data, inboxLoading, record],
  );

  const changeSetId = data.bundle?.changeSet.changeSetId;
  // A Recovery PR is reconciled and reverted through the PR that failed.
  const parentId = data.parentBundle?.changeSet.changeSetId ?? changeSetId;

  const runAgent = async (): Promise<RunAgentSummary | void> => {
    if (!demoSessionId) return;
    const result = await runBillingAgent({
      data: {
        simulatedDrift: data.simulatedDrift,
        simulatedFailureStepKey: data.simulatedFailureStepKey,
        stageWithMastra: true,
        demoSessionId,
      },
    });
    if (!result.mastra?.changeSetId) return;
    // The new Business PR arrives through the live Convex query; open it.
    setSelectedId(result.mastra.changeSetId);
    return summarizeRun(result);
  };

  return (
    <>
      {seedError ? (
        <div
          role="alert"
          className="mb-6 flex flex-wrap items-center justify-between gap-4 text-review text-role-permanent"
        >
          <span>{seedError}</span>
          <Button variant="secondary" onClick={retrySeed}>
            Try again
          </Button>
        </div>
      ) : null}
      <ReviewScreen
        onResetSandbox={resetSandbox}
        transport={data.transport}
        data={homeData}
        actions={{
          onSelect: setSelectedId,
          onToggleDrift: async (enabled) => {
            if (changeSetId) await data.transport.toggleDrift(changeSetId, enabled);
          },
          onToggleFailure: async (enabled) => {
            if (changeSetId) {
              await data.transport.toggleFailure(changeSetId, enabled ? "step_3" : null);
            }
          },
          onMerge: async () => {
            if (!changeSetId || !data.bundle) return;
            let sentryEventId: string | undefined;
            if (data.simulatedFailureStepKey) {
              try {
                const result = await runBillingAgent({
                  data: {
                    simulatedFailureStepKey: data.simulatedFailureStepKey,
                    ...(demoSessionId ? { demoSessionId } : {}),
                  },
                });
                sentryEventId = result.sentryEventId;
              } catch {
                // Optional Sentry.
              }
            }
            void sentryEventId;
            await data.transport.approveAndLock(
              changeSetId,
              data.bundle.changeSet.planHash,
              sentryEventId ? { sentryEventId } : {},
            );
          },
          onRevert: async () => {
            if (parentId) setSelectedId(await data.transport.createRevertPr(parentId));
          },
          onRunAgent: runAgent,
          onRerunAgent: async (stepKey) => {
            if (!changeSetId) return;
            // Open the fresh PR first: if the run fails, the old one is kept.
            if (data.bundle?.changeSet.kind === "NORMAL") {
              const reopened =
                demoCaseOf(data.bundle.steps) === "hedra"
                  ? await replanHedraCampaign(demoSessionId)
                  : await runAgent();
              if (!reopened) {
                throw new Error(
                  "The agent opened no new pull request; this one was kept.",
                );
              }
              if (typeof reopened === "string") setSelectedId(reopened);
            }
            await data.transport.resolveConflict(changeSetId, stepKey, "RERUN_AGENT");
          },
          onReconcile: async (stepKey: string, decision: ReconcileDecision) => {
            if (parentId) {
              await data.transport.reconcileStep(parentId, stepKey, decision);
            }
          },
          onOpenRecovery: setSelectedId,
        }}
      />
    </>
  );
}

export function HomeApp({
  initialChangeSetId,
}: {
  initialChangeSetId?: string;
} = {}) {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  return convexUrl ? (
    <ConvexHome initialChangeSetId={initialChangeSetId} />
  ) : (
    <SandboxHome initialChangeSetId={initialChangeSetId} />
  );
}
