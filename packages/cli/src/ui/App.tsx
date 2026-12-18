import { useEffect, useState } from "react";

import {
  CommitDagLiveView,
  PrInboxList,
  SemanticDiffViewer,
  SiktoTransportProvider,
} from "../../../ui/src/index";
import type { ChangeSetBundle, PrInboxItem } from "../../../ui/src/index";
import { LocalHttpSseTransport } from "./transport";

const transport = new LocalHttpSseTransport();

export function App() {
  const [items, setItems] = useState<PrInboxItem[]>([]);
  const [selectedId, setSelectedId] = useState<string>("cs_double_billing_demo");
  const [bundle, setBundle] = useState<ChangeSetBundle | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [busy, setBusy] = useState(false);

  async function refresh(targetId: string = selectedId): Promise<void> {
    try {
      setError(undefined);
      const list = await transport.listChangeSets();
      setItems(list);
      const nextId =
        list.find((item) => item.changeSetId === targetId)?.changeSetId ??
        list[0]?.changeSetId;
      if (nextId) {
        setSelectedId(nextId);
        setBundle(await transport.getChangeSet(nextId));
      } else {
        setBundle(undefined);
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    }
  }

  useEffect(() => {
    void refresh();
    return transport.subscribe(() => {
      void refresh();
    });
    // The transport is a module singleton for the static SPA.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function act(action: () => Promise<void>): Promise<void> {
    setBusy(true);
    try {
      await action();
      await refresh();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : String(cause));
    } finally {
      setBusy(false);
    }
  }

  const changeSet = bundle?.changeSet;

  return (
    <div className="mx-auto max-w-6xl p-6">
      <header className="mb-6">
        <h1 className="text-xl font-semibold tracking-tight">
          Sikto — Double-Billing Incident
        </h1>
        <p className="text-sm text-zinc-500">
          Local HTTP + SSE on :4321 · zero API keys · deterministic showcase
        </p>
      </header>
      {error ? (
        <p className="mb-4 rounded-md bg-red-50 p-3 text-sm text-red-700">
          {error}
        </p>
      ) : null}
      <div className="grid gap-6 md:grid-cols-[320px_1fr]">
        <PrInboxList
          items={items}
          selectedChangeSetId={selectedId}
          onSelect={(item) => {
            setSelectedId(item.changeSetId);
            void refresh(item.changeSetId);
          }}
        />
        <main className="flex flex-col gap-4">
          {changeSet ? (
            <section className="rounded-lg border border-zinc-200 bg-white p-4">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div>
                  <h2 className="text-base font-semibold">{changeSet.title}</h2>
                  <p className="text-xs text-zinc-500">
                    {changeSet.changeSetId} · v{changeSet.revision} ·{" "}
                    {changeSet.status} · {changeSet.planHash.slice(0, 16)}…
                  </p>
                </div>
                <div className="flex flex-wrap gap-2">
                  <button
                    type="button"
                    disabled={busy || changeSet.status === "MERGED"}
                    className="rounded-md bg-zinc-900 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    onClick={() => act(() => transport.approveAndLock(changeSet.changeSetId))}
                  >
                    Merge
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs"
                    onClick={() => act(() => transport.toggleDrift(changeSet.changeSetId))}
                  >
                    Toggle drift
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs"
                    onClick={() =>
                      act(() =>
                        transport.toggleDrift(
                          changeSet.changeSetId,
                          changeSet.status === "PARTIAL_FAILED" ? null : "step_3",
                        ),
                      )
                    }
                  >
                    Toggle step_3 failure
                  </button>
                  <button
                    type="button"
                    disabled={busy}
                    className="rounded-md border border-zinc-300 px-3 py-1.5 text-xs"
                    onClick={() => act(() => transport.materializeRevert(changeSet.changeSetId))}
                  >
                    Materialize Revert PR
                  </button>
                </div>
              </div>
              {bundle?.conflicts && bundle.conflicts.length > 0 ? (
                <div className="mt-3 rounded-md bg-red-50 p-3 text-xs text-red-700">
                  <strong>3-Way Business Merge Conflict</strong>
                  {bundle.conflicts.map((conflict) => (
                    <div key={`${conflict.field}-${conflict.productionValue}`}>
                      {conflict.field}: snapshot {conflict.snapshotAgentValue} ·
                      production {conflict.productionValue} · plan{" "}
                      {conflict.agentPlanValue}
                    </div>
                  ))}
                </div>
              ) : null}
            </section>
          ) : null}
          {bundle ? (
            <>
              <SemanticDiffViewer
                diff={bundle.diff}
                {...(changeSet?.estimatedCostUsd !== undefined
                  ? { estimatedCostUsd: changeSet.estimatedCostUsd }
                  : {})}
              />
              <CommitDagLiveView steps={bundle.steps} />
              {bundle.audit.length > 0 ? (
                <section className="rounded-lg border border-zinc-200 bg-white p-4">
                  <h3 className="text-sm font-semibold">Audit ledger</h3>
                  <ul className="mt-2 space-y-1 text-xs text-zinc-600">
                    {bundle.audit.map((entry) => (
                      <li key={entry.entryHash}>
                        {entry.eventType} ·{" "}
                        <code className="font-mono">{entry.entryHash.slice(0, 16)}…</code>
                      </li>
                    ))}
                  </ul>
                </section>
              ) : null}
            </>
          ) : (
            <p className="text-sm text-zinc-500">Select a Business PR.</p>
          )}
        </main>
      </div>
    </div>
  );
}

export function Root() {
  return (
    <SiktoTransportProvider transport={transport}>
      <App />
    </SiktoTransportProvider>
  );
}
