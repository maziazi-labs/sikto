import { Fragment } from "react";

import { cx } from "../lib/cx";
import { formatUsd, splitSubstitutions } from "../lib/format";
import type { SemanticDiffEntry } from "../models";

function stringify(value: unknown): string {
  if (value === undefined) {
    return "∅";
  }
  if (value === null) {
    return "null";
  }
  if (typeof value === "string") {
    return value;
  }
  return JSON.stringify(value);
}

function SubstitutionChip({ token }: { token: string }) {
  return (
    <span
      className="mx-0.5 inline-flex items-center gap-1 rounded-md bg-indigo-500/10 px-1.5 py-px font-mono text-[11px] font-medium text-indigo-700 ring-1 ring-inset ring-indigo-500/25 dark:text-indigo-300"
      title={`Symbolic handle reference: ${token}`}
      data-substitution={token}
    >
      {`{{${token}}}`}
    </span>
  );
}

/** Renders a diff value, turning `{{step_3.id}}` references into chips. */
export function DiffValue({ value }: { value: unknown }) {
  const text = stringify(value);
  const parts = splitSubstitutions(text);
  return (
    <>
      {parts.map((part, index) =>
        part.kind === "substitution" ? (
          <SubstitutionChip key={`${part.value}-${index}`} token={part.value} />
        ) : (
          <Fragment key={`text-${index}`}>{part.value}</Fragment>
        ),
      )}
    </>
  );
}

export interface SemanticDiffViewerProps {
  /** Field-level semantic diff of the staged step. */
  diff: SemanticDiffEntry[];
  /** Estimated blast-radius cost in USD. */
  estimatedCostUsd?: number;
  /** Extra note next to the cost badge, e.g. the lossy fee warning. */
  costNote?: string;
  /** Headline of the diff panel. */
  title?: string;
  className?: string;
}

/**
 * Semantic (field-level) diff viewer.
 *
 * Renders `- old` / `+ new` pairs, highlights `{{step_3.id}}` symbolic handle
 * substitutions as chips, and surfaces the estimated cost of the change.
 */
export function SemanticDiffViewer(props: SemanticDiffViewerProps) {
  const {
    diff,
    estimatedCostUsd,
    costNote,
    title = "Semantic diff",
    className,
  } = props;

  const hasCost = typeof estimatedCostUsd === "number";

  return (
    <section
      className={cx(
        "overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950",
        className,
      )}
      aria-label={title}
    >
      <header className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <h3 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {title}
        </h3>
        {hasCost ? (
          <span className="inline-flex items-center gap-1.5 rounded-md bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-inset ring-amber-500/25 dark:text-amber-300">
            <span>Est. cost</span>
            <span className="font-mono">{formatUsd(estimatedCostUsd)}</span>
            {costNote ? <span className="text-amber-700/80 dark:text-amber-200/80">{costNote}</span> : null}
          </span>
        ) : null}
      </header>

      {diff.length === 0 ? (
        <p className="px-4 py-6 text-sm text-zinc-500 dark:text-zinc-400">
          No semantic difference detected.
        </p>
      ) : (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {diff.map((entry) => {
            const kind = entry.kind ?? (entry.before === undefined ? "added" : "modified");
            return (
              <li key={entry.path} className="px-4 py-3">
                <div className="mb-1.5 flex items-center gap-2">
                  <span className="font-mono text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                    {entry.path}
                  </span>
                  <span className="rounded bg-zinc-100 px-1 py-px text-[10px] uppercase tracking-wide text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                    {kind}
                  </span>
                </div>
                <div className="overflow-hidden rounded-md border border-zinc-200 font-mono text-[12px] leading-5 dark:border-zinc-800">
                  {kind !== "added" ? (
                    <div className="flex gap-2 bg-red-500/5 px-2 py-1 text-red-700 dark:text-red-300">
                      <span aria-hidden="true" className="select-none opacity-60">
                        −
                      </span>
                      <span className="min-w-0 break-words">
                        <DiffValue value={entry.before} />
                      </span>
                    </div>
                  ) : null}
                  {kind !== "removed" ? (
                    <div className="flex gap-2 bg-emerald-500/5 px-2 py-1 text-emerald-700 dark:text-emerald-300">
                      <span aria-hidden="true" className="select-none opacity-60">
                        +
                      </span>
                      <span className="min-w-0 break-words">
                        <DiffValue value={entry.after} />
                      </span>
                    </div>
                  ) : null}
                </div>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
