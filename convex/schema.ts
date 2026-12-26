import { defineSchema, defineTable } from "convex/server";
import { v } from "convex/values";

export const reversibilityTierValidator = v.union(
  v.literal("REVERSIBLE"),
  v.literal("NATIVE_DRAFT"),
  v.literal("IRREVERSIBLE_OUTBOX")
);

export const changeSetStatusValidator = v.union(
  v.literal("DRAFTING"),
  v.literal("OPEN"),
  v.literal("CONFLICT"),
  v.literal("APPROVED"),
  v.literal("COMMITTING"),
  v.literal("MERGED"),
  v.literal("PARTIAL_FAILED"),
  v.literal("REJECTED")
);

export const stepStatusValidator = v.union(
  v.literal("DRAFTING"),
  v.literal("STAGED"),
  v.literal("POLICY_CHECKED"),
  v.literal("APPROVED"),
  v.literal("PRECONDITION_VERIFIED"),
  v.literal("DISPATCHING"),
  v.literal("SUCCEEDED"),
  v.literal("AMBIGUOUS"),
  v.literal("FAILED"),
  v.literal("SKIPPED")
);

export default defineSchema({
  organizations: defineTable({
    workosOrgId: v.string(),
    slug: v.string(),
    publicKeyEd25519: v.string(),
    policyConfigJson: v.optional(v.string()),
  }).index("by_workosOrgId", ["workosOrgId"]),

  /**
   * Simulated live SaaS records of one visitor's Sandbox Mode production tab.
   * `fieldsJson` holds flat `field.path -> value` pairs; `baselineJson` keeps
   * the values captured by the agent's read snapshots so CAS can report a
   * 3-way conflict for any production edit.
   */
  sandboxProduction: defineTable({
    demoSessionId: v.string(),
    connector: v.string(),
    resourceType: v.string(),
    resourceId: v.string(),
    fieldsJson: v.string(),
    baselineJson: v.string(),
    updatedAt: v.number(),
  })
    .index("by_session", ["demoSessionId"])
    .index("by_session_resource", [
      "demoSessionId",
      "connector",
      "resourceType",
      "resourceId",
    ]),

  changeSets: defineTable({
    orgId: v.string(),
    kind: v.union(v.literal("NORMAL"), v.literal("REVERT"), v.literal("RECOVERY")),
    targetEnvironment: v.union(
      v.literal("sandbox"),
      v.literal("staging"),
      v.literal("production")
    ),
    title: v.string(),
    agentId: v.string(),
    sessionId: v.string(),
    status: changeSetStatusValidator,
    revision: v.number(),
    planHash: v.string(),
    executionRunId: v.optional(v.string()),
    estimatedCostUsd: v.optional(v.number()),
    highestTier: reversibilityTierValidator,
    simulatedDrift: v.optional(v.boolean()),
    simulatedFailureStepKey: v.optional(v.string()),
    parentChangeSetId: v.optional(v.id("changeSets")),
    inheritedBindingsJson: v.optional(v.string()),
    /** 3-way business merge conflict data captured by the CAS pre-flight. */
    conflictJson: v.optional(v.string()),
    /** Reason the last execution attempt aborted or failed. */
    executionError: v.optional(v.string()),
    createdAt: v.number(),
  })
    .index("by_org_status", ["orgId", "status"])
    .index("by_org_created", ["orgId", "createdAt"])
    .index("by_session", ["sessionId"])
    .index("by_parent", ["parentChangeSetId"]),

  changeSetSteps: defineTable({
    changeSetId: v.id("changeSets"),
    stepKey: v.string(),
    orderIndex: v.number(),
    connector: v.string(),
    manifestVersion: v.string(),
    action: v.string(),
    reversibilityTier: reversibilityTierValidator,
    symbolicHandle: v.string(),
    argsJson: v.string(),
    beforeSnapshotJson: v.optional(v.string()),
    semanticDiffJson: v.string(),
    dependsOnStepKeys: v.array(v.string()),
    omitted: v.boolean(),
    idempotencyKey: v.string(),
    /**
     * Idempotency key inherited from an earlier attempt (an AMBIGUOUS step
     * retried by a Recovery PR). When set it is dispatched verbatim, so the
     * connector can de-duplicate; edits and revision bumps never rewrite it.
     */
    pinnedIdempotencyKey: v.optional(v.string()),
    attemptNonce: v.number(),
    status: stepStatusValidator,
    reconciliationStatus: v.optional(v.string()),
    dispatchedAt: v.optional(v.number()),
    productionResourceId: v.optional(v.string()),
    productionOutputJson: v.optional(v.string()),
    /** Hedra v3 job id when the step dispatched a live generation. */
    hedraJobId: v.optional(v.string()),
    /** Last observed Hedra job status (`IN_QUEUE`, `COMPLETED`, `FAILED`, ...). */
    hedraJobStatus: v.optional(v.string()),
    /** Output URL of the generated asset (live Hedra output or sandbox placeholder). */
    outputUrl: v.optional(v.string()),
    /** MIME type of the output, used by the DAG view to choose a preview. */
    outputContentType: v.optional(v.string()),
    errorSummary: v.optional(v.string()),
    sentryEventId: v.optional(v.string()),
  }).index("by_changeSet_order", ["changeSetId", "orderIndex"]),

  readSetSnapshots: defineTable({
    changeSetId: v.id("changeSets"),
    connector: v.string(),
    resourceType: v.string(),
    resourceId: v.string(),
    watchedFields: v.array(v.string()),
    watchedValuesJson: v.string(),
    fieldHash: v.string(),
    etagOrUpdatedAt: v.optional(v.string()),
    capturedAt: v.number(),
  }).index("by_changeSet", ["changeSetId"]),

  policyVerdicts: defineTable({
    changeSetId: v.id("changeSets"),
    revision: v.number(),
    planHash: v.string(),
    provider: v.union(
      v.literal("deterministic"),
      v.literal("workos_airlock"),
      v.literal("composio_firewall")
    ),
    verdict: v.union(
      v.literal("ALLOW"),
      v.literal("DENY"),
      v.literal("NEEDS_APPROVAL")
    ),
    reasons: v.array(v.string()),
    externalRef: v.optional(v.string()),
    evaluatedAt: v.number(),
  }).index("by_changeSet_revision", ["changeSetId", "revision"]),

  approvalEvents: defineTable({
    orgId: v.string(),
    changeSetId: v.id("changeSets"),
    revision: v.number(),
    planHash: v.string(),
    actorId: v.string(),
    actorRole: v.string(),
    decision: v.union(
      v.literal("APPROVE"),
      v.literal("REJECT"),
      v.literal("EDIT")
    ),
    channel: v.union(
      v.literal("web_ui"),
      v.literal("desktop_local"),
      v.literal("desktop_keychain"),
      v.literal("slack"),
      v.literal("photon_deeplink")
    ),
    signature: v.string(),
    jti: v.string(),
    issuedAt: v.number(),
    expiresAt: v.number(),
    createdAt: v.number(),
  }).index("by_changeSet", ["changeSetId"]),

  auditLedger: defineTable({
    orgId: v.string(),
    changeSetId: v.id("changeSets"),
    eventType: v.string(),
    payloadHash: v.string(),
    prevEntryHash: v.string(),
    entryHash: v.string(),
    timestamp: v.number(),
  })
    .index("by_changeSet_time", ["changeSetId", "timestamp"])
    .index("by_org_time", ["orgId", "timestamp"]),
});
