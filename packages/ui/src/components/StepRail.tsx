import { Fragment, useEffect, useMemo, useState } from "react";

import { cx } from "../lib/cx";
import { formatTimestamp, formatUsd } from "../lib/format";
import {
  NO_OLD_VALUE,
  blockedDependencies,
  blockedStepKeys,
  describeRecoveryFinished,
  describeStepSystem,
  describeStepTitle,
  describeStepWarning,
  editableFieldsForStep,
  estimateStepCost,
  isHedraStep,
  isSimulatedOutput,
  planCostName,
  presentStepValues,
  stepNumber,
  summarizePlanCost,
  type HedraStepPriceEstimator,
  type StepCostEstimate,
} from "../lib/step-copy";
import type { ApprovalEvent, DagStep, ReadSnapshot } from "../models";
import type { StepRevision } from "../transport";
import {
  TIER_LABEL,
  type ChangeSetKind,
  type ChangeSetStatus,
} from "../types";

export interface StepRailProps {
  /** Id of the PR being reviewed, shown under Plan details. */
  changeSetId?: string;
  /** `RECOVERY` lists only the failed step and names finished ones. */
  kind?: ChangeSetKind;
  /** Status of the PR; `COMMITTING` marks the live merge state. */
  status?: ChangeSetStatus;
  /** Plan revision, shown as `Plan v1` and advanced after each save. */
  revision?: number;
  /** Plan hash, kept under Plan details. */
  planHash?: string;
  /** Steps of the plan, rendered in `orderIndex` order. */
  steps: DagStep[];
  /** Steps of the parent PR, used to name finished steps in a recovery. */
  parentSteps?: DagStep[];
  /** Read-set snapshots captured when the agent looked (F3). */
  readSnapshots?: ReadSnapshot[];
  /** Approval events of the PR (F3). */
  approvals?: ApprovalEvent[];
  /**
   * Saves an edit or an omission. Called with the step key and a patch
   * relative to that step; returns the new plan revision and hash.
   */
  onEditStep?: (
    stepKey: string,
    patch: { args?: Record<string, unknown>; omitted?: boolean },
  ) => Promise<StepRevision | void> | void;
  /** Prices Hedra steps; defaults to the simulated fixture table. */
  estimateHedra?: HedraStepPriceEstimator;
  /** Hide the edit and leave-out controls. */
  readOnly?: boolean;
  className?: string;
}

const BARRIER_LABEL = "Cannot be undone after this line";

const EDIT_FIELD_LABELS: Record<string, string> = {
  quality: "Quality",
  count: "Count",
  prompt: "Prompt",
  to: "To",
  subject: "Subject",
  body: "Message",
};

function statusLabel(step: DagStep): string {
  if (step.omitted) return "Left out";
  switch (step.status) {
    case "DISPATCHING":
      return "Running";
    case "SUCCEEDED":
      return "Done";
    case "FAILED":
    case "AMBIGUOUS":
      return "Failed";
    case "SKIPPED":
      return "Not run";
    default:
      return "Waiting";
  }
}

function statusClass(step: DagStep): string {
  if (step.omitted) return "text-ink-muted";
  switch (step.status) {
    case "DISPATCHING":
      return "text-role-agent";
    case "SUCCEEDED":
      return "text-ink-primary";
    case "FAILED":
    case "AMBIGUOUS":
      return "text-role-permanent";
    case "SKIPPED":
      return "text-ink-muted";
    default:
      return "text-ink-body";
  }
}

/** `[MOT-04]` Colour of the vertical beam from the real step status. */
function railFillClass(
  step: DagStep,
  omitted: boolean,
  blocked: boolean,
): string | null {
  if (omitted || blocked) return null;
  switch (step.status) {
    case "SUCCEEDED":
      return "bg-ink-primary";
    case "DISPATCHING":
      return "bg-role-agent";
    case "FAILED":
    case "AMBIGUOUS":
      return "bg-role-permanent";
    default:
      return null;
  }
}

function argText(value: unknown): string {
  if (value === undefined || value === null) return "";
  return typeof value === "string" ? value : String(value);
}

function isNumericField(field: string, value: unknown): boolean {
  return field === "count" || field === "duration" || typeof value === "number";
}

