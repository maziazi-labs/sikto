import { useEffect, useMemo, useRef, useState } from "react";

import { cx } from "../lib/cx";
import { truncateHash } from "../lib/format";
import type { StepRevision } from "../transport";
import { useOptionalSiktoTransport } from "../transport";
import { PlanHashChip, RevisionChip } from "./Badges";

export interface InlineStepEditorProps {
  changeSetId: string;
  stepKey: string;
  /** Current staged arguments of the step. */
  args: Record<string, unknown>;
  /**
   * Fields the reviewer may edit. Defaults to every string/number argument.
   */
  editableFields?: string[];
  /** Whether the step is currently omitted from the plan. */
  omitted?: boolean;
  /** Current plan revision (rendered as `v1`, `v2`, ...). */
  revision: number;
  /** Current canonical plan hash. */
  planHash: string;
  /**
   * Persists the edit. When omitted the ambient
   * {@link import("../transport").SiktoTransport} is used.
   */
  onSave?: (patch: {
    args?: Record<string, unknown>;
    omitted?: boolean;
  }) => Promise<StepRevision | void> | void;
  /**
   * Called after a successful save with the new revision and plan hash.
   *
   * The editor keeps the saved draft locally; the parent stays responsible for
   * refreshing `args` so the inputs reflect the persisted plan.
   */
  onSaved?: (revision: StepRevision) => void;
  className?: string;
}

const LONG_TEXT_THRESHOLD = 60;

function isEditableValue(value: unknown): value is string | number {
  return typeof value === "string" || typeof value === "number";
}

/**
 * Inline editor for a staged step.
 *
 * Reviewers can rewrite the step arguments, omit the step entirely, and see
 * the resulting plan revision change (`v1 → v2`) with the new plan hash.
 */
