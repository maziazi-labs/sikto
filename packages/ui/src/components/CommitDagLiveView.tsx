import { useMemo } from "react";

import { cx } from "../lib/cx";
import type { DagStep, HandleResolution } from "../models";
import { StepStatusBadge, TierBadge } from "./Badges";

export interface CommitDagLiveViewProps {
  /** Steps of the commit DAG; rendered in `orderIndex` order. */
  steps: DagStep[];
  /** Symbolic handle resolutions observed while the DAG executed. */
  resolutions?: HandleResolution[];
  className?: string;
}

/**
 * Live view of the commit DAG.
 *
 * Shows the execution status of every step and the symbolic-to-production
 * resolution (`staged://stripe/refund/01J…` → `re_live_9918`).
 */
export function CommitDagLiveView(props: CommitDagLiveViewProps) {
  const { steps, resolutions = [], className } = props;

  const ordered = useMemo(
    () => [...steps].sort((a, b) => a.orderIndex - b.orderIndex),
    [steps],
  );

  const resolutionByStep = useMemo(() => {
    const map = new Map<string, HandleResolution>();
    for (const resolution of resolutions) {
      map.set(resolution.stepKey, resolution);
    }
    return map;
  }, [resolutions]);

  return (
    <section
      className={cx(
        "overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950",
        className,
      )}
      aria-label="Commit DAG live view"
    >
      <header className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <h3 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Commit DAG
        </h3>
        <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
          {ordered.length} steps
        </span>
      </header>

      <ol className="divide-y divide-zinc-200 dark:divide-zinc-800">
        {ordered.map((step) => {
          const resolution = resolutionByStep.get(step.stepKey);
          return (
            <li key={step.stepKey} className="flex flex-col gap-1.5 px-4 py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span
                  data-step-key={step.stepKey}
                  className="font-mono text-[11px] font-semibold text-zinc-500 dark:text-zinc-400"
                >
                  {step.stepKey}
                </span>
                <StepStatusBadge status={step.status} />
                <TierBadge tier={step.reversibilityTier} short />
                <span className="truncate text-[12px] text-zinc-700 dark:text-zinc-300">
                  {step.connector}.{step.action}
                </span>
              </div>

              {step.dependsOnStepKeys.length > 0 ? (
                <p className="text-[11px] text-zinc-500 dark:text-zinc-400">
                  depends on {step.dependsOnStepKeys.join(", ")}
                </p>
              ) : null}

              {step.symbolicHandle || resolution ? (
                <p className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300">
                    {resolution?.from ?? step.symbolicHandle}
                  </span>
                  <span aria-hidden="true" className="text-zinc-400">
                    →
                  </span>
                  <span className="rounded bg-emerald-500/10 px-1.5 py-0.5 font-medium text-emerald-700 ring-1 ring-inset ring-emerald-500/25 dark:text-emerald-300">
                    {resolution?.to ?? step.productionResourceId ?? "pending"}
                  </span>
                </p>
              ) : null}

              {step.errorSummary ? (
                <p className="text-[11px] text-red-600 dark:text-red-400">{step.errorSummary}</p>
              ) : null}
            </li>
          );
        })}
      </ol>
    </section>
  );
}