function StepValues({
  lines,
}: {
  lines: ReturnType<typeof presentStepValues>;
}) {
  if (lines.length === 0) {
    return (
      <p className="text-support text-ink-muted">No field changes recorded.</p>
    );
  }
  return (
    <ul className="space-y-1.5" aria-label="Old and new values">
      {lines.map((line) => (
        <li
          key={line.path}
          data-field-path={line.path}
          data-raw-field={line.known ? undefined : "true"}
          className="flex flex-wrap items-baseline gap-x-3 gap-y-1"
        >
          <span
            className={cx(
              "text-support",
              line.known ? "text-ink-body" : "font-mono text-ink-muted",
            )}
          >
            {line.label}
          </span>
          <span className="flex flex-wrap items-baseline gap-2 font-mono text-[13px] leading-5">
            {line.before === NO_OLD_VALUE ? null : (
              <>
                <span
                  data-value="before"
                  className="text-ink-muted"
                  title="When the agent looked"
                >
                  {line.before}
                </span>
                <span aria-hidden="true" className="text-ink-muted">
                  →
                </span>
              </>
            )}
            <span
              data-value="after"
              className="font-medium text-ink-primary"
              title="The agent wants"
            >
              {line.after}
            </span>
          </span>
        </li>
      ))}
    </ul>
  );
}

/**
 * One ordered list of the steps of a PR.
 *
 * Each row carries the plain title, the system it touches, its old and new
 * values, its live status, its cost, and its own edit and leave-out controls.
 * The point of no return is a hatched line inside the list, between the last
 * reversible step and the first irreversible one.
 */