export function InlineStepEditor(props: InlineStepEditorProps) {
  const {
    changeSetId,
    stepKey,
    args,
    editableFields,
    omitted = false,
    revision,
    planHash,
    onSave,
    onSaved,
    className,
  } = props;

  const transport = useOptionalSiktoTransport();

  const fields = useMemo(() => {
    const source = editableFields ?? Object.keys(args);
    return source.filter((field) => {
      if (!(field in args)) {
        return false;
      }
      return editableFields !== undefined || isEditableValue(args[field]);
    });
  }, [args, editableFields]);

  const [draft, setDraft] = useState<Record<string, string>>({});
  const [isOmitted, setIsOmitted] = useState<boolean>(omitted);
  const [plan, setPlan] = useState<{
    revision: number;
    planHash: string;
    previousRevision?: number;
  }>({ revision, planHash });
  const lastSyncedProps = useRef({ revision, planHash });
  const [isSaving, setIsSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [isDirty, setIsDirty] = useState(false);

  useEffect(() => {
    if (lastSyncedProps.current.revision === revision && lastSyncedProps.current.planHash === planHash) {
      return;
    }
    lastSyncedProps.current = { revision, planHash };
    setPlan((current) => {
      // The parent confirmed our own edit: keep the transition visible.
      if (current.revision === revision && current.planHash === planHash) {
        return current;
      }
      return { revision, planHash, previousRevision: current.revision };
    });
  }, [planHash, revision]);

  useEffect(() => {
    setIsOmitted(omitted);
  }, [omitted]);

  function valueOf(field: string): string {
    const raw = args[field];
    if (raw === undefined || raw === null) {
      return "";
    }
    return typeof raw === "string" ? raw : String(raw);
  }

  function draftValue(field: string): string {
    return draft[field] ?? valueOf(field);
  }

  function handleChange(field: string, next: string) {
    setDraft((current) => ({ ...current, [field]: next }));
    setError(null);
    setIsDirty(true);
  }

  function handleToggleOmitted() {
    setIsOmitted((current) => !current);
    setIsDirty(true);
  }

  async function handleSave() {
    const patch: { args?: Record<string, unknown>; omitted?: boolean } = {};
    if (Object.keys(draft).length > 0) {
      const nextArgs: Record<string, unknown> = { ...args };
      for (const field of Object.keys(draft)) {
        const raw = args[field];
        if (typeof raw === "number") {
          const parsed = Number(draft[field]);
          // Never send an empty or non-finite amount: it would silently become
          // `0` or `NaN` in the persisted plan and bump the plan revision.
          if (draft[field].trim() === "" || !Number.isFinite(parsed)) {
            setError(`"${field}" must be a finite number`);
            return;
          }
          nextArgs[field] = parsed;
        } else {
          nextArgs[field] = draft[field];
        }
      }
      patch.args = nextArgs;
    }
    if (isOmitted !== omitted) {
      patch.omitted = isOmitted;
    }
    if (Object.keys(patch).length === 0) {
      return;
    }

    setIsSaving(true);
    setError(null);
    try {
      const result = onSave
        ? await onSave(patch)
        : await transport?.updateStepArgs?.(changeSetId, stepKey, patch);
      if (result && typeof result === "object" && "revision" in result) {
        setPlan((current) => ({
          revision: result.revision,
          planHash: result.planHash,
          previousRevision: current.revision,
        }));
        onSaved?.({ revision: result.revision, planHash: result.planHash });
      }
      setDraft({});
      setIsDirty(false);
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : "Failed to save the inline edit");
    } finally {
      setIsSaving(false);
    }
  }

  const canSave = Boolean(onSave || transport?.updateStepArgs);
  const planChanged = plan.previousRevision !== undefined;

  return (
    <section
      className={cx(
        "overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950",
        className,
      )}
      aria-label={`Inline editor for ${stepKey}`}
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <div className="flex items-center gap-2">
          <h3 className="font-mono text-sm font-semibold text-zinc-900 dark:text-zinc-100">
            {stepKey}
          </h3>
          <RevisionChip
            revision={plan.revision}
            previousRevision={planChanged ? plan.previousRevision : undefined}
          />
          <PlanHashChip planHash={plan.planHash}>
            <span title={plan.planHash}>plan {truncateHash(plan.planHash)}</span>
          </PlanHashChip>
        </div>
        {planChanged ? (
          <span
            className="rounded-md bg-amber-500/10 px-2 py-0.5 text-[11px] font-medium text-amber-700 ring-1 ring-inset ring-amber-500/25 dark:text-amber-300"
            data-plan-hash-changed="true"
          >
            planHash changed
          </span>
        ) : null}
      </header>

      <div className="flex flex-col gap-3 px-4 py-3">
        {fields.length === 0 ? (
          <p className="text-sm text-zinc-500 dark:text-zinc-400">
            This step has no editable fields.
          </p>
        ) : (
          fields.map((field) => {
            const current = draftValue(field);
            const isLong = current.length > LONG_TEXT_THRESHOLD;
            const inputId = `sikto-inline-${stepKey}-${field}`;
            return (
              <div key={field} className="flex flex-col gap-1">
                <label
                  htmlFor={inputId}
                  className="font-mono text-[11px] font-medium text-zinc-600 dark:text-zinc-300"
                >
                  {field}
                </label>
                {isLong ? (
                  <textarea
                    id={inputId}
                    value={current}
                    rows={3}
                    onChange={(event) => handleChange(field, event.target.value)}
                    className="w-full resize-y rounded-md border border-zinc-200 bg-white px-2 py-1.5 font-mono text-[12px] leading-5 text-zinc-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                ) : (
                  <input
                    id={inputId}
                    type="text"
                    value={current}
                    onChange={(event) => handleChange(field, event.target.value)}
                    className="w-full rounded-md border border-zinc-200 bg-white px-2 py-1.5 font-mono text-[12px] leading-5 text-zinc-900 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100"
                  />
                )}
              </div>
            );
          })
        )}

        <label className="flex items-center gap-2 text-[12px] text-zinc-700 dark:text-zinc-300">
          <input
            type="checkbox"
            checked={isOmitted}
            onChange={handleToggleOmitted}
            className="h-3.5 w-3.5 rounded border-zinc-300 text-blue-600 focus:ring-blue-500/40 dark:border-zinc-600"
            aria-label={`Omit ${stepKey}`}
          />
          <span>Omit this step from the plan</span>
        </label>

        {error ? (
          <p className="text-[12px] text-red-600 dark:text-red-400" role="alert">
            {error}
          </p>
        ) : null}

        <div className="flex items-center gap-2">
          <button
            type="button"
            onClick={() => {
              void handleSave();
            }}
            disabled={!canSave || isSaving || !isDirty}
            className={cx(
              "rounded-md bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white transition-colors disabled:cursor-not-allowed disabled:opacity-40",
              "dark:bg-zinc-100 dark:text-zinc-900",
            )}
          >
            {isSaving ? "Saving…" : "Save step"}
          </button>
          {isDirty ? (
            <span className="text-[11px] text-zinc-500 dark:text-zinc-400">Unsaved changes</span>
          ) : null}
        </div>
      </div>
    </section>
  );
}
