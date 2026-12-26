import { createFileRoute } from "@tanstack/react-router";
import { useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";

import { verifyAuditChain } from "@sikto/core";
import { AuditLedgerView } from "@sikto/ui";

import { useDemoSessionId } from "../lib/use-sandbox";

export const Route = createFileRoute("/audit")({
  component: AuditPage,
});

interface SessionChangeSet {
  _id: string;
  title: string;
  status: string;
  createdAt: number;
}

interface AuditEntryDoc {
  eventType: string;
  payloadHash: string;
  prevEntryHash: string;
  entryHash: string;
  timestamp: number;
}

interface ApprovalDoc {
  actorId: string;
  decision: string;
}

interface AuditBundle {
  changeSet: { _id: string; title: string };
  auditEntries: AuditEntryDoc[];
  approvals: ApprovalDoc[];
}

const listBySessionRef = makeFunctionReference<
  "query",
  { sessionId: string; orgId?: string; demoSessionId?: string },
  SessionChangeSet[]
>("changeSets:listBySession");
const getBundleRef = makeFunctionReference<
  "query",
  { changeSetId: string; orgId?: string; demoSessionId?: string },
  AuditBundle | null
>("changeSets:getBundle");

/** The open pull request to audit; otherwise the newest one in the session. */
function pickAuditChangeSet(
  list: SessionChangeSet[] | undefined,
): SessionChangeSet | undefined {
  if (!list || list.length === 0) return undefined;
  const byAge = [...list].sort((a, b) => a.createdAt - b.createdAt);
  return byAge.find((item) => item.status === "OPEN") ?? list[0];
}

function approvedByLine(approvals: ApprovalDoc[]): string {
  const approval = [...approvals]
    .reverse()
    .find((item) => item.decision === "APPROVE");
  if (!approval) return "Not approved yet";
  if (approval.actorId.startsWith("sandbox:")) return "Approved by a visitor";
  return `Approved by ${approval.actorId}`;
}

function AuditPage() {
  const convexUrl = import.meta.env.VITE_CONVEX_URL as string | undefined;
  const { demoSessionId } = useDemoSessionId();

  return (
    <div className="min-w-0 space-y-6">
      <header className="space-y-2">
        <p className="text-support font-semibold uppercase tracking-[0.2em] text-ink-muted">
          Append-only evidence
        </p>
        <h1 className="text-title font-semibold tracking-tight text-ink-primary">
          Audit ledger
        </h1>
        <p className="max-w-3xl text-body text-ink-body">
          Every approval and step transition is hash-chained per pull request.
          The hash links are checked in your browser. The signature is not
          checked: no function returns the public key yet.
        </p>
      </header>

      {convexUrl ? (
        <AuditFromConvex demoSessionId={demoSessionId} />
      ) : (
        <p className="rounded-panel border border-role-permanent bg-surface-raised p-4 text-support text-ink-body">
          VITE_CONVEX_URL is not configured; the audit ledger reads from the
          Convex backend.
        </p>
      )}
    </div>
  );
}

function AuditFromConvex({ demoSessionId }: { demoSessionId: string }) {
  const list = useQuery(
    listBySessionRef,
    demoSessionId
      ? { sessionId: demoSessionId, orgId: "demo-org", demoSessionId }
      : "skip",
  ) as SessionChangeSet[] | undefined;
  const openChangeSet = pickAuditChangeSet(list);
  const bundle = useQuery(
    getBundleRef,
    demoSessionId && openChangeSet
      ? {
          changeSetId: openChangeSet._id,
          orgId: "demo-org",
          demoSessionId,
        }
      : "skip",
  ) as AuditBundle | null | undefined;

  if (!demoSessionId || list === undefined || (openChangeSet && bundle === undefined)) {
    return (
      <p role="status" className="text-support text-ink-muted">
        Loading audit ledger…
      </p>
    );
  }

  if (!openChangeSet || !bundle) {
    return (
      <p className="text-support text-ink-muted">
        No pull request in this session yet.
      </p>
    );
  }

  const entries = bundle.auditEntries;
  const chain = verifyAuditChain(entries);
  const verified = entries.length > 0 && chain.valid;

  return (
    <div className="min-w-0 space-y-6">
      <p className="text-body text-ink-body">
        {approvedByLine(bundle.approvals)}
      </p>

      <section className="grid gap-3 sm:grid-cols-3">
        <div className="rounded-panel border border-line-hairline bg-surface-raised p-4">
          <p className="text-support uppercase tracking-wide text-ink-muted">
            Hash links
          </p>
          <p
            className={`mt-1 text-support font-semibold ${
              verified ? "text-ink-primary" : "text-role-permanent"
            }`}
          >
            {entries.length === 0
              ? "No entries yet"
              : chain.valid
                ? "Linked from genesis"
                : `Broken at entry ${(chain.brokenAt ?? 0) + 1}`}
          </p>
        </div>
        <div className="rounded-panel border border-line-hairline bg-surface-raised p-4">
          <p className="text-support uppercase tracking-wide text-ink-muted">
            Entries
          </p>
          <p className="mt-1 text-support font-semibold text-ink-primary">
            {entries.length}
          </p>
        </div>
        <div className="rounded-panel border border-line-hairline bg-surface-raised p-4">
          <p className="text-support uppercase tracking-wide text-ink-muted">
            Verdict
          </p>
          <p
            className={`mt-1 text-support font-semibold ${
              verified ? "text-ink-primary" : "text-role-permanent"
            }`}
          >
            {entries.length === 0
              ? "No entries yet"
              : verified
                ? "Hash links verified"
                : "Verification failed"}
          </p>
        </div>
      </section>

      <section className="min-w-0 space-y-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <h2 className="min-w-0 break-words text-body font-semibold text-ink-primary">
            {bundle.changeSet.title}
          </h2>
          <span className="break-all font-mono text-support text-ink-muted">
            {bundle.changeSet._id}
          </span>
        </div>
        <AuditLedgerView entries={entries} />
      </section>
    </div>
  );
}