export function StepRail(props: StepRailProps) {
  const {
    changeSetId,
    kind = "NORMAL",
    status,
    revision,
    planHash,
    steps,
    parentSteps,
    readSnapshots,
    approvals,
    onEditStep,
    estimateHedra,
    readOnly = false,
    className,
  } = props;

  const [planRevision, setPlanRevision] = useState<number | undefined>(revision);
  const [planHashState, setPlanHashState] = useState<string | undefined>(planHash);
  const [editingKey, setEditingKey] = useState<string | null>(null);
  const [drafts, setDrafts] = useState<Record<string, Record<string, string>>>({});
  const [busyKey, setBusyKey] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    setPlanRevision(revision);
  }, [revision]);

  useEffect(() => {
    setPlanHashState(planHash);
  }, [planHash]);

  const orderedSteps = useMemo(() => {
    const sorted = [...steps].sort((a, b) => a.orderIndex - b.orderIndex);
    if (kind !== "RECOVERY") return sorted;
    // A recovery lists only the step that failed. The parent PR knows which
    // step failed; a recovery of a reconciled step falls back to its own
    // failure markers, then to the first step.
    const failedInParent = new Set(
      (parentSteps ?? [])
        .filter(
          (step) => step.status === "FAILED" || step.status === "AMBIGUOUS",
        )
        .map((step) => step.stepKey),
    );
    const fromParent = sorted.filter((step) =>
      failedInParent.has(step.stepKey),
    );
    if (fromParent.length > 0) return fromParent;
    const failed = sorted.filter(
      (step) => step.status === "FAILED" || step.status === "AMBIGUOUS",
    );
    if (failed.length > 0) return failed;
    const flagged = sorted.filter(
      (step) => step.errorSummary || step.sentryEventId,
    );
    if (flagged.length > 0) return flagged;
    return sorted.slice(0, 1);
  }, [kind, parentSteps, steps]);

  const firstIrreversibleIndex = useMemo(
    () =>
      orderedSteps.findIndex(
        (step) => step.reversibilityTier === "IRREVERSIBLE_OUTBOX",
      ),
    [orderedSteps],
  );

  const planCost = useMemo(
    () => summarizePlanCost(steps, estimateHedra),
    [estimateHedra, steps],
  );

  const blocked = useMemo(() => blockedStepKeys(steps), [steps]);

  const recoveryNote =
    kind === "RECOVERY" ? describeRecoveryFinished(parentSteps ?? []) : null;

  const resultSources = useMemo(
    () => (parentSteps ? [...steps, ...parentSteps] : steps),
    [parentSteps, steps],
  );

  function applyRevision(result: StepRevision | void) {
    if (result && typeof result === "object" && "revision" in result) {
      setPlanRevision(result.revision);
      if (typeof result.planHash === "string") {
        setPlanHashState(result.planHash);
      }
    }
  }

  function toggleEditor(step: DagStep) {
    setError(null);
    if (editingKey === step.stepKey) {
      setEditingKey(null);
      return;
    }
    const fields = editableFieldsForStep(step);
    const initial: Record<string, string> = {};
    for (const field of fields) {
      initial[field] = argText(step.args?.[field]);
    }
    setDrafts((current) => ({ ...current, [step.stepKey]: initial }));
    setEditingKey(step.stepKey);
  }

  async function saveEdit(step: DagStep) {
    if (!onEditStep) return;
    const fields = editableFieldsForStep(step);
    const draft = drafts[step.stepKey] ?? {};
    const nextArgs: Record<string, unknown> = { ...(step.args ?? {}) };
    for (const field of fields) {
      const text = draft[field] ?? argText(step.args?.[field]);
      if (isNumericField(field, step.args?.[field])) {
        const parsed = Number(text);
        if (text.trim() === "" || !Number.isFinite(parsed)) {
          setError(`"${field}" must be a finite number`);
          return;
        }
        nextArgs[field] = parsed;
      } else {
        nextArgs[field] = text;
      }
    }
    setBusyKey(step.stepKey);
    setError(null);
    try {
      const result = await onEditStep(step.stepKey, { args: nextArgs });
      applyRevision(result);
      setEditingKey(null);
      setDrafts((current) => {
        const next = { ...current };
        delete next[step.stepKey];
        return next;
      });
    } catch (cause: unknown) {
      setError(
        cause instanceof Error ? cause.message : "Could not save the step.",
      );
    } finally {
      setBusyKey(null);
    }
  }

  async function toggleOmitted(step: DagStep) {
    if (!onEditStep) return;
    setBusyKey(step.stepKey);
    setError(null);
    try {
      const result = await onEditStep(step.stepKey, { omitted: !step.omitted });
      applyRevision(result);
    } catch (cause: unknown) {
      setError(
        cause instanceof Error ? cause.message : "Could not change this step.",
      );
    } finally {
      setBusyKey(null);
    }
  }

  function renderStep(step: DagStep, index: number) {
    const number = stepNumber(step.stepKey) ?? index + 1;
    const title = describeStepTitle(step);
    const system = describeStepSystem(step.connector);
    const lines = presentStepValues({
      stepKey: step.stepKey,
      connector: step.connector,
      action: step.action,
      status: step.status,
      ...(step.productionResourceId
        ? { productionResourceId: step.productionResourceId }
        : {}),
      ...(step.symbolicHandle ? { symbolicHandle: step.symbolicHandle } : {}),
      ...(step.args ? { args: step.args } : {}),
      ...(step.diff ? { diff: step.diff } : {}),
      ...(readSnapshots ? { readSnapshots } : {}),
      steps: resultSources,
    });
    const cost: StepCostEstimate | undefined = estimateStepCost(
      {
        stepKey: step.stepKey,
        connector: step.connector,
        action: step.action,
        ...(step.args ? { args: step.args } : {}),
        ...(step.omitted ? { omitted: true } : {}),
        ...(step.estimatedCostUsd !== undefined
          ? { estimatedCostUsd: step.estimatedCostUsd }
          : {}),
      },
      estimateHedra,
    );
    const fields = editableFieldsForStep(step);
    const canEdit = Boolean(onEditStep) && !readOnly && fields.length > 0;
    const canOmit = Boolean(onEditStep) && !readOnly;
    const editing = editingKey === step.stepKey;
    const draft = drafts[step.stepKey] ?? {};
    const busy = busyKey === step.stepKey;
    const warning = step.lossyWarning ?? describeStepWarning(step);
    const omittedDependencies = blockedDependencies(steps, step.stepKey);
    const dependencyBlocked = !step.omitted && blocked.has(step.stepKey);
    const cannotRestore =
      Boolean(step.omitted) && omittedDependencies.length > 0;
    const blockedLabel = omittedDependencies.join(", ");
    const stateLabel = step.omitted
      ? "Left out"
      : dependencyBlocked
        ? "Not run"
        : statusLabel(step);
    const stateClass =
      step.omitted || dependencyBlocked
        ? "text-ink-muted"
        : statusClass(step);
    const railFill = railFillClass(
      step,
      Boolean(step.omitted),
      dependencyBlocked,
    );

    return (
      <li
        key={step.stepKey}
        data-step-key={step.stepKey}
        data-step-status={step.status}
        data-omitted={step.omitted ? "true" : "false"}
        className={cx("space-y-2 px-4 py-4", step.omitted && "opacity-60")}
      >
        <div className="flex items-start gap-3">
          <div className="flex flex-col items-center self-stretch">
            <span
              aria-hidden="true"
              data-testid={`step-number-${step.stepKey}`}
              className="flex h-7 w-7 shrink-0 items-center justify-center rounded-full border border-line-control font-mono text-[12px] text-ink-primary"
            >
              {number}
            </span>
            <span
              aria-hidden="true"
              data-rail-step={step.stepKey}
              data-rail-status={step.omitted ? "OMITTED" : step.status}
              className="relative mt-1 block w-px flex-1 overflow-hidden bg-line-hairline"
            >
              <span
                className={cx(
                  "absolute inset-0 block origin-top transition-transform duration-[var(--ds-duration-base)] ease-out motion-reduce:transition-none",
                  railFill ? cx(railFill, "scale-y-100") : "bg-ink-primary scale-y-0",
                )}
              />
            </span>
          </div>
          <div className="min-w-0 flex-1 space-y-2">
            <div className="flex flex-wrap items-baseline gap-x-3 gap-y-1">
              <h3 className="text-review font-semibold text-ink-primary">
                {title}
              </h3>
              <span className="text-support text-ink-muted">{system}</span>
              <span
                data-testid={`step-status-${step.stepKey}`}
                className={cx("text-support font-medium", stateClass)}
              >
                {stateLabel}
              </span>
            </div>

            <StepValues lines={lines} />

            {warning ? (
              <p className="text-support text-role-production">{warning}</p>
            ) : null}

            {cost ? (
              <p
                data-step-cost={cost.costUsd.toFixed(2)}
                className="flex flex-wrap items-center gap-2 text-support text-ink-body"
              >
                {isHedraStep(step) ? null : <span>Stripe fee</span>}
                <span className="font-mono">{formatUsd(cost.costUsd)}</span>
                <span className="rounded-control border border-dashed border-line-control px-2 py-0.5 text-ink-muted">
                  {cost.label}
                </span>
              </p>
            ) : null}

            {step.productionResourceId ? (
              <p
                data-step-result={step.productionResourceId}
                className="font-mono text-[12px] text-ink-body"
              >
                Result {step.productionResourceId}
              </p>
            ) : null}
            {step.hedraJobId ? (
              <p className="font-mono text-[12px] text-ink-muted">
                Job {step.hedraJobId}
                {step.hedraJobStatus ? ` · ${step.hedraJobStatus}` : ""}
              </p>
            ) : null}
            {step.outputUrl ? (
              <p className="text-support text-ink-muted">
                {isSimulatedOutput(step.outputUrl) ? (
                  "Simulated run: Hedra made no file and charged nothing."
                ) : (
                  <a
                    href={step.outputUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="text-role-agent underline underline-offset-2"
                  >
                    View the generated output
                  </a>
                )}
              </p>
            ) : null}
            {step.errorSummary ? (
              <p
                role="alert"
                data-step-error={step.stepKey}
                className="flex flex-wrap items-center gap-2 text-support text-role-permanent"
              >
                <span>{step.errorSummary}</span>
                {step.sentryUrl ? (
                  <a
                    href={step.sentryUrl}
                    target="_blank"
                    rel="noreferrer noopener"
                    className="underline underline-offset-2"
                  >
                    View Sentry issue ↗
                  </a>
                ) : null}
              </p>
            ) : null}
            {step.omitted ? (
              <p className="text-support text-ink-muted">
                This step is left out of the plan and is not paid for.
              </p>
            ) : null}
            {cannotRestore ? (
              <p
                data-testid={`step-blocked-${step.stepKey}`}
                className="text-support text-ink-muted"
              >
                Put {blockedLabel} back first.
              </p>
            ) : null}
            {dependencyBlocked ? (
              <p
                data-testid={`step-blocked-${step.stepKey}`}
                className="text-support text-ink-muted"
              >
                Put {blockedLabel} back to run this step. The merge will skip
                it until then.
              </p>
            ) : null}

            {canEdit || canOmit ? (
              <div className="flex flex-wrap items-center gap-2">
                {canEdit ? (
                  <button
                    type="button"
                    onClick={() => toggleEditor(step)}
                    className="inline-flex min-h-11 items-center rounded-control border border-line-control bg-surface-raised px-3 text-support font-medium text-ink-primary hover:bg-surface-hover"
                  >
                    {editing ? "Close editor" : "Edit"}
                  </button>
                ) : null}
                {canOmit ? (
                  <button
                    type="button"
                    disabled={busy || cannotRestore}
                    title={
                      cannotRestore
                        ? `Put ${blockedLabel} back first.`
                        : undefined
                    }
                    onClick={() => {
                      void toggleOmitted(step);
                    }}
                    className="inline-flex min-h-11 items-center rounded-control border border-line-control bg-surface-raised px-3 text-support font-medium text-ink-primary hover:bg-surface-hover disabled:cursor-not-allowed disabled:opacity-50"
                  >
                    {step.omitted ? "Put it back" : "Leave out"}
                  </button>
                ) : null}
              </div>
            ) : null}

            {editing ? (
              <div
                role="group"
                className="space-y-3 rounded-panel border border-line-hairline bg-surface-raised p-3"
                aria-label={`Edit ${step.stepKey}`}
              >
                {fields.map((field) => {
                  const label = EDIT_FIELD_LABELS[field] ?? field;
                  const inputId = `step-rail-${step.stepKey}-${field}`;
                  const value = draft[field] ?? argText(step.args?.[field]);
                  const numeric = isNumericField(field, step.args?.[field]);
                  return (
                    <div key={field} className="flex flex-col gap-1">
                      <label
                        htmlFor={inputId}
                        className="text-support font-medium text-ink-body"
                      >
                        {label}
                      </label>
                      {field === "prompt" || field === "body" ? (
                        <textarea
                          id={inputId}
                          rows={3}
                          value={value}
                          onChange={(event) =>
                            setDrafts((current) => ({
                              ...current,
                              [step.stepKey]: {
                                ...(current[step.stepKey] ?? {}),
                                [field]: event.target.value,
                              },
                            }))
                          }
                          className="w-full resize-y rounded-control border border-line-control bg-surface-canvas px-2 py-1.5 text-support text-ink-primary outline-none focus-visible:border-role-agent"
                        />
                      ) : (
                        <input
                          id={inputId}
                          type={numeric ? "number" : "text"}
                          min={numeric ? 0 : undefined}
                          value={value}
                          onChange={(event) =>
                            setDrafts((current) => ({
                              ...current,
                              [step.stepKey]: {
                                ...(current[step.stepKey] ?? {}),
                                [field]: event.target.value,
                              },
                            }))
                          }
                          className="w-full rounded-control border border-line-control bg-surface-canvas px-2 py-1.5 text-support text-ink-primary outline-none focus-visible:border-role-agent"
                        />
                      )}
                    </div>
                  );
                })}
                <button
                  type="button"
                  disabled={busy}
                  onClick={() => {
                    void saveEdit(step);
                  }}
                  className="inline-flex min-h-11 items-center rounded-control bg-ink-primary px-4 text-support font-medium text-ink-on-slab hover:bg-ink-body disabled:cursor-not-allowed disabled:opacity-50"
                >
                  {busy ? "Saving…" : "Save step"}
                </button>
              </div>
            ) : null}
          </div>
        </div>
      </li>
    );
  }

  return (
    <section
      className={cx("space-y-3", className)}
      aria-label="Steps"
      data-testid="step-rail"
      data-plan-cost={planCost.totalUsd.toFixed(2)}
    >
      <header className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h2 className="text-body font-semibold text-ink-primary">Steps</h2>
          <p className="text-support text-ink-muted">
            What the agent wants to do, in order.
          </p>
        </div>
        <div className="flex flex-wrap items-center gap-2 text-support">
          {planRevision !== undefined ? (
            <span
              data-testid="plan-version"
              data-revision={planRevision}
              className="rounded-control border border-line-control px-2 py-0.5 font-mono text-[12px] text-ink-body"
            >
              Plan v{planRevision}
            </span>
          ) : null}
          {planCost.totalUsd > 0 ? (
            <span className="text-ink-muted">
              {planCostName(steps)}{" "}
              <span className="font-mono">{formatUsd(planCost.totalUsd)}</span>{" "}
              · {planCost.label}
            </span>
          ) : null}
        </div>
      </header>

      {error ? (
        <p
          role="alert"
          className="rounded-panel border border-role-permanent/50 bg-surface-raised px-3 py-2 text-support text-role-permanent"
        >
          {error}
        </p>
      ) : null}

      {recoveryNote ? (
        <p
          data-testid="recovery-finished"
          className="rounded-panel border border-line-hairline bg-surface-raised px-4 py-3 text-support text-ink-body"
        >
          {recoveryNote} This recovery lists only the step that failed.
        </p>
      ) : null}

      <ol
        className="divide-y divide-line-hairline overflow-hidden rounded-panel border border-line-hairline bg-surface-canvas"
        aria-live={status === "COMMITTING" ? "polite" : undefined}
      >
        {orderedSteps.length === 0 ? (
          <li className="px-4 py-6 text-support text-ink-muted">
            No steps in this pull request.
          </li>
        ) : null}
        {orderedSteps.map((step, index) => (
          <Fragment key={step.stepKey}>
            {index === firstIrreversibleIndex ? (
              <li
                data-testid="step-rail-barrier"
                className="bg-surface-canvas px-4 py-2"
              >
                <div
                  role="separator"
                  aria-label="Point of no return"
                  className="flex items-center gap-3"
                >
                  <span
                    aria-hidden="true"
                    className="h-1 flex-1"
                    style={{
                      backgroundImage:
                        "repeating-linear-gradient(135deg, var(--ds-role-permanent) 0 2px, transparent 2px 7px)",
                    }}
                  />
                  <span className="shrink-0 text-support font-semibold text-role-permanent">
                    {BARRIER_LABEL}
                  </span>
                  <span
                    aria-hidden="true"
                    className="h-1 flex-1"
                    style={{
                      backgroundImage:
                        "repeating-linear-gradient(135deg, var(--ds-role-permanent) 0 2px, transparent 2px 7px)",
                    }}
                  />
                </div>
              </li>
            ) : null}
            {renderStep(step, index)}
          </Fragment>
        ))}
      </ol>

      <details
        data-testid="plan-details"
        className="rounded-panel border border-line-hairline bg-surface-raised px-4 py-3 text-support text-ink-body"
      >
        <summary className="cursor-pointer font-medium text-ink-primary">
          Plan details
        </summary>
        <div className="mt-3 space-y-3">
          <dl className="grid gap-1 font-mono text-[12px] text-ink-muted">
            {changeSetId ? (
              <div className="flex flex-wrap gap-2">
                <dt>Change set</dt>
                <dd>{changeSetId}</dd>
              </div>
            ) : null}
            {planHashState ? (
              <div className="flex flex-wrap gap-2">
                <dt>planHash</dt>
                <dd title={planHashState}>{planHashState}</dd>
              </div>
            ) : null}
            {planRevision !== undefined ? (
              <div className="flex flex-wrap gap-2">
                <dt>Revision</dt>
                <dd>v{planRevision}</dd>
              </div>
            ) : null}
          </dl>

          {readSnapshots && readSnapshots.length > 0 ? (
            <div data-testid="plan-snapshots">
              <h4 className="text-support font-medium text-ink-primary">
                When the agent looked
              </h4>
              <ul className="mt-1 space-y-1 font-mono text-[12px] text-ink-muted">
                {readSnapshots.map((snapshot, index) => (
                  <li key={`${snapshot.resourceId}-${index}`}>
                    {snapshot.connector} · {snapshot.resourceType}{" "}
                    {snapshot.resourceId} · captured{" "}
                    {formatTimestamp(snapshot.capturedAt)}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          {approvals && approvals.length > 0 ? (
            <div data-testid="plan-approvals">
              <h4 className="text-support font-medium text-ink-primary">
                Approvals
              </h4>
              <ul className="mt-1 space-y-1 text-support text-ink-muted">
                {approvals.map((approval, index) => (
                  <li key={`${approval.actorId}-${index}`}>
                    {approval.actorId} ({approval.actorRole}) ·{" "}
                    {approval.decision} · v{approval.revision}
                  </li>
                ))}
              </ul>
            </div>
          ) : null}

          <ul className="space-y-1.5 text-support">
            {orderedSteps.map((step) => (
              <li
                key={step.stepKey}
                data-plan-step={step.stepKey}
                className="flex flex-wrap gap-x-2 gap-y-1"
              >
                <span className="font-mono text-ink-body">{step.stepKey}</span>
                <span className="text-ink-muted">
                  {TIER_LABEL[step.reversibilityTier]}
                </span>
                <span className="font-mono text-ink-muted">
                  {step.symbolicHandle ?? "no staged handle"}
                </span>
                <span className="text-ink-muted">
                  {step.dependsOnStepKeys.length > 0
                    ? `depends on ${step.dependsOnStepKeys.join(", ")}`
                    : "no dependencies"}
                </span>
                {step.omitted ? (
                  <span className="text-ink-muted">left out</span>
                ) : null}
              </li>
            ))}
          </ul>
        </div>
      </details>
    </section>
  );
}
