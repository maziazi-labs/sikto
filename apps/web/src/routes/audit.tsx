import { createFileRoute } from "@tanstack/react-router";
import { AuditLedgerView, SignatureBadge } from "@sikto/ui";

import { verifySignedAuditLedger, SANDBOX_PUBLIC_KEY_HEX } from "../lib/audit";
import { useSandboxSiktoData } from "../lib/use-sandbox";

export const Route = createFileRoute("/audit")({
  component: AuditPage,
});

function AuditPage() {
  const data = useSandboxSiktoData(undefined);
  const record = data.record;
  const entries = record?.audit ?? [];
  const verification = verifySignedAuditLedger(entries);

  return (
    <div className="space-y-6">
      <header className="space-y-2">
        <p className="text-[11px] font-semibold uppercase tracking-[0.2em] text-indigo-600">
          Append-only evidence
        </p>
        <h1 className="text-2xl font-semibold tracking-tight text-zinc-900">
          Audit ledger
        </h1>
        <p className="max-w-3xl text-sm text-zinc-600">
          Every approval and step transition is hash-chained per Business PR.
          The browser recomputes each link and verifies the Ed25519 signature of
          the approval payload with the workspace public key.
        </p>
      </header>

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] uppercase tracking-wide text-zinc-500">
            Hash chain
          </p>
          <p
            className={`mt-1 text-sm font-semibold ${
              verification.chain.valid ? "text-emerald-700" : "text-red-700"
            }`}
          >
            {verification.chain.valid
              ? "Linked from genesis"
              : `Broken at entry ${(verification.chain.brokenAt ?? 0) + 1}`}
          </p>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] uppercase tracking-wide text-zinc-500">
            Ed25519
          </p>
          <p className="mt-1 flex items-center gap-2 text-sm font-semibold text-zinc-900">
            <SignatureBadge verified={verification.signaturesVerified} />
            <span className="text-zinc-500">
              {verification.signedEntries} signed
            </span>
          </p>
        </div>
        <div className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
          <p className="text-[11px] uppercase tracking-wide text-zinc-500">
            Verdict
          </p>
          <p
            className={`mt-1 text-sm font-semibold ${
              verification.verified ? "text-emerald-700" : "text-red-700"
            }`}
          >
            {verification.verified ? "Ledger verified" : "Verification failed"}
          </p>
        </div>
      </section>

      <section className="rounded-xl border border-zinc-200 bg-white p-4 shadow-sm">
        <h2 className="text-sm font-semibold text-zinc-900">Public key</h2>
        <p className="mt-1 break-all font-mono text-[11px] text-zinc-600">
          {SANDBOX_PUBLIC_KEY_HEX}
        </p>
        <p className="mt-2 text-xs text-zinc-500">
          The Convex executor signs with{" "}
          <code className="rounded bg-zinc-100 px-1 font-mono">SIKTO_SIGNING_KEY</code>;
          this key is the deterministic sandbox key used by the keyless demo.
        </p>
      </section>

      {record ? (
        <section className="space-y-2">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h2 className="text-sm font-semibold text-zinc-900">
              {record.title}
            </h2>
            <span className="font-mono text-[11px] text-zinc-500">
              {record.changeSetId}
            </span>
          </div>
          <AuditLedgerView entries={entries} />
        </section>
      ) : (
        <p className="text-sm text-zinc-500">No Business PR loaded.</p>
      )}
    </div>
  );
}
