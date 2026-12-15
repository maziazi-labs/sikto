import { useEffect, useState } from "react";

import { cx } from "../lib/cx";
import type { ConflictRow } from "../models";
import { useOptionalSiktoTransport } from "../transport";
import type { ConflictResolution } from "../types";

export interface ThreeWayConflictModalProps {
  /** Renders the modal only when `true`. */
  open: boolean;
  changeSetId: string;
  stepKey: string;
  /** Connector owning the conflicting resource, e.g. `stripe`. */
  connector?: string;
  /** Human label of the conflicting resource, e.g. `stripe.charge ch_456`. */
  resourceLabel?: string;
  /** Conflicting fields with snapshot, production, and planned values. */
  rows: ConflictRow[];
  /** `Force Apply` is reserved for workspace admins. */
  canForceApply?: boolean;
  /** Called with the reviewer resolution. */
  onResolve?: (resolution: ConflictResolution) => void | Promise<void>;
  /** Called when the reviewer asks the agent to re-plan with fresh state. */
  onRerunAgent?: () => void | Promise<void>;
  onClose?: () => void;
  className?: string;
}

/**
 * 3-way business merge conflict modal.
 *
 * Shows the agent snapshot, the current production value, and the agent plan
 * side by side, and offers the three reviewer resolutions: drop the step,
 * re-run the agent with fresh state, or force apply (admin only).
 */
export function ThreeWayConflictModal(props: ThreeWayConflictModalProps) {
  const {
    open,
    changeSetId,
    stepKey,
    connector,
    resourceLabel,
    rows,
    canForceApply = false,
    onResolve,
    onRerunAgent,
    onClose,
    className,
  } = props;

  const transport = useOptionalSiktoTransport();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open || !onClose) {
      return;
    }
    function handleKeyDown(event: KeyboardEvent) {
      if (event.key === "Escape") {
        onClose?.();
      }
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => {
      window.removeEventListener("keydown", handleKeyDown);
    };
  }, [onClose, open]);

  if (!open) {
    return null;
  }

  async function resolve(resolution: ConflictResolution) {
    setBusy(true);
    setError(null);
    try {
      if (onResolve) {
        await onResolve(resolution);
      } else {
        await transport?.resolveConflict?.(changeSetId, stepKey, resolution);
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : "Failed to resolve the conflict");
    } finally {
      setBusy(false);
    }
  }

  async function rerunAgent() {
    setBusy(true);
    setError(null);
    try {
      if (onRerunAgent) {
        await onRerunAgent();
      } else if (onResolve) {
        await onResolve("RERUN_AGENT");
      } else {
        await transport?.resolveConflict?.(changeSetId, stepKey, "RERUN_AGENT");
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : "Failed to re-run the agent");
    } finally {
      setBusy(false);
    }
  }

  const titleId = `sikto-conflict-${changeSetId}-${stepKey}`;

  return (
    <div
      className={cx(
        "fixed inset-0 z-50 flex items-center justify-center bg-zinc-950/60 p-4",
        className,
      )}
    >
      <div
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="flex max-h-[90vh] w-full max-w-3xl flex-col overflow-hidden rounded-xl border border-zinc-200 bg-white shadow-xl dark:border-zinc-800 dark:bg-zinc-950"
      >
        <header className="flex items-start justify-between gap-4 border-b border-zinc-200 px-5 py-3 dark:border-zinc-800">
          <div>
            <h2
              id={titleId}
              className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100"
            >
              3-way business merge conflict
            </h2>
            <p className="mt-0.5 font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
              {connector ? `${connector} · ` : ""}
              {resourceLabel ?? stepKey} · {stepKey}
            </p>
          </div>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="Close conflict dialog"
              className="rounded-md px-2 py-1 text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100"
            >
              ✕
            </button>
          ) : null}
        </header>

        <div className="overflow-auto px-5 py-4">
          <table className="w-full table-fixed border-collapse text-left">
            <thead>
              <tr className="border-b border-zinc-200 dark:border-zinc-800">
                <th scope="col" className="w-1/5 pb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Field
                </th>
                <th scope="col" className="w-[26%] pb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Snapshot saat Agent Run
                </th>
                <th scope="col" className="w-[26%] pb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Produksi Saat Ini
                </th>
                <th scope="col" className="w-[26%] pb-2 text-[11px] font-semibold uppercase tracking-wide text-zinc-500 dark:text-zinc-400">
                  Rencana Agent
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row) => (
                <tr key={row.field} className="border-b border-zinc-100 last:border-0 dark:border-zinc-900">
                  <th scope="row" className="py-2 pr-3 align-top font-mono text-[11px] font-medium text-zinc-600 dark:text-zinc-300">
                    {row.field}
                  </th>
                  <td className="py-2 pr-3 align-top font-mono text-[12px] text-zinc-500 dark:text-zinc-400">
                    {row.snapshotAgentValue}
                  </td>
                  <td
                    className={cx(
                      "py-2 pr-3 align-top font-mono text-[12px]",
                      row.drifted
                        ? "font-semibold text-red-700 dark:text-red-300"
                        : "text-zinc-600 dark:text-zinc-300",
                    )}
                  >
                    {row.productionValue}
                    {row.drifted ? (
                      <span className="ml-1 rounded bg-red-500/10 px-1 py-px text-[10px] font-medium uppercase tracking-wide text-red-700 dark:text-red-300">
                        berubah
                      </span>
                    ) : null}
                  </td>
                  <td className="py-2 align-top font-mono text-[12px] text-zinc-900 dark:text-zinc-100">
                    {row.agentPlanValue}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>

          {error ? (
            <p className="mt-3 text-[12px] text-red-600 dark:text-red-400" role="alert">
              {error}
            </p>
          ) : null}
        </div>

        <footer className="flex flex-wrap items-center justify-end gap-2 border-t border-zinc-200 bg-zinc-50/70 px-5 py-3 dark:border-zinc-800 dark:bg-zinc-900/40">
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void resolve("DROP_STEP");
            }}
            className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            Drop Step
          </button>
          <button
            type="button"
            disabled={busy}
            onClick={() => {
              void rerunAgent();
            }}
            className="rounded-md border border-zinc-300 bg-white px-3 py-1.5 text-[12px] font-medium text-zinc-800 hover:bg-zinc-100 disabled:cursor-not-allowed disabled:opacity-50 dark:border-zinc-700 dark:bg-zinc-900 dark:text-zinc-100 dark:hover:bg-zinc-800"
          >
            Re-run Agent
          </button>
          <button
            type="button"
            disabled={busy || !canForceApply}
            title={
              canForceApply
                ? "Apply the agent plan on top of production drift"
                : "Force Apply requires the admin role"
            }
            onClick={() => {
              void resolve("FORCE_APPLY");
            }}
            className="rounded-md bg-red-600 px-3 py-1.5 text-[12px] font-medium text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
          >
            Force Apply (Admin Only)
          </button>
        </footer>
      </div>
    </div>
  );
}
