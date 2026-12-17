import type {
  AuditLedgerEntry,
  ChangeSetBundle,
  ConflictRow,
  DagStep,
  PrInboxItem,
  SemanticDiffEntry,
  SiktoTransport,
} from "../src/index";

/**
 * In-memory transport used by the static demo SPA and the SSR smoke build.
 *
 * It intentionally implements the same contract as the Convex and local
 * HTTP/SSE transports, proving that `@sikto/ui` needs nothing else.
 */
export const mockItems: PrInboxItem[] = [
  {
    changeSetId: "cs_demo_normal",
    title: "Downgrade Pro → Starter after double billing",
    kind: "NORMAL",
    status: "OPEN",
    revision: 2,
    planHash: "9f2b1c4d5e6f7a8b9c0d1e2f3a4b5c6d",
    targetEnvironment: "production",
    agentId: "agent_mastra",
    highestTier: "IRREVERSIBLE_OUTBOX",
    estimatedCostUsd: 0.3,
    createdAt: 1_767_000_000_000,
    stepCount: 4,
  },
  {
    changeSetId: "cs_demo_conflict",
    title: "Refund ch_456 (production drift detected)",
    kind: "NORMAL",
    status: "CONFLICT",
    revision: 1,
    planHash: "11223344556677889900aabbccddeeff",
    targetEnvironment: "production",
    agentId: "agent_mastra",
    highestTier: "IRREVERSIBLE_OUTBOX",
    estimatedCostUsd: 0.3,
    createdAt: 1_767_000_100_000,
    stepCount: 4,
  },
  {
    changeSetId: "cs_demo_recovery",
    title: "Recovery: refund dispatch ambiguous",
    kind: "RECOVERY",
    status: "PARTIAL_FAILED",
    revision: 1,
    planHash: "aabbccddeeff00112233445566778899",
    targetEnvironment: "production",
    agentId: "agent_mastra",
    highestTier: "IRREVERSIBLE_OUTBOX",
    createdAt: 1_767_000_200_000,
    stepCount: 1,
  },
];

export const mockSteps: DagStep[] = [
  {
    stepKey: "step_1",
    orderIndex: 1,
    connector: "stripe",
    action: "subscriptions.update",
    reversibilityTier: "REVERSIBLE",
    status: "SUCCEEDED",
    dependsOnStepKeys: [],
    productionResourceId: "re_live_0001",
  },
  {
    stepKey: "step_2",
    orderIndex: 2,
    connector: "linear",
    action: "issues.update",
    reversibilityTier: "REVERSIBLE",
    status: "SUCCEEDED",
    dependsOnStepKeys: ["step_1"],
    productionResourceId: "re_live_1111",
  },
  {
    stepKey: "step_3",
    orderIndex: 3,
    connector: "stripe",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    status: "DISPATCHING",
    dependsOnStepKeys: ["step_1"],
    symbolicHandle: "staged://stripe/refund/01JABCDEF",
  },
  {
    stepKey: "step_4",
    orderIndex: 4,
    connector: "resend",
    action: "emails.send",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    status: "STAGED",
    dependsOnStepKeys: ["step_3"],
    symbolicHandle: "staged://resend/email/01JABCDEF",
  },
];

export const mockDiff: SemanticDiffEntry[] = [
  { path: "amount_refunded", before: "$0.00", after: "Refund $99.00" },
  {
    path: "email.body",
    before: "Your refund is on the way.",
    after: "Your refund of {{step_3.id}} is on the way.",
  },
];

export const mockConflicts: ConflictRow[] = [
  {
    field: "amount_refunded",
    snapshotAgentValue: "$0.00",
    productionValue: "$99.00",
    agentPlanValue: "Refund $99.00",
    drifted: true,
  },
];

export const mockAudit: AuditLedgerEntry[] = [
  {
    eventType: "CHANGESET_CREATED",
    payloadHash: "aa11bb22cc33dd44",
    prevEntryHash: "0000000000000000",
    entryHash: "1111111111111111",
    timestamp: 1_767_000_000_000,
    signatureVerified: true,
    actorId: "agent_mastra",
  },
  {
    eventType: "PLAN_SIGNED",
    payloadHash: "ee55ff66aa77bb88",
    prevEntryHash: "1111111111111111",
    entryHash: "2222222222222222",
    timestamp: 1_767_000_030_000,
    signatureVerified: true,
    actorId: "approver_1",
  },
];

export function createMockTransport(): SiktoTransport {
  return {
    async listChangeSets(): Promise<PrInboxItem[]> {
      return mockItems;
    },
    async getChangeSet(changeSetId: string): Promise<ChangeSetBundle> {
      const changeSet = mockItems.find((item) => item.changeSetId === changeSetId) ?? mockItems[0];
      return {
        changeSet,
        steps: mockSteps,
        diff: mockDiff,
        audit: mockAudit,
        conflicts: mockConflicts,
      };
    },
    async updateStepArgs(_changeSetId, _stepKey, patch) {
      return {
        revision: (patch.omitted === undefined ? 2 : 3) as number,
        planHash: "9f2b1c4d5e6f7a8b9c0d1e2f3a4b5c6e",
      };
    },
    async resolveConflict() {},
    async reconcileStep() {},
    async approveAndLock() {},
  };
}
