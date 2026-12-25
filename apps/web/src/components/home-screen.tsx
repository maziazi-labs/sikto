import { useEffect, useMemo, useState } from "react";

import {
  CommitDagLiveView,
  InlineStepEditor,
  KindBadge,
  PlanHashChip,
  PointOfNoReturnBarrier,
  PrInboxList,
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
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function HomeScreen({ transport, data, actions }: HomeScreenProps) {
  const { bundle } = data;
  const { role } = useSiktoAuth();
  const [conflictOpen, setConflictOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [agentTrace, setAgentTrace] = useState<string | null>(null);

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
    <div className="space-y-6">
      <section className="overflow-hidden rounded-2xl border border-zinc-200 bg-gradient-to-br from-zinc-950 via-zinc-900 to-indigo-950 px-6 py-8 text-white shadow-sm">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-indigo-300">
          Sikto · Business PRs for AI agents
        </p>
        <h1 className="mt-2 max-w-3xl text-3xl font-semibold tracking-tight">
          Review every agent mutation like a pull request — in under 10 seconds.
        </h1>
        <p className="mt-3 max-w-3xl text-sm text-zinc-300">
          Stage SaaS changes in a copy-on-write overlay, see the semantic diff,
          cross the irreversible barrier deliberately, and merge with CAS
          protection. Run the billing agent below; no API key or signup needed.
        </p>
        <div className="mt-5 flex flex-wrap items-center gap-3">
          <button
            type="button"
            disabled={busy}
            onClick={() =>
              run(async () => {
                const summary = await actions.onRunAgent();
                if (summary) {
                  setAgentTrace(
                    `Billing agent run completed · ${
                      summary.mode === "live" ? "live model" : "deterministic mock model"
                    } · ${summary.durationMs} ms`,
                  );
                  setMessage(
                    `Billing agent staged ${summary.stepCount} steps as one Business PR.`,
                  );
                } else {
                  setAgentTrace("Billing agent run completed");
                }
              })
            }
            className="rounded-lg bg-white px-4 py-2 text-sm font-semibold text-zinc-900 hover:bg-zinc-100 disabled:opacity-50"
          >
            Run Billing Agent (Mastra)
          </button>
          <a
            href="/docs"
            className="rounded-lg border border-white/25 px-4 py-2 text-sm font-medium text-white hover:bg-white/10"
          >
            Quickstart
          </a>
          <span className="font-mono text-[11px] text-zinc-400">
            {agentTrace ?? "zero-key · offline simulator · Sentry wired"}
          </span>
        </div>
      </section>

      {message ? (
        <p
          role="status"
          className="rounded-lg border border-zinc-200 bg-white px-4 py-3 text-xs text-zinc-700 shadow-sm"
        >
          {message}
        </p>
      ) : null}

      <section className="grid gap-3 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm sm:grid-cols-2">
        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3 hover:bg-zinc-50">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 rounded border-zinc-300 text-indigo-600"
            checked={data.simulatedDrift}
            disabled={busy}
            onChange={(event) => {
              const enabled = event.currentTarget.checked;
              void run(
                () => actions.onToggleDrift(enabled),
                enabled
                  ? "Production drift enabled. Merge will block with a 3-way conflict."
                  : "Production drift disabled.",
              );
            }}
          />
          <span>
            <span className="block text-sm font-medium text-zinc-900">
              Simulate Production Drift
            </span>
            <span className="block text-xs text-zinc-500">
              Change `charge.amount_refunded` behind the agent snapshot.
            </span>
          </span>
        </label>

        <label className="flex cursor-pointer items-start gap-3 rounded-lg border border-zinc-200 p-3 hover:bg-zinc-50">
          <input
            type="checkbox"
            className="mt-0.5 h-4 w-4 rounded border-zinc-300 text-indigo-600"
            checked={data.simulatedFailureStepKey === "step_3"}
            disabled={busy}
            onChange={(event) => {
              const enabled = event.currentTarget.checked;
              void run(
                () => actions.onToggleFailure(enabled),
                enabled
                  ? "Step 3 failure enabled. Merge will fail and spawn a Recovery PR."
                  : "Step 3 failure disabled.",
              );
            }}
          />
          <span>
            <span className="block text-sm font-medium text-zinc-900">
              Simulate Step 3 Failure
            </span>
            <span className="block text-xs text-zinc-500">
              Fail the refund dispatch, capture it in Sentry, skip the email.
            </span>
          </span>
        </label>
      </section>

      <div className="grid gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <aside className="space-y-3">
          <h2 className="text-sm font-semibold text-zinc-900">Business PR inbox</h2>
          <PrInboxList
            items={data.items}
            selectedChangeSetId={bundle?.changeSet.changeSetId}
            onSelect={(item) => actions.onSelect(item.changeSetId)}
          />
        </aside>

        <main className="space-y-4">
          {bundle ? (
            <>
              <section className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
                <div className="flex flex-wrap items-start justify-between gap-3">
                  <div className="min-w-0">
                    <h2 className="truncate text-lg font-semibold text-zinc-900">
                      {bundle.changeSet.title}
                    </h2>
                    <p className="mt-1 font-mono text-[11px] text-zinc-500">
                      {bundle.changeSet.changeSetId} · {bundle.changeSet.agentId} ·{" "}
                      {bundle.changeSet.targetEnvironment}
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
                  <button
                    type="button"
                    disabled={busy || !canMerge}
                    onClick={() => void run(actions.onMerge, "Merge started.")}
                    className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-zinc-800 disabled:cursor-not-allowed disabled:opacity-40"
                  >
                    Merge
                  </button>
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

              <SemanticDiffViewer
                diff={bundle.diff}
                {...(bundle.changeSet.estimatedCostUsd !== undefined
                  ? { estimatedCostUsd: bundle.changeSet.estimatedCostUsd }
                  : {})}
                costNote={data.simulatedDrift ? "production drift detected" : undefined}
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
      </div>
    </div>
  );
}
