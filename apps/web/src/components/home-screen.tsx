import { useEffect, useMemo, useState, type ReactNode } from "react";
import { HEDRA_FIXTURE_PRICE_SOURCE } from "@sikto/registry";

import {
  CommitDagLiveView,
  InlineStepEditor,
  KindBadge,
  PlanHashChip,
  PointOfNoReturnBarrier,
  RecoveryPrBanner,
  RevisionChip,
  SemanticDiffViewer,
  StatusBadge,
  ThreeWayConflictModal,
  TierBadge,
  type ChangeSetBundle,
  type ConflictResolution,
  type DagStep,
  type PrInboxItem,
  type ReconcileDecision,
  type SiktoTransport,
} from "@sikto/ui";

import { useSiktoAuth } from "../lib/auth-client";
import {
  createHedraEstimateInvoker,
  describeHedraPlanCost,
  HEDRA_VALIDATION_INPUT,
  HEDRA_VALIDATION_MODEL,
  useHedraKey,
} from "../lib/hedra-key";
import { canForceApply } from "../lib/rbac";
import { buildSentryIssueUrl } from "../lib/sentry-links";

export interface StepEditorData {
  stepKey: string;
  args: Record<string, unknown>;
  editableFields?: string[];
  omitted: boolean;
  revision: number;
  planHash: string;
}

export interface RecoveryInfo {
  changeSetId: string;
  title: string;
  failedStepKey: string;
  sentryEventId: string;
}

export interface RevertInfo {
  changeSetId: string;
  title: string;
  planHash: string;
}

export interface HomeData {
  items: PrInboxItem[];
  /** True while the inbox is loading or the sandbox is being seeded. */
  loading?: boolean;
  bundle: ChangeSetBundle | undefined;
  editorSteps: StepEditorData[];
  simulatedDrift: boolean;
  simulatedFailureStepKey: string | null;
  recovery?: RecoveryInfo;
  /** Steps to reconcile on a Recovery PR when another PR holds them. */
  recoverySteps?: DagStep[];
  revert?: RevertInfo;
}

/** What one agent run reports back for the status line. */
export interface RunAgentSummary {
  mode: "live" | "mock";
  durationMs: number;
  stepCount: number;
}

export interface HomeActions {
  onSelect: (changeSetId: string) => void;
  onToggleDrift: (enabled: boolean) => Promise<void> | void;
  onToggleFailure: (enabled: boolean) => Promise<void> | void;
  onMerge: () => Promise<void> | void;
  onRevert: () => Promise<void> | void;
  onRunAgent: () => Promise<RunAgentSummary | void> | RunAgentSummary | void;
  /** Replace a conflicted PR with a fresh plan. Defaults to the transport. */
  onRerunAgent?: (stepKey: string) => Promise<void> | void;
  onReconcile?: (stepKey: string, decision: ReconcileDecision) => Promise<void> | void;
  onOpenRecovery?: (changeSetId: string) => void;
}

