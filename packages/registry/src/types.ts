/**
 * Open SaaS Capability Registry contracts.
 *
 * A `ConnectorManifest` is the semantic knowledge a connector contributes to
 * Sikto: how raw MCP tools map onto canonical actions, which actions are
 * reversible (and under which arguments), which fields guard against drift,
 * and how an action is compensated by a Revert PR.
 */

import type { IdempotencyStrategy, ReversibilityTier } from "@sikto/core";

export type { IdempotencyStrategy, ReversibilityTier };

/**
 * Static tier or argument-dependent tier resolver.
 *
 * Stripe `subscriptions.update` is the canonical example: `proration_behavior:
 * "none"` is Tier 1 (`REVERSIBLE`), any proration is Tier 3
 * (`IRREVERSIBLE_OUTBOX`).
 */
export type ReversibilityTierResolver =
  | ReversibilityTier
  | ((args: Record<string, unknown>) => ReversibilityTier);

export interface BlastRadiusEstimate {
  affectedRecords: number;
  estimatedCostUsd?: number;
  summary: string;
}

export interface InverseTemplate {
  /** Canonical action that compensates the original action. */
  action: string;
  /** Build the compensation arguments from the captured before-snapshot. */
  mapArgsFromBefore: (
    before: Record<string, unknown>,
    createdId?: string,
  ) => Record<string, unknown>;
}

export interface ActionCapabilitySpec {
  action: string;
  mode: "READ" | "WRITE";
  reversibilityTier: ReversibilityTierResolver;
  idempotencyStrategy: IdempotencyStrategy;
  watchedCasFields: string[];
  commitBarrier?: boolean;
  previewEndpoint?: string;
  lossyWarning?: string;
  editableFields?: string[];
  inverseTemplate?: InverseTemplate;
  estimateBlastRadius: (
    before: unknown,
    args: Record<string, unknown>,
  ) => BlastRadiusEstimate;
}

export interface McpToolBinding {
  canonicalAction: string;
  mapArgs?: (raw: Record<string, unknown>) => Record<string, unknown>;
}

export interface ConnectorManifest {
  connector: string;
  version: string;
  mcpToolBindings: Record<string, McpToolBinding>;
  actions: Record<string, ActionCapabilitySpec>;
}

/** One field-level Before/After entry of a semantic diff. */
export interface SemanticDiffEntry {
  path: string;
  before: unknown;
  after: unknown;
  change: "added" | "removed" | "changed";
}

export interface SemanticDiffResult {
  connector: string;
  action: string;
  failSafe: boolean;
  entries: SemanticDiffEntry[];
}

export interface ResolvedActionCapability {
  connector: string;
  action: string;
  spec: ActionCapabilitySpec;
  reversibilityTier: ReversibilityTier;
  idempotencyStrategy: IdempotencyStrategy;
  /** True when no manifest action matched and the fail-safe default is used. */
  failSafe: boolean;
}

export interface ResolvedMcpTool {
  connector: string;
  toolName: string;
  action: string;
  args: Record<string, unknown>;
  binding?: McpToolBinding;
  capability: ResolvedActionCapability;
  failSafe: boolean;
}

export interface InverseAction {
  action: string;
  args: Record<string, unknown>;
}

/** Complete evaluation of one connector action before it is staged. */
export interface ActionEvaluation {
  connector: string;
  action: string;
  failSafe: boolean;
  spec: ActionCapabilitySpec;
  reversibilityTier: ReversibilityTier;
  idempotencyStrategy: IdempotencyStrategy;
  diff: SemanticDiffEntry[];
  blastRadius: BlastRadiusEstimate;
  inverse?: InverseAction;
  lossyWarning?: string;
  editableFields?: string[];
  needsCommitBarrier: boolean;
}
