import { useMemo, useState } from "react";

import type { ReconcileDecision } from "@sikto/ui";

import { runBillingAgent } from "../lib/agent-server";
import { useConvexSiktoData } from "../lib/convex-transport";
import { useSandboxSiktoData } from "../lib/use-sandbox";
import { HomeScreen, type HomeData, type RunAgentSummary } from "./home-screen";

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

function SandboxHome() {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const data = useSandboxSiktoData(selectedId);
  const record = data.record;

  const homeData = useMemo<HomeData>(
    () => ({
      items: data.items,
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
    [data.bundle, data.items, record],
  );

  const changeSetId = data.bundle?.changeSet.changeSetId;

  return (
    <HomeScreen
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

function ConvexHome() {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const data = useConvexSiktoData(selectedId);
  const record = data.record;
  const homeData = useMemo<HomeData>(
    () => ({
      items: data.items,
      bundle: data.bundle,
      editorSteps: data.editorSteps,
      simulatedDrift: data.simulatedDrift,
      simulatedFailureStepKey: data.simulatedFailureStepKey,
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
    [data, record],
  );

  const changeSetId = data.bundle?.changeSet.changeSetId;

  return (
    <HomeScreen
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
                data: { simulatedFailureStepKey: data.simulatedFailureStepKey },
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
        onRevert: () => {
          if (!changeSetId) return;
          const created = data.transport.materializeRevert(changeSetId);
          setSelectedId(created.changeSet.changeSetId);
        },
        onRunAgent: async (): Promise<RunAgentSummary | void> => {
          const result = await runBillingAgent({
            data: {
              simulatedDrift: data.simulatedDrift,
              simulatedFailureStepKey: data.simulatedFailureStepKey,
              stageWithMastra: true,
            },
          });
          // The new Business PR arrives through the live Convex query; open it.
          if (result.mastra?.changeSetId) setSelectedId(result.mastra.changeSetId);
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

export function HomeApp() {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  return convexUrl ? <ConvexHome /> : <SandboxHome />;
}