export interface HomeScreenProps {
  transport: SiktoTransport;
  data: HomeData;
  actions: HomeActions;
  /** Shared Hedra key state; ReviewScreen passes one instance to DemoControls. */
  hedra?: ReturnType<typeof useHedraKey>;
  simulatedHedraEstimate?: { model: string; cost: number; currency: string };
  demoControls?: ReactNode;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function HomeScreen({ transport, data, actions, hedra: hedraProp, simulatedHedraEstimate: simulatedProp, demoControls }: HomeScreenProps) {
  const { bundle } = data;
  const { role } = useSiktoAuth();
  const [conflictOpen, setConflictOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  const invokeHedraEstimate = useMemo(
    () => (convexUrl ? createHedraEstimateInvoker(convexUrl) : undefined),
    [convexUrl],
  );
  const ownHedra = useHedraKey(invokeHedraEstimate);
  const hedra = hedraProp ?? ownHedra;
  const simulatedHedraEstimate = useMemo(() => {
    if (simulatedProp) return simulatedProp;
    const quote = HEDRA_FIXTURE_PRICE_SOURCE.estimate({
      action: "hedra.models.estimate",
      media: "image",
      model: HEDRA_VALIDATION_MODEL,
      quality: HEDRA_VALIDATION_INPUT.quality,
      count: 1,
    });
    return {
      model: HEDRA_VALIDATION_MODEL,
      cost: quote.totalCostUsd,
      currency: "USD",
    };
  }, [simulatedProp]);

  useEffect(() => {
    try {
      window.dispatchEvent(new CustomEvent("sikto-hedra-mode", { detail: { mode: hedra.mode } }));
    } catch {
      // SSR / unsupported.
    }
  }, [hedra.mode]);

  const conflictRows =
    bundle?.changeSet.status === "CONFLICT" ? (bundle.conflicts ?? []) : [];
  const conflictStepKey = conflictRows[0]?.stepKey ?? "step_3";
  useEffect(() => {
    setConflictOpen(conflictRows.length > 0);
  }, [bundle?.changeSet.changeSetId, conflictRows.length]);

  const editorStep = useMemo(() => {
    const preferred = data.editorSteps.find((step) => step.stepKey === "step_4");
    return preferred ?? data.editorSteps[0];
  }, [data.editorSteps]);

  const barrierSteps = useMemo(
    () =>
      (bundle?.steps ?? []).map((step) => {
        const editor = data.editorSteps.find(
          (candidate) => candidate.stepKey === step.stepKey,
        );
        return {
          stepKey: step.stepKey,
          title: `${step.connector}.${step.action}`,
          reversibilityTier: step.reversibilityTier,
          ...(step.stepKey === "step_3"
            ? { costNote: "Stripe processing fee (2.9% + $0.30) is not returned." }
            : {}),
          ...(editor ? { omitted: editor.omitted } : {}),
        };
      }),
    [bundle?.steps, data.editorSteps],
  );

  const isRecovery = bundle?.changeSet.kind === "RECOVERY";
  const canMerge =
    bundle !== undefined &&
    bundle.changeSet.status !== "MERGED" &&
    bundle.changeSet.status !== "COMMITTING";
  const sentryEventId = data.recovery?.sentryEventId;
  const planCostDisplay = describeHedraPlanCost({
    mode: hedra.mode,
    ...(bundle?.changeSet.estimatedCostUsd !== undefined
      ? { planCostUsd: bundle.changeSet.estimatedCostUsd }
      : {}),
    probeEstimate: hedra.estimate,
    // The bundle cost is registry fixture/sandbox data until per-step live
    // Hedra estimates are wired; never label it live.
    planCostIsLive: false,
  });

  async function run(action: () => Promise<void> | void, success?: string) {
    setBusy(true);
    setMessage(null);
    try {
      await action();
      if (success) setMessage(success);
    } catch (cause) {
      setMessage(errorMessage(cause));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="space-y-6 pb-28">
      {demoControls}

      {message ? (
        <p
          role="status"
          className="rounded-panel border border-line-hairline bg-surface-raised px-4 py-3 text-xs text-ink-body"
        >
          {message}
        </p>
      ) : null}

      <main className="space-y-4">

          {bundle ? (
            <>
              <section className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-semibold text-zinc-900">
                      {bundle.changeSet.title}
                    </h2>
                    <p className="mt-1 font-mono text-[11px] text-ink-muted">
                      {bundle.changeSet.changeSetId} ·{" "}
                      {bundle.changeSet.kind === "REVERT" ||
                      bundle.changeSet.kind === "RECOVERY"
                        ? "sikto"
                        : bundle.changeSet.agentId}{" "}
                      · {bundle.changeSet.targetEnvironment}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    <KindBadge kind={bundle.changeSet.kind} />
                    <StatusBadge status={bundle.changeSet.status} />
                    <TierBadge tier={bundle.changeSet.highestTier} short />
                    <RevisionChip revision={bundle.changeSet.revision} />
                    <PlanHashChip planHash={bundle.changeSet.planHash} />
                  </div>
                </div>

                <div className="mt-4 flex flex-wrap gap-2">
                  {bundle.changeSet.status === "MERGED" &&
                  bundle.changeSet.kind !== "REVERT" ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => void run(actions.onRevert, "Revert PR staged.")}
                      className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
                    >
                      Synthesize Revert PR
                    </button>
                  ) : null}
                  {conflictRows.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setConflictOpen(true)}
                      className="rounded-md border border-red-300 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50"
                    >
                      Resolve conflict
                    </button>
                  ) : null}
                  {data.revert ? (
                    <button
                      type="button"
                      onClick={() => actions.onSelect(data.revert!.changeSetId)}
                      className="rounded-md border border-violet-300 px-3 py-1.5 text-xs font-medium text-violet-700 hover:bg-violet-50"
                    >
                      Open Revert PR
                    </button>
                  ) : null}
                  {data.recovery ? (
                    <button
                      type="button"
                      onClick={() => actions.onOpenRecovery?.(data.recovery!.changeSetId)}
                      className="rounded-md border border-amber-300 px-3 py-1.5 text-xs font-medium text-amber-800 hover:bg-amber-50"
                    >
                      Open Recovery PR
                    </button>
                  ) : null}
                </div>
              </section>

              {isRecovery ? (
                <RecoveryPrBanner
                  changeSetId={bundle.changeSet.changeSetId}
                  parentChangeSetId={bundle.changeSet.parentChangeSetId}
                  ambiguousSteps={(data.recoverySteps ?? bundle.steps)
                    .filter(
                      (step) =>
                        step.status === "AMBIGUOUS" || step.status === "FAILED",
                    )
                    .map((step) => ({
                      stepKey: step.stepKey,
                      ...(step.errorSummary ? { errorSummary: step.errorSummary } : {}),
                      ...(step.sentryEventId
                        ? {
                            sentryEventId: step.sentryEventId,
                            sentryIssueUrl: buildSentryIssueUrl(step.sentryEventId),
                          }
                        : {}),
                    }))}
                  onReconcile={actions.onReconcile}
                  onResume={() => run(actions.onMerge, "Merge started.")}
                  onRevert={actions.onRevert}
                />
              ) : null}

              {data.recovery && !isRecovery ? (
                <section className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-xs text-amber-900">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong>Recovery PR spawned:</strong>{" "}
                      {data.recovery.failedStepKey} failed, dependent email skipped.
                    </span>
                    {sentryEventId ? (
                      <a
                        href={buildSentryIssueUrl(sentryEventId)}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="rounded-md bg-red-500/10 px-2 py-0.5 font-medium text-red-700 ring-1 ring-inset ring-red-500/25 hover:bg-red-500/20"
                      >
                        View Sentry issue ↗
                      </a>
                    ) : null}
                  </div>
                </section>
              ) : null}

              <div className="flex flex-wrap items-center gap-2 text-xs text-zinc-600">
                <span
                  className={
                    planCostDisplay.priceSource === "live"
                      ? "rounded-full bg-emerald-500/10 px-2 py-0.5 font-medium text-emerald-700 ring-1 ring-inset ring-emerald-500/25"
                      : "rounded-full bg-amber-500/10 px-2 py-0.5 font-medium text-amber-700 ring-1 ring-inset ring-amber-500/25"
                  }
                  data-hedra-price-source={planCostDisplay.priceSource}
                >
                  {planCostDisplay.priceLabel}
                </span>
                <span>
                  {planCostDisplay.priceSource === "live"
                    ? "Cost shown with estimates from hedra:estimate using your key."
                    : "Fixture prices only — not Hedra's real prices."}
                </span>
                {planCostDisplay.connectionCheckEstimate ? (
                  <span
                    className="font-medium text-emerald-700"
                    data-hedra-connection-check="true"
                  >
                    {planCostDisplay.connectionCheckEstimate} (key check only,
                    not the plan cost)
                  </span>
                ) : null}
              </div>

              <SemanticDiffViewer
                diff={bundle.diff}
                {...(planCostDisplay.estimatedCostUsd !== undefined
                  ? { estimatedCostUsd: planCostDisplay.estimatedCostUsd }
                  : {})}
                costNote={[
                  planCostDisplay.costNote,
                  ...(data.simulatedDrift ? ["production drift detected"] : []),
                ].join(" · ")}
              />

              {editorStep ? (
                <InlineStepEditor
                  changeSetId={bundle.changeSet.changeSetId}
                  stepKey={editorStep.stepKey}
                  args={editorStep.args}
                  {...(editorStep.editableFields
                    ? { editableFields: editorStep.editableFields }
                    : {})}
                  omitted={editorStep.omitted}
                  revision={bundle.changeSet.revision}
                  planHash={bundle.changeSet.planHash}
                  onSave={(patch) =>
                    transport.updateStepArgs?.(
                      bundle.changeSet.changeSetId,
                      editorStep.stepKey,
                      patch,
                    ) ?? Promise.resolve()
                  }
                  onSaved={() => setMessage("Step saved · planHash advanced.")}
                />
              ) : null}

              <PointOfNoReturnBarrier steps={barrierSteps} />

              <CommitDagLiveView steps={bundle.steps} />

              <ThreeWayConflictModal
                open={conflictOpen}
                changeSetId={bundle.changeSet.changeSetId}
                stepKey={conflictStepKey}
                connector="stripe"
                resourceLabel="stripe.charge ch_456"
                rows={conflictRows}
                canForceApply={canForceApply(role)}
                onResolve={(resolution: ConflictResolution) =>
                  run(async () => {
                    await transport.resolveConflict?.(
                      bundle.changeSet.changeSetId,
                      conflictStepKey,
                      resolution,
                    );
                    setConflictOpen(false);
                  }, `Conflict resolved with ${resolution}.`)
                }
                onRerunAgent={() =>
                  run(async () => {
                    if (actions.onRerunAgent) {
                      await actions.onRerunAgent(conflictStepKey);
                    } else {
                      await transport.resolveConflict?.(
                        bundle.changeSet.changeSetId,
                        conflictStepKey,
                        "RERUN_AGENT",
                      );
                    }
                    setConflictOpen(false);
                  }, "Agent re-planned with fresh state.")
                }
                onClose={() => setConflictOpen(false)}
              />
            </>
          ) : (
            <p className="rounded-xl border border-dashed border-zinc-300 bg-white px-4 py-10 text-center text-sm text-zinc-500">
              Select a Business PR to review its semantic diff.
            </p>
          )}
      </main>
        {bundle ? (
          <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line-hairline bg-surface-canvas/95 backdrop-blur">
            <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-2 px-4 py-3">
              <button
                type="button"
                disabled={busy || !canMerge}
                onClick={() => void run(actions.onMerge, "Merge started.")}
                className="inline-flex min-h-11 items-center justify-center rounded-control bg-ink-primary px-4 py-2 text-body font-medium text-ink-on-slab hover:bg-ink-body disabled:cursor-not-allowed disabled:opacity-40"
              >
                Merge
              </button>
              {bundle.changeSet.status === "MERGED" &&
              bundle.changeSet.kind !== "REVERT" ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(actions.onRevert, "Revert PR staged.")}
                  className="inline-flex min-h-11 items-center justify-center rounded-control border border-line-control bg-surface-raised px-4 py-2 text-body font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-50"
                >
                  Synthesize Revert PR
                </button>
              ) : null}
              <span className="font-mono text-[11px] text-ink-muted">
                {bundle.changeSet.changeSetId}
              </span>
            </div>
          </div>
        ) : null}

    </div>
  );
}
