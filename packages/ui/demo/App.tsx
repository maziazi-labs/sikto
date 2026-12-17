import { useState } from "react";

import {
  AuditLedgerView,
  CommitDagLiveView,
  InlineStepEditor,
  PointOfNoReturnBarrier,
  PrInboxList,
  RecoveryPrBanner,
  SemanticDiffViewer,
  ThreeWayConflictModal,
} from "../src/index";
import {
  mockAudit,
  mockConflicts,
  mockDiff,
  mockItems,
  mockSteps,
} from "./mockTransport";

export function App() {
  const [selectedId, setSelectedId] = useState<string | undefined>(undefined);
  const [conflictOpen, setConflictOpen] = useState(false);

  return (
    <div className="mx-auto flex max-w-5xl flex-col gap-6 p-6">
      <header className="flex flex-col gap-1">
        <h1 className="text-lg font-semibold tracking-tight">@sikto/ui — Business PR surfaces</h1>
        <p className="text-sm text-zinc-500">
          Pure React 19 + Tailwind components driven by the <code>SiktoTransport</code> contract.
        </p>
      </header>

      <PrInboxList
        items={mockItems}
        selectedChangeSetId={selectedId}
        onSelect={(item) => setSelectedId(item.changeSetId)}
      />

      <div className="grid gap-6 md:grid-cols-2">
        <SemanticDiffViewer diff={mockDiff} estimatedCostUsd={0.3} costNote="refund fee" />
        <InlineStepEditor
          changeSetId="cs_demo_normal"
          stepKey="step_4"
          args={{ to: "maya@acme.co", body: "Your refund is on the way." }}
          editableFields={["to", "body"]}
          revision={2}
          planHash="9f2b1c4d5e6f7a8b9c0d1e2f3a4b5c6d"
        />
      </div>

      <PointOfNoReturnBarrier
        steps={[
          { stepKey: "step_1", title: "stripe.subscriptions.update", reversibilityTier: "REVERSIBLE" },
          { stepKey: "step_2", title: "linear.issues.update", reversibilityTier: "REVERSIBLE" },
          {
            stepKey: "step_3",
            title: "stripe.refunds.create",
            reversibilityTier: "IRREVERSIBLE_OUTBOX",
            costNote: "Refund fee 2.9% + $0.30 is not returned",
          },
          {
            stepKey: "step_4",
            title: "resend.emails.send",
            reversibilityTier: "IRREVERSIBLE_OUTBOX",
            costNote: "Emails cannot be unsent",
          },
        ]}
      />

      <CommitDagLiveView
        steps={mockSteps}
        resolutions={[
          { stepKey: "step_3", from: "staged://stripe/refund/01JABCDEF", to: "re_live_9918" },
        ]}
      />

      <RecoveryPrBanner
        changeSetId="cs_demo_recovery"
        parentChangeSetId="cs_demo_normal"
        ambiguousSteps={[
          {
            stepKey: "step_3",
            errorSummary: "504 Gateway Timeout while dispatching the refund",
            sentryIssueUrl: "https://sentry.io/organizations/sikto/issues/12345/",
          },
        ]}
      />

      <AuditLedgerView entries={mockAudit} />

      <div>
        <button
          type="button"
          onClick={() => setConflictOpen(true)}
          className="rounded-md bg-zinc-900 px-3 py-1.5 text-[12px] font-medium text-white dark:bg-zinc-100 dark:text-zinc-900"
        >
          Open 3-way conflict
        </button>
        <ThreeWayConflictModal
          open={conflictOpen}
          changeSetId="cs_demo_conflict"
          stepKey="step_3"
          connector="stripe"
          resourceLabel="stripe.charge ch_456"
          rows={mockConflicts}
          canForceApply
          onClose={() => setConflictOpen(false)}
        />
      </div>
    </div>
  );
}
