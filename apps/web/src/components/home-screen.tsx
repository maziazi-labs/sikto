import { useEffect, useMemo, useState } from "react";
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { HEDRA_FIXTURE_PRICE_SOURCE } from "@sikto/registry";

import {
  CommitDagLiveView,
  HedraConnectPanel,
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
import {
  createHedraEstimateInvoker,
  describeHedraPlanCost,
  HEDRA_VALIDATION_INPUT,
  HEDRA_VALIDATION_MODEL,
  useHedraKey,
} from "../lib/hedra-key";
import { canForceApply } from "../lib/rbac";
import { buildSentryIssueUrl } from "../lib/sentry-links";
import { useDemoSessionId } from "../lib/use-sandbox";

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
}

function errorMessage(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause);
}

export function HomeScreen({ transport, data, actions }: HomeScreenProps) {
  const { bundle } = data;
  const { role } = useSiktoAuth();
  const { demoSessionId } = useDemoSessionId();
  const productionUrl = demoSessionId
    ? `/production/${encodeURIComponent(demoSessionId)}`
    : null;
  const [conflictOpen, setConflictOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<string | null>(null);
  const [agentTrace, setAgentTrace] = useState<string | null>(null);
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  const invokeHedraEstimate = useMemo(
    () => (convexUrl ? createHedraEstimateInvoker(convexUrl) : undefined),
    [convexUrl],
  );
  const hedra = useHedraKey(invokeHedraEstimate);
  const simulatedHedraEstimate = useMemo(() => {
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
  }, []);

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

      <HedraConnectPanel
        mode={hedra.mode}
        estimate={hedra.estimate}
        simulatedEstimate={simulatedHedraEstimate}
        busy={hedra.busy}
        error={hedra.error}
        onConnect={hedra.connect}
        onDisconnect={hedra.disconnect}
      />

      {productionUrl && import.meta.env.VITE_CONVEX_URL ? (
        <ProductionDriftBanner demoSessionId={demoSessionId} />
      ) : null}

      <section className="grid gap-3 rounded-xl border border-zinc-200 bg-white p-4 shadow-sm sm:grid-cols-2">
        <div className="flex items-center gap-3 rounded-lg border border-zinc-200 p-3">
          {productionUrl ? (
            <ProductionQr url={productionUrl} />
          ) : null}
          <div className="min-w-0">
            <span className="block text-sm font-medium text-zinc-900">
              Real cross-tab production drift
            </span>
            <span className="block text-xs text-zinc-500">
              Edit live SaaS records in a second tab; the merge then blocks with
              a 3-way CAS conflict without refreshing this inbox.
            </span>
            {productionUrl ? (
              <a
                href={productionUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="mt-2 inline-flex items-center gap-1 text-xs font-semibold text-indigo-700 hover:underline"
              >
                Open production in a new tab ↗
              </a>
            ) : null}
          </div>
        </div>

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

      <div className="grid grid-cols-1 gap-6 lg:grid-cols-[minmax(0,20rem)_minmax(0,1fr)]">
        <aside className="min-w-0 space-y-3">
          <h2 className="text-sm font-semibold text-zinc-900">Business PR inbox</h2>
          <PrInboxList
            items={data.items}
            loading={data.loading}
            selectedChangeSetId={bundle?.changeSet.changeSetId}
            onSelect={(item) => actions.onSelect(item.changeSetId)}
          />
        </aside>

        <main className="min-w-0 space-y-4">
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
      </div>
    </div>
  );
}

// ponytail: self-contained QR encoder for byte URLs up to 134 chars (QR v6-L);
// if longer URLs are ever needed, extract a full QR library with versions 7-40.

const QR_GF_EXP = new Uint8Array(512);
const QR_GF_LOG = new Uint8Array(256);
{
  let value = 1;
  for (let i = 0; i < 255; i += 1) {
    QR_GF_EXP[i] = value;
    QR_GF_LOG[value] = i;
    value <<= 1;
    if (value & 0x100) value ^= 0x11d;
  }
  for (let i = 255; i < 512; i += 1) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
}

function qrGfMul(a: number, b: number): number {
  return a === 0 || b === 0 ? 0 : QR_GF_EXP[QR_GF_LOG[a] + QR_GF_LOG[b]]!;
}

function qrRsGenerator(degree: number): Uint8Array {
  let poly = [1];
  for (let i = 0; i < degree; i += 1) {
    const next = new Array<number>(poly.length + 1).fill(0);
    for (let j = 0; j < poly.length; j += 1) {
      next[j] ^= poly[j]!;
      next[j + 1] ^= qrGfMul(poly[j]!, QR_GF_EXP[i]!);
    }
    poly = next;
  }
  return Uint8Array.from(poly);
}

function qrRsRemainder(data: Uint8Array, degree: number): Uint8Array {
  const gen = qrRsGenerator(degree);
  const rem = new Uint8Array(degree);
  for (const byte of data) {
    const factor = byte ^ rem[0]!;
    rem.copyWithin(0, 1);
    rem[degree - 1] = 0;
    if (factor !== 0) {
      for (let i = 0; i < degree; i += 1) {
        rem[i] = rem[i]! ^ qrGfMul(gen[i + 1]!, factor);
      }
    }
  }
  return rem;
}

/** [total codewords, EC codewords per block, block count] for ECC level L. */
const QR_L_VERSIONS: readonly (readonly [number, number, number])[] = [
  [26, 7, 1],
  [44, 10, 1],
  [70, 15, 1],
  [100, 20, 1],
  [134, 26, 1],
  [172, 18, 2],
];

function qrFormatBits(mask: number): number {
  const data = (1 << 3) | mask; // ECC level L = 1
  let rem = data;
  for (let i = 0; i < 10; i += 1) rem = (rem << 1) ^ ((rem >>> 9) * 0x537);
  return ((data << 10) | rem) ^ 0x5412;
}

function qrMask(mask: number, x: number, y: number): boolean {
  switch (mask) {
    case 0:
      return (x + y) % 2 === 0;
    case 1:
      return y % 2 === 0;
    case 2:
      return x % 3 === 0;
    case 3:
      return (x + y) % 3 === 0;
    case 4:
      return (Math.floor(y / 2) + Math.floor(x / 3)) % 2 === 0;
    case 5:
      return ((x * y) % 2) + ((x * y) % 3) === 0;
    case 6:
      return (((x * y) % 2) + ((x * y) % 3)) % 2 === 0;
    default:
      return (((x + y) % 2) + ((x * y) % 3)) % 2 === 0;
  }
}

function qrPenalty(matrix: Int8Array, size: number): number {
  let penalty = 0;
  let dark = 0;
  for (let y = 0; y < size; y += 1) {
    let run = 1;
    for (let x = 1; x < size; x += 1) {
      const current = matrix[y * size + x]!;
      if (current === matrix[y * size + x - 1]!) {
        run += 1;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let x = 0; x < size; x += 1) {
    let run = 1;
    for (let y = 1; y < size; y += 1) {
      const current = matrix[y * size + x]!;
      if (current === matrix[(y - 1) * size + x]!) {
        run += 1;
      } else {
        if (run >= 5) penalty += 3 + (run - 5);
        run = 1;
      }
    }
    if (run >= 5) penalty += 3 + (run - 5);
  }
  for (let y = 0; y < size - 1; y += 1) {
    for (let x = 0; x < size - 1; x += 1) {
      const value = matrix[y * size + x]!;
      if (
        value === matrix[y * size + x + 1] &&
        value === matrix[(y + 1) * size + x] &&
        value === matrix[(y + 1) * size + x + 1]
      ) {
        penalty += 3;
      }
    }
  }
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      const bit = matrix[y * size + x]!;
      if (bit === 1) dark += 1;
      if (
        x + 6 < size &&
        bit === 1 &&
        matrix[y * size + x + 1] === 0 &&
        matrix[y * size + x + 2] === 1 &&
        matrix[y * size + x + 3] === 1 &&
        matrix[y * size + x + 4] === 1 &&
        matrix[y * size + x + 5] === 0 &&
        matrix[y * size + x + 6] === 1 &&
        (x === 0 || matrix[y * size + x - 1] === 0) &&
        (x + 7 >= size || matrix[y * size + x + 7] === 0)
      ) {
        penalty += 40;
      }
      if (
        y + 6 < size &&
        bit === 1 &&
        matrix[(y + 1) * size + x] === 0 &&
        matrix[(y + 2) * size + x] === 1 &&
        matrix[(y + 3) * size + x] === 1 &&
        matrix[(y + 4) * size + x] === 1 &&
        matrix[(y + 5) * size + x] === 0 &&
        matrix[(y + 6) * size + x] === 1 &&
        (y === 0 || matrix[(y - 1) * size + x] === 0) &&
        (y + 7 >= size || matrix[(y + 7) * size + x] === 0)
      ) {
        penalty += 40;
      }
    }
  }
  const ratio = Math.abs((dark * 20) / (size * size) - 10);
  return penalty + Math.floor(ratio / 5) * 10;
}

/** Build a scannable SVG QR code for a short URL (QR Model 2, byte mode, L). */
function qrSvg(url: string): { svg: string; size: number } | null {
  const payload = new TextEncoder().encode(url);
  const versionIndex = QR_L_VERSIONS.findIndex(
    ([total, ec, blocks]) => payload.length <= total - ec * blocks - 2,
  );
  if (versionIndex < 0) return null;
  const version = versionIndex + 1;
  const [total, ecPerBlock, blocks] = QR_L_VERSIONS[versionIndex]!;
  const dataCodewords = total - ecPerBlock * blocks;
  const size = version * 4 + 17;

  const bits: boolean[] = [];
  const pushBits = (value: number, length: number) => {
    for (let i = length - 1; i >= 0; i -= 1) bits.push(((value >>> i) & 1) === 1);
  };
  pushBits(0b0100, 4); // byte mode
  pushBits(payload.length, 8);
  for (const byte of payload) pushBits(byte, 8);
  const terminator = Math.min(4, dataCodewords * 8 - bits.length);
  for (let i = 0; i < terminator; i += 1) bits.push(false);
  while (bits.length % 8 !== 0) bits.push(false);
  const data = new Uint8Array(dataCodewords);
  for (let i = 0; i < bits.length / 8; i += 1) {
    let byte = 0;
    for (let j = 0; j < 8; j += 1) byte = (byte << 1) | (bits[i * 8 + j] ? 1 : 0);
    data[i] = byte;
  }
  for (let i = bits.length / 8, pad = 0xec; i < dataCodewords; i += 1, pad ^= 0xec ^ 0x11) {
    data[i] = pad;
  }

  const shortLen = Math.floor(dataCodewords / blocks);
  const longBlocks = dataCodewords % blocks;
  const blockData: Uint8Array[] = [];
  const blockEc: Uint8Array[] = [];
  let offset = 0;
  for (let b = 0; b < blocks; b += 1) {
    const length = shortLen + (b < longBlocks ? 1 : 0);
    const chunk = data.subarray(offset, offset + length);
    offset += length;
    blockData.push(chunk);
    blockEc.push(qrRsRemainder(chunk, ecPerBlock));
  }
  const codewords: number[] = [];
  const maxDataLen = shortLen + (longBlocks > 0 ? 1 : 0);
  for (let col = 0; col < maxDataLen; col += 1) {
    for (let b = 0; b < blocks; b += 1) {
      if (col < blockData[b]!.length) codewords.push(blockData[b]![col]!);
    }
  }
  for (let col = 0; col < ecPerBlock; col += 1) {
    for (let b = 0; b < blocks; b += 1) codewords.push(blockEc[b]![col]!);
  }

  const matrix = new Int8Array(size * size).fill(-1);
  const func = new Uint8Array(size * size);
  const setFunction = (x: number, y: number, dark: boolean) => {
    if (x < 0 || y < 0 || x >= size || y >= size) return;
    matrix[y * size + x] = dark ? 1 : 0;
    func[y * size + x] = 1;
  };
  const finder = (left: number, top: number) => {
    for (let dy = -1; dy <= 7; dy += 1) {
      for (let dx = -1; dx <= 7; dx += 1) {
        const x = left + dx;
        const y = top + dy;
        const dark =
          dx >= 0 &&
          dx <= 6 &&
          dy >= 0 &&
          dy <= 6 &&
          (dx === 0 || dx === 6 || dy === 0 || dy === 6 ||
            (dx >= 2 && dx <= 4 && dy >= 2 && dy <= 4));
        setFunction(x, y, dark);
      }
    }
  };
  finder(0, 0);
  finder(size - 7, 0);
  finder(0, size - 7);
  for (let i = 8; i < size - 8; i += 1) {
    setFunction(6, i, i % 2 === 0);
    setFunction(i, 6, i % 2 === 0);
  }
  if (version >= 2) {
    const center = size - 7;
    for (let dy = -2; dy <= 2; dy += 1) {
      for (let dx = -2; dx <= 2; dx += 1) {
        setFunction(
          center + dx,
          center + dy,
          Math.max(Math.abs(dx), Math.abs(dy)) !== 1,
        );
      }
    }
  }
  // Reserve format-information areas around the finders.
  for (let i = 0; i <= 8; i += 1) {
    if (i !== 6) {
      setFunction(8, i, false);
      setFunction(i, 8, false);
    }
  }
  for (let i = 0; i < 8; i += 1) {
    setFunction(size - 1 - i, 8, false);
    setFunction(8, size - 1 - i, false);
  }

  const placeData = (mask: number) => {
    const copy = Int8Array.from(matrix);
    let bitIndex = 0;
    let upward = true;
    for (let right = size - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      for (let vert = 0; vert < size; vert += 1) {
        const y = upward ? size - 1 - vert : vert;
        for (let dx = 0; dx < 2; dx += 1) {
          const x = right - dx;
          if (func[y * size + x]) continue;
          let dark = false;
          if (bitIndex < codewords.length * 8) {
            dark = ((codewords[bitIndex >>> 3]! >>> (7 - (bitIndex & 7))) & 1) === 1;
            bitIndex += 1;
          }
          if (qrMask(mask, x, y)) dark = !dark;
          copy[y * size + x] = dark ? 1 : 0;
        }
      }
      upward = !upward;
    }
    const format = qrFormatBits(mask);
    const bit = (index: number) => ((format >>> index) & 1) === 1;
    for (let i = 0; i <= 5; i += 1) copy[i * size + 8] = bit(i) ? 1 : 0;
    copy[7 * size + 8] = bit(6) ? 1 : 0;
    copy[8 * size + 8] = bit(7) ? 1 : 0;
    copy[8 * size + 7] = bit(8) ? 1 : 0;
    for (let i = 9; i < 15; i += 1) copy[(14 - i) * size + 8] = bit(i) ? 1 : 0;
    for (let i = 0; i < 8; i += 1) copy[8 * size + (size - 1 - i)] = bit(i) ? 1 : 0;
    for (let i = 8; i < 15; i += 1) copy[(size - 15 + i) * size + 8] = bit(i) ? 1 : 0;
    copy[(size - 8) * size + 8] = 1;
    return copy;
  };

  let bestMask = 0;
  let bestPenalty = Number.POSITIVE_INFINITY;
  let bestMatrix = matrix;
  for (let mask = 0; mask < 8; mask += 1) {
    const candidate = placeData(mask);
    const penalty = qrPenalty(candidate, size);
    if (penalty < bestPenalty) {
      bestPenalty = penalty;
      bestMask = mask;
      bestMatrix = candidate;
    }
  }
  const quiet = size + 8;
  let path = "";
  for (let y = 0; y < size; y += 1) {
    for (let x = 0; x < size; x += 1) {
      if (bestMatrix[y * size + x] === 1) {
        path += `M${x + 4} ${y + 4}h1v1h-1z`;
      }
    }
  }
  return {
    svg: `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${quiet} ${quiet}" shape-rendering="crispEdges"><rect width="${quiet}" height="${quiet}" fill="#fff"/><path d="${path}" fill="#000"/></svg>`,
    size: quiet,
  };
}

const productionForSessionRef = makeFunctionReference<
  "query",
  { demoSessionId: string },
  Array<{
    fields: Record<string, unknown>;
    baseline: Record<string, unknown>;
  }>
>("sandboxProduction:getForSession");

function ProductionDriftBanner({ demoSessionId }: { demoSessionId: string }) {
  const records = useQuery(productionForSessionRef, { demoSessionId });
  const driftedFields = (records ?? []).flatMap((record) =>
    Object.entries(record.baseline)
      .filter(
        ([field, value]) =>
          JSON.stringify(value) !== JSON.stringify(record.fields[field]),
      )
      .map(([field]) => field),
  );
  if (driftedFields.length === 0) return null;
  return (
    <p
      role="alert"
      className="rounded-lg border border-red-300 bg-red-50 px-4 py-2 text-xs text-red-800"
    >
      Production drift detected ({driftedFields.join(", ")}) — merge will block
      with a 3-way CAS conflict.
    </p>
  );
}

function ProductionQr({ url }: { url: string }) {
  const [origin, setOrigin] = useState("");
  useEffect(() => setOrigin(window.location.origin), []);
  const absoluteUrl = origin ? `${origin}${url}` : url;
  const qr = useMemo(() => qrSvg(absoluteUrl), [absoluteUrl]);
  if (!qr) return null;
  return (
    <div
      className="h-24 w-24 shrink-0 rounded-lg border border-zinc-200 bg-white p-1"
      title={`Open ${absoluteUrl} on a phone to test real cross-tab drift`}
      // The SVG is generated locally from a plain URL, never from external HTML.
      dangerouslySetInnerHTML={{ __html: qr.svg }}
    />
  );
}
