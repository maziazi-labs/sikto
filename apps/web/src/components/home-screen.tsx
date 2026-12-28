import { useEffect, useMemo, useState, type ReactNode } from "react";
import { useConvexAuth } from "convex/react";

import {
  Button,
  HoldButton,
  KindBadge,
  RecoveryPrBanner,
  StatusBadge,
  StepRail,
  ThreeWayConflictModal,
  approveLabel,
  createStepPriceEstimator,
  formatUsd,
  needsHoldToApprove,
  planCostName,
  summarizePlanCost,
  type ChangeSetBundle,
  type ConflictResolution,
  type DagStep,
  type PrInboxItem,
  type ReconcileDecision,
  type SiktoTransport,
} from "@sikto/ui";
import { HEDRA_FIXTURE_PRICE_SOURCE } from "@sikto/registry";

import { displayName, useSiktoAuth } from "../lib/auth-client";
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
  /** The teammate who changes production while this pull request waits. */
  teammate?: ReactNode;
}

const AGENT_NAMES: Record<string, string> = {
  "billing-ops-agent": "the Billing Ops agent, built with Mastra",
  agent_hedra: "the Hedra campaign agent",
};

/** What a merged pull request did, in one line. */
function mergedSummary(steps: readonly DagStep[]): string {
  const ran = steps.filter((step) => step.status === "SUCCEEDED").length;
  const leftOut = steps.length - ran;
  const refundSkipped = steps.some(
    (step) =>
      step.action === "refunds.create" && step.status !== "SUCCEEDED",
  );
  return [
    `${ran} ${ran === 1 ? "step" : "steps"} ran${leftOut > 0 ? `, ${leftOut} left out` : ""}.`,
    ...(refundSkipped ? ["The customer was not refunded twice."] : []),
  ].join(" ");
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

function ApproveAsVisitor() {
  return (
    <span data-testid="approve-as" className="text-support text-ink-muted">
      You approve as a visitor
    </span>
  );
}

function ConvexApproveAs({ name }: { name: string | null }) {
  const { isAuthenticated } = useConvexAuth();
  return (
    <span data-testid="approve-as" className="text-support text-ink-muted">
      {isAuthenticated && name
        ? `You approve as ${name}`
        : "You approve as a visitor"}
    </span>
  );
}

export function HomeScreen({
  transport,
  data,
  actions,
  hedra,
  simulatedHedraEstimate,
  demoControls,
  teammate,
}: HomeScreenProps) {
  const { bundle } = data;
  const { role, user } = useSiktoAuth();
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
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
  const label = approveLabel(bundle?.changeSet.status, needsHold);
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

      <div className="space-y-4">

          {bundle ? (
            <>
              <section className="rounded-panel border border-line-hairline bg-surface-raised p-4">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="text-title font-medium leading-tight tracking-[-0.01em] text-ink-primary">
                      {bundle.changeSet.title}
                    </h2>
                    <p className="mt-1 text-support text-ink-muted">
                      {bundle.changeSet.kind === "REVERT" ||
                      bundle.changeSet.kind === "RECOVERY"
                        ? "Opened by Sikto"
                        : `Opened by ${AGENT_NAMES[bundle.changeSet.agentId] ?? bundle.changeSet.agentId}`}
                      .
                      {bundle.changeSet.status === "OPEN"
                        ? " Nothing runs until you approve."
                        : null}
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-1.5">
                    {bundle.changeSet.kind === "NORMAL" ? null : (
                      <KindBadge kind={bundle.changeSet.kind} />
                    )}
                    <StatusBadge status={bundle.changeSet.status} />
                  </div>
                </div>

                {bundle.changeSet.status === "MERGED" &&
                bundle.changeSet.kind === "NORMAL" ? (
                  <p
                    role="status"
                    data-testid="merged-summary"
                    className="mt-3 text-review font-medium text-ink-primary"
                  >
                    {mergedSummary(bundle.steps)}
                  </p>
                ) : null}

                <div className="mt-4 flex flex-wrap gap-2 empty:hidden">
                  {conflictRows.length > 0 ? (
                    <button
                      type="button"
                      onClick={() => setConflictOpen(true)}
                      className="inline-flex min-h-11 items-center rounded-control border border-role-production bg-surface-raised px-3 text-support font-medium text-role-production hover:bg-surface-hover"
                    >
                      Resolve conflict
                    </button>
                  ) : null}
                  {data.revert ? (
                    <button
                      type="button"
                      onClick={() => actions.onSelect(data.revert!.changeSetId)}
                      className="inline-flex min-h-11 items-center rounded-control border border-line-control bg-surface-raised px-3 text-support font-medium text-ink-primary hover:bg-surface-hover"
                    >
                      Open the undo pull request
                    </button>
                  ) : null}
                  {data.recovery ? (
                    <button
                      type="button"
                      onClick={() => actions.onOpenRecovery?.(data.recovery!.changeSetId)}
                      className="inline-flex min-h-11 items-center rounded-control border border-line-control bg-surface-raised px-3 text-support font-medium text-ink-primary hover:bg-surface-hover"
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
                  onResume={() => run(actions.onMerge, "Approved. Sikto checked production before it ran anything.")}
                  onRevert={actions.onRevert}
                />
              ) : null}

              {data.recovery && !isRecovery ? (
                <section className="rounded-panel border border-role-production/50 bg-surface-raised px-4 py-3 text-support text-ink-body">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <span>
                      <strong className="font-semibold text-role-production">
                        Recovery PR opened:
                      </strong>{" "}
                      {data.recovery.failedStepKey} failed; its dependent steps are
                      skipped.
                    </span>
                    {sentryEventId ? (
                      <a
                        href={buildSentryIssueUrl(sentryEventId)}
                        target="_blank"
                        rel="noreferrer noopener"
                        className="inline-flex min-h-11 items-center rounded-control border border-line-control bg-surface-raised px-3 text-support font-medium text-ink-primary hover:bg-surface-hover"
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

              {teammate}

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
                        ? "Step left out."
                        : "Step put back."
                      : "Step saved.",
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
                  }, "Step left out. Approve again to run the rest.")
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
                  }, "The agent read production again and opened this new plan.")
                }
                onClose={() => setConflictOpen(false)}
              />
            </>
          ) : (
            <p className="rounded-panel border border-dashed border-line-control bg-surface-canvas px-4 py-10 text-center text-support text-ink-muted">
              Select a pull request to review its changes.
            </p>
          )}
      </div>
        {bundle ? (
          <div className="fixed inset-x-0 bottom-0 z-40 border-t border-line-hairline bg-surface-canvas/95 backdrop-blur">
            <div className="mx-auto flex w-full max-w-6xl flex-wrap items-center gap-2 px-4 py-3">
              {needsHold ? (
                <HoldButton
                  disabled={busy || !canMerge}
                  onConfirm={() => void run(actions.onMerge, "Approved. Sikto checked production before it ran anything.")}
                >
                  {label}
                </HoldButton>
              ) : (
                <Button
                  variant="primary"
                  disabled={busy || !canMerge}
                  onClick={() => void run(actions.onMerge, "Approved. Sikto checked production before it ran anything.")}
                >
                  {label}
                </Button>
              )}
              {convexUrl ? (
                <ConvexApproveAs name={displayName(user)} />
              ) : (
                <ApproveAsVisitor />
              )}
              {bundle.changeSet.status === "MERGED" &&
              bundle.changeSet.kind !== "REVERT" &&
              bundle.steps.some(
                (step) =>
                  step.status === "SUCCEEDED" &&
                  step.reversibilityTier === "REVERSIBLE",
              ) ? (
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => void run(actions.onRevert, "The undo pull request is ready to review.")}
                  className="inline-flex min-h-11 items-center justify-center rounded-control border border-line-control bg-surface-raised px-4 py-2 text-body font-medium text-ink-primary hover:bg-surface-hover disabled:opacity-50"
                >
                  Undo what can be undone
                </button>
              ) : null}
              <span
                hidden={planCostSummary.totalUsd === 0}
                data-testid="merge-box-cost"
                className="flex flex-wrap items-center gap-2 text-support text-ink-body [&[hidden]]:hidden"
              >
                <span>{planCostName(bundle.steps)}</span>
                <span className="font-mono">
                  {formatUsd(planCostSummary.totalUsd)}
                </span>
                <span className="rounded-control border border-dashed border-line-control px-2 py-0.5 text-ink-muted">
                  {planCostSummary.label}
                </span>
              </span>
            </div>
          </div>
        ) : null}

    </div>
  );
}
