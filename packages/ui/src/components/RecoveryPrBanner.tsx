import { useState } from "react";

import { cx } from "../lib/cx";
import { useOptionalSiktoTransport } from "../transport";
import type { ReconcileDecision } from "../types";

export interface AmbiguousStep {
  stepKey: string;
  errorSummary?: string;
  /** Sentry event id of the failed dispatch. */
  sentryEventId?: string;
  /** Direct Sentry issue URL; wins over `sentryEventId`. */
  sentryIssueUrl?: string;
}

export interface RecoveryPrBannerProps {
  changeSetId: string;
  /** Business PR this recovery PR was born from. */
  parentChangeSetId?: string;
  /** Steps that ended in the `AMBIGUOUS` state. */
  ambiguousSteps: AmbiguousStep[];
  /** Called with the reviewer's reconciliation decision. */
  onReconcile?: (stepKey: string, decision: ReconcileDecision) => void | Promise<void>;
  /** Called when the reviewer resumes the recovery execution. */
  onResume?: () => void | Promise<void>;
  /** Called when the reviewer reverts the parent change instead. */
  onRevert?: () => void | Promise<void>;
  className?: string;
}

const DECISIONS: Array<{ decision: ReconcileDecision; label: string }> = [
  { decision: "RECONCILE_CHECK", label: "Run Reconcile Check" },
  { decision: "CONFIRM_ALREADY_APPLIED", label: "Confirm Already Applied" },
  { decision: "CONFIRM_NOT_APPLIED", label: "Confirm Not Applied → Retry" },
  { decision: "SKIP_STEP", label: "Skip Step" },
];

function sentryHref(step: AmbiguousStep): string | null {
  if (step.sentryIssueUrl) {
    return step.sentryIssueUrl;
  }
  if (step.sentryEventId) {
    return `https://sentry.io/issues/${encodeURIComponent(step.sentryEventId)}/`;
  }
  return null;
}

/**
 * Banner shown on a Recovery PR.
 *
 * Links straight to the Sentry issue of the ambiguous step and offers the
 * reconciliation decisions, plus resume and revert actions.
 */
export function RecoveryPrBanner(props: RecoveryPrBannerProps) {
  const {
    changeSetId,
    parentChangeSetId,
    ambiguousSteps,
    onReconcile,
    onResume,
    onRevert,
    className,
  } = props;

  const transport = useOptionalSiktoTransport();
  const [busyStepKey, setBusyStepKey] = useState<string | null>(null);
  const [busyAction, setBusyAction] = useState<"resume" | "revert" | null>(null);
  const [error, setError] = useState<string | null>(null);

  async function reconcile(stepKey: string, decision: ReconcileDecision) {
    setBusyStepKey(stepKey);
    setError(null);
    try {
      if (onReconcile) {
        await onReconcile(stepKey, decision);
      } else {
        await transport?.reconcileStep?.(changeSetId, stepKey, decision);
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : "Failed to reconcile the step");
    } finally {
      setBusyStepKey(null);
    }
  }

  async function runAction(action: "resume" | "revert") {
    setBusyAction(action);
    setError(null);
    try {
      if (action === "resume") {
        if (onResume) {
          await onResume();
        }
      } else if (onRevert) {
        await onRevert();
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : "Failed to run the action");
    } finally {
      setBusyAction(null);
    }
  }

  return (
    <section
      className={cx(
        "overflow-hidden rounded-lg border border-amber-300 bg-amber-50/70 dark:border-amber-500/40 dark:bg-amber-500/5",
        className,
      )}
      aria-label="Recovery PR"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-amber-300/70 px-4 py-3 dark:border-amber-500/30">
        <div>
          <h2 className="text-sm font-semibold tracking-tight text-amber-900 dark:text-amber-200">
            Recovery PR · ambiguous dispatch
          </h2>
          <p className="mt-0.5 font-mono text-[11px] text-amber-800/80 dark:text-amber-300/80">
            {changeSetId}
            {parentChangeSetId ? ` ← ${parentChangeSetId}` : ""}
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => {
              void runAction("resume");
            }}
            className="rounded-md bg-amber-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-amber-500 disabled:cursor-not-allowed disabled:opacity-50"
          >
            {busyAction === "resume" ? "Resuming…" : "Resume"}
          </button>
          <button
            type="button"
            disabled={busyAction !== null}
            onClick={() => {
              void runAction("revert");
            }}
            className="rounded-md border border-amber-400 bg-white px-3 py-1.5 text-[12px] font-medium text-amber-800 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-transparent dark:text-amber-200 dark:hover:bg-amber-500/10"
          >
            {busyAction === "revert" ? "Reverting…" : "Revert PR"}
          </button>
        </div>
      </header>

      <div className="flex flex-col gap-3 px-4 py-3">
        {ambiguousSteps.length === 0 ? (
          <p className="text-[12px] text-amber-800 dark:text-amber-200/90">
            No ambiguous step recorded for this recovery PR.
          </p>
        ) : (
          ambiguousSteps.map((step) => {
            const href = sentryHref(step);
            return (
              <div
                key={step.stepKey}
                className="flex flex-col gap-2 rounded-md border border-amber-300/70 bg-white/70 p-3 dark:border-amber-500/30 dark:bg-zinc-950/40"
              >
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="font-mono text-[12px] font-semibold text-amber-900 dark:text-amber-200">
                    {step.stepKey}
                  </span>
                  {href ? (
                    <a
                      href={href}
                      target="_blank"
                      rel="noreferrer noopener"
                      className="inline-flex items-center gap-1 rounded-md bg-red-500/10 px-2 py-0.5 text-[11px] font-medium text-red-700 ring-1 ring-inset ring-red-500/25 hover:bg-red-500/20 dark:text-red-300"
                    >
                      View Sentry issue ↗
                    </a>
                  ) : null}
                </div>

                {step.errorSummary ? (
                  <p className="text-[12px] text-amber-900/90 dark:text-amber-200/80">
                    {step.errorSummary}
                  </p>
                ) : null}

                <div className="flex flex-wrap gap-2">
                  {DECISIONS.map((entry) => (
                    <button
                      key={entry.decision}
                      type="button"
                      disabled={busyStepKey !== null}
                      onClick={() => {
                        void reconcile(step.stepKey, entry.decision);
                      }}
                      className="rounded-md border border-amber-400 bg-white px-2.5 py-1 text-[11px] font-medium text-amber-900 hover:bg-amber-100 disabled:cursor-not-allowed disabled:opacity-50 dark:bg-transparent dark:text-amber-200 dark:hover:bg-amber-500/10"
                    >
                      {entry.label}
                    </button>
                  ))}
                </div>
              </div>
            );
          })
        )}

        {error ? (
          <p className="text-[12px] text-red-600 dark:text-red-400" role="alert">
            {error}
          </p>
        ) : null}
      </div>
    </section>
  );
}
