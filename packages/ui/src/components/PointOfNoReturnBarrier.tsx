import { cx } from "../lib/cx";
import type { ReversibilityTier } from "../types";
import { TIER_LABEL } from "../types";
import { TierBadge } from "./Badges";

export interface BarrierStep {
  stepKey: string;
  title: string;
  reversibilityTier: ReversibilityTier;
  /** Connector-specific note, e.g. the lossy refund fee. */
  costNote?: string;
  omitted?: boolean;
}

export interface PointOfNoReturnBarrierProps {
  /** Ordered steps of the plan; the barrier is inserted before the first Tier 3 step. */
  steps: BarrierStep[];
  /** Warning shown on the barrier itself. */
  warning?: string;
  className?: string;
}

const DEFAULT_WARNING =
  "Crossing this line dispatches irreversible Tier 3 steps. Charges already sent to the provider cannot be undone.";

/**
 * Visual barrier between reversible steps and the irreversible outbox.
 *
 * Tier 1 / Tier 2 steps sit above the barrier, Tier 3 `IRREVERSIBLE_OUTBOX`
 * steps below it, separated by a loud red line carrying the lossy-fee warning.
 */
export function PointOfNoReturnBarrier(props: PointOfNoReturnBarrierProps) {
  const { steps, warning = DEFAULT_WARNING, className } = props;

  const firstIrreversibleIndex = steps.findIndex(
    (step) => step.reversibilityTier === "IRREVERSIBLE_OUTBOX",
  );
  const reversible = firstIrreversibleIndex === -1 ? steps : steps.slice(0, firstIrreversibleIndex);
  const irreversible = firstIrreversibleIndex === -1 ? [] : steps.slice(firstIrreversibleIndex);

  function renderStep(step: BarrierStep) {
    return (
      <li
        key={step.stepKey}
        className={cx(
          "flex items-start justify-between gap-3 rounded-md border border-zinc-200 bg-white px-3 py-2 dark:border-zinc-800 dark:bg-zinc-900",
          step.omitted && "opacity-50",
        )}
      >
        <span className="min-w-0">
          <span className="block font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
            {step.stepKey}
          </span>
          <span className="block truncate text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
            {step.title}
          </span>
          {step.costNote ? (
            <span className="mt-0.5 block text-[11px] text-amber-700 dark:text-amber-300">
              {step.costNote}
            </span>
          ) : null}
        </span>
        <TierBadge tier={step.reversibilityTier} />
      </li>
    );
  }

  return (
    <section
      className={cx(
        "rounded-lg border border-zinc-200 bg-zinc-50/60 p-4 dark:border-zinc-800 dark:bg-zinc-950",
        className,
      )}
      aria-label="Point of no return barrier"
    >
      <div className="flex flex-col gap-3">
        {reversible.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-emerald-700 dark:text-emerald-400">
              Reversible · {TIER_LABEL.REVERSIBLE} & {TIER_LABEL.NATIVE_DRAFT}
            </p>
            <ul className="flex flex-col gap-2">{reversible.map(renderStep)}</ul>
          </div>
        ) : null}

        <div
          className="flex items-center gap-3"
          data-testid="point-of-no-return"
          role="separator"
          aria-label="Point of no return"
        >
          <span className="h-px flex-1 bg-red-500/70" />
          <span className="inline-flex items-center gap-2 rounded-full bg-red-500/10 px-3 py-1 text-[11px] font-semibold uppercase tracking-wide text-red-700 ring-1 ring-inset ring-red-500/30 dark:text-red-300">
            <span aria-hidden="true">⚠</span>
            Point of no return
          </span>
          <span className="h-px flex-1 bg-red-500/70" />
        </div>

        <p className="rounded-md bg-red-500/5 px-3 py-2 text-[12px] leading-5 text-red-700 ring-1 ring-inset ring-red-500/20 dark:text-red-300">
          {warning}
        </p>

        {irreversible.length > 0 ? (
          <div className="flex flex-col gap-2">
            <p className="text-[11px] font-semibold uppercase tracking-wide text-red-700 dark:text-red-400">
              Irreversible · {TIER_LABEL.IRREVERSIBLE_OUTBOX}
            </p>
            <ul className="flex flex-col gap-2">{irreversible.map(renderStep)}</ul>
          </div>
        ) : null}
      </div>
    </section>
  );
}
