import { useState } from "react";
import { resolveConflict } from "../lib/auth-server";
import { useSiktoAuth } from "../lib/auth-client";
import { canForceApply, type ConflictResolution } from "../lib/rbac";
import type { UiMode } from "../lib/mode";

const ROWS = [
  { field: "amount", snapshot: "4999", production: "5000", planned: "4999" },
  { field: "currency", snapshot: "usd", production: "usd", planned: "usd" },
];

export function ConflictPanel({ mode }: { mode: UiMode }) {
  const { role, user } = useSiktoAuth();
  const [message, setMessage] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const admin = canForceApply(role);

  async function handleResolve(resolution: ConflictResolution) {
    setBusy(true);
    setMessage(null);
    try {
      const result = await resolveConflict({
        data: { resolution, changeSetId: "cs_demo", stepKey: "step_3" },
      });
      setMessage(
        result.ok
          ? `Resolved conflict with ${result.resolution}.`
          : result.error,
      );
    } catch (error) {
      setMessage(
        error instanceof Error ? error.message : "Conflict resolution failed",
      );
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="rounded-xl border border-zinc-200 bg-white p-5 shadow-sm">
      <header className="mb-4">
        <h2 className="text-base font-semibold text-zinc-900">
          3-way business merge conflict
        </h2>
        <p className="mt-1 font-mono text-[11px] text-zinc-500">
          stripe · stripe.charge ch_456 · step_3
        </p>
      </header>

      <div className="overflow-x-auto">
        <table className="w-full border-collapse text-left text-xs">
          <thead>
            <tr className="border-b border-zinc-200 text-[10px] uppercase tracking-wide text-zinc-500">
              <th className="pb-2 pr-3">Field</th>
              <th className="pb-2 pr-3">Agent Snapshot</th>
              <th className="pb-2 pr-3">Current Production</th>
              <th className="pb-2">Planned</th>
            </tr>
          </thead>
          <tbody>
            {ROWS.map((row) => (
              <tr key={row.field} className="border-b border-zinc-100">
                <td className="py-2 pr-3 font-mono text-zinc-700">
                  {row.field}
                </td>
                <td className="py-2 pr-3 font-mono text-zinc-700">
                  {row.snapshot}
                </td>
                <td className="py-2 pr-3 font-mono text-amber-700">
                  {row.production}
                </td>
                <td className="py-2 font-mono text-emerald-700">
                  {row.planned}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className="mt-4 flex flex-wrap items-center gap-2">
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleResolve("DROP_STEP")}
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
        >
          Drop Step
        </button>
        <button
          type="button"
          disabled={busy}
          onClick={() => void handleResolve("RERUN_AGENT")}
          className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs font-medium text-zinc-700 hover:bg-zinc-50 disabled:opacity-50"
        >
          Re-run Agent
        </button>
        <button
          type="button"
          disabled={busy || !admin}
          title={
            admin
              ? "Force Apply as workspace admin"
              : "Force Apply requires the workspace admin role"
          }
          onClick={() => void handleResolve("FORCE_APPLY")}
          className="rounded-md bg-red-600 px-3 py-1.5 text-xs font-medium text-white hover:bg-red-500 disabled:cursor-not-allowed disabled:opacity-40"
        >
          Force Apply
        </button>
        <span className="text-[11px] text-zinc-500">
          {mode === "workspace" && user
            ? admin
              ? "Admin role verified"
              : "Admin role required"
            : "Force Apply is locked in Sandbox Mode"}
        </span>
      </div>

      {message ? (
        <p
          role="status"
          className="mt-3 rounded-md bg-zinc-50 px-3 py-2 text-xs text-zinc-700"
        >
          {message}
        </p>
      ) : null}
    </section>
  );
}
