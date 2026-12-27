import { useEffect, useMemo, useState, type ReactNode } from "react";

import {
  Button,
  HoldButton,
  KindBadge,
  PlanHashChip,
  RecoveryPrBanner,
  RevisionChip,
  StatusBadge,
  StepRail,
  ThreeWayConflictModal,
  TierBadge,
  createStepPriceEstimator,
  formatUsd,
  needsHoldToApprove,
  summarizePlanCost,
  type ChangeSetBundle,
  type ConflictResolution,
  type DagStep,
  type PrInboxItem,
  type ReconcileDecision,
  type SiktoTransport,
} from "@sikto/ui";
import { HEDRA_FIXTURE_PRICE_SOURCE } from "@sikto/registry";

import { useSiktoAuth } from "../lib/auth-client";
import {
  describeHedraPlanCost,
  type HedraEstimateSummary,
  type UseHedraKeyResult,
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
  hedra: UseHedraKeyResult;
  simulatedHedraEstimate: HedraEstimateSummary;
  demoControls?: ReactNode;
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function HomeScreen({
  transport,
  data,
  actions,
  hedra,
  simulatedHedraEstimate,
  demoControls,
}: HomeScreenProps) {
  const { bundle } = data;
  const { role } = useSiktoAuth();
  const [conflictOpen, setConflictOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);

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

  const estimateHedra = useMemo(
    () => createStepPriceEstimator(HEDRA_FIXTURE_PRICE_SOURCE),
    [],
  );
  const planCostSummary = useMemo(
    () =>
      bundle
        ? summarizePlanCost(bundle.steps, estimateHedra)
        : ({ totalUsd: 0, label: "Simulated" } as const),
    [bundle, estimateHedra],
  );

  const isRecovery = bundle?.changeSet.kind === "RECOVERY";
  const needsHold = bundle ? needsHoldToApprove(bundle.steps) : false;
  const approveLabel =
    bundle?.changeSet.status === "MERGED"
      ? "Merged"
      : bundle?.changeSet.status === "COMMITTING"
        ? "Merging…"
        : needsHold
          ? "Hold to approve"
          : "Approve";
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

              {planCostDisplay.connectionCheckEstimate ? (
                <p
                  className="text-support text-ink-muted"
                  data-hedra-connection-check="true"
                >
                  {planCostDisplay.connectionCheckEstimate} (key check only, not
                  the plan cost)
                </p>
              ) : null}

              {data.simulatedDrift ? (
                <p
                  role="status"
                  className="rounded-panel border border-role-production/50 bg-surface-raised px-4 py-2 text-support text-role-production"
                >
                  Production changed
                </p>
              ) : null}

              <StepRail
                changeSetId={bundle.changeSet.changeSetId}
                kind={bundle.changeSet.kind}
                status={bundle.changeSet.status}
                revision={bundle.changeSet.revision}
                planHash={bundle.changeSet.planHash}
                steps={bundle.steps}
                {...(data.recoverySteps
                  ? { parentSteps: data.recoverySteps }
                  : {})}
                readSnapshots={bundle.readSnapshots ?? []}
                approvals={bundle.approvals ?? []}
                estimateHedra={estimateHedra}
                readOnly={
                  bundle.changeSet.status === "COMMITTING" ||
                  bundle.changeSet.status === "MERGED"
                }
                onEditStep={async (stepKey, patch) => {
                  const result = await transport.updateStepArgs?.(
                    bundle.changeSet.changeSetId,
                    stepKey,
                    patch,
                  );
                  setMessage(
                    patch.omitted !== undefined
                      ? patch.omitted
                        ? "Step left out · planHash advanced."
                        : "Step put back · planHash advanced."
                      : "Step saved · planHash advanced.",
                  );
                  return result;
                }}
              />

              <ThreeWayConflictModal
                open={conflictOpen}
                changeSetId={bundle.changeSet.changeSetId}
                stepKey={conflictStepKey}
                {...(conflictRows.some((row) => row.field.includes("wallet"))
                  ? { connector: "hedra" }
                  : { connector: "stripe", resourceLabel: "ch_456" })}
                actionLabels={{
                  drop: "Leave it out",
                  rerun: "Run the agent again",
                  force: "Force apply",
                }}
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
              {needsHold ? (
                <HoldButton
                  disabled={busy || !canMerge}
                  onConfirm={() => void run(actions.onMerge, "Merge started.")}
                >
                  {approveLabel}
                </HoldButton>
              ) : (
                <Button
                  variant="primary"
                  disabled={busy || !canMerge}
                  onClick={() => void run(actions.onMerge, "Merge started.")}
                >
                  {approveLabel}
                </Button>
              )}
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
              <span
                data-testid="merge-box-cost"
                className="flex flex-wrap items-center gap-2 text-support text-ink-body"
              >
                <span>Total</span>
                <span className="font-mono">
                  {formatUsd(planCostSummary.totalUsd)}
                </span>
                <span className="rounded-control border border-dashed border-line-control px-2 py-0.5 text-ink-muted">
                  {planCostSummary.label}
                </span>
              </span>
              <span className="ml-auto font-mono text-[11px] text-ink-muted">
                {bundle.changeSet.changeSetId}
              </span>
            </div>
          </div>
        ) : null}

    </div>
  );
}
