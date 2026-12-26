import type {
  ChangeSetKind,
  ChangeSetStatus,
  ReversibilityTier,
  StepStatus,
  TargetEnvironment,
} from "./types";

/** A single row in the Business PR inbox. */
export interface PrInboxItem {
  changeSetId: string;
  title: string;
  kind: ChangeSetKind;
  status: ChangeSetStatus;
  /** Revision counter; the inbox renders it as `v1`, `v2`, ... */
  revision: number;
  /** Canonical plan hash of the current revision. */
  planHash: string;
  targetEnvironment: TargetEnvironment;
  agentId: string;
  highestTier: ReversibilityTier;
  estimatedCostUsd?: number;
  createdAt: number;
  /** Number of steps in the commit DAG. */
  stepCount?: number;
  /** Present when the PR was spawned as a Recovery PR. */
  parentChangeSetId?: string;
}

/** One field-level change rendered by the semantic diff viewer. */
export interface SemanticDiffEntry {
  /** Dotted path of the changed field, e.g. `amount_refunded`. */
  path: string;
  /** Previous value; `undefined` means the field did not exist. */
  before?: unknown;
  /** Proposed value; `undefined` means the field is removed. */
  after?: unknown;
  /** Change kind; inferred from the presence of `before`/`after` when omitted. */
  kind?: "modified" | "added" | "removed";
}

/** A node of the commit DAG as rendered by the live view. */
export interface DagStep {
  stepKey: string;
  orderIndex: number;
  connector: string;
  action: string;
  reversibilityTier: ReversibilityTier;
  status: StepStatus;
  /** Symbolic CoW handle, e.g. `staged://stripe/refund/01J...`. */
  symbolicHandle?: string;
  /** Production resource id once the step has been dispatched. */
  productionResourceId?: string;
  /** Hedra job id once the step submitted a generation. */
  hedraJobId?: string;
  /** Last observed Hedra job status (`IN_QUEUE`, `COMPLETED`, `FAILED`, ...). */
  hedraJobStatus?: string;
  /** Output URL of the generated asset (image/video/audio). */
  outputUrl?: string;
  /** MIME type of the output, used to choose the preview kind. */
  outputContentType?: string;
  dependsOnStepKeys: string[];
  errorSummary?: string;
  sentryEventId?: string;
}

/** A single hash-chained audit ledger entry. */
export interface AuditLedgerEntry {
  eventType: string;
  payloadHash: string;
  prevEntryHash: string;
  entryHash: string;
  timestamp: number;
  /** Whether the Ed25519 signature of this entry verified. */
  signatureVerified?: boolean;
  actorId?: string;
}

/** One conflicting field in a 3-way business merge conflict. */
export interface ConflictRow {
  /** Step whose read drifted, when known. */
  stepKey?: string;
  /** Field path, e.g. `amount_refunded`. */
  field: string;
  /** Value captured when the agent took its snapshot. */
  snapshotAgentValue: string;
  /** Current production value. */
  productionValue: string;
  /** Value the agent planned to write. */
  agentPlanValue: string;
  /** Whether production drifted away from the snapshot. */
  drifted?: boolean;
}

/** Resolution of a symbolic handle once the step reached production. */
export interface HandleResolution {
  stepKey: string;
  /** Symbolic handle before dispatch. */
  from: string;
  /** Production resource id after dispatch. */
  to: string;
}
