import { query, mutation } from "./_generated/server";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { v } from "convex/values";
import { reversibilityTierValidator } from "./schema";
import { stepSucceededElsewhereInChain } from "./recovery";
import { recordAuditEvent } from "./lib/auditOps";
import {
  assertExternalSaasAllowed,
  assertActorCanAccessChangeSet,
  assertSandboxDemoControl,
  resolveActorContext,
  type ActorContext,
} from "./lib/auth";
import {
  assertCanOmit,
  buildReadSnapshot,
  computeChangeSetPlan,
  parseJsonField,
  type PlanStepRecord,
  type PreconditionSnapshotRecord,
} from "./lib/changeSetOps";

const approvalChannelValidator = v.union(
  v.literal("web_ui"),
  v.literal("desktop_local"),
  v.literal("desktop_keychain"),
  v.literal("slack"),
  v.literal("photon_deeplink")
);

const targetEnvironmentValidator = v.union(
  v.literal("sandbox"),
  v.literal("staging"),
  v.literal("production")
);

const EDIT_SIGNATURE_TTL_MS = 15 * 60 * 1000;

function buildIdempotencyKey(
  changeSetId: string,
  stepKey: string,
  revision: number,
  attemptNonce: number
): string {
  return `sikto_${changeSetId}_${stepKey}_v${revision}_a${attemptNonce}`;
}

async function loadChangeSetOrThrow(
  ctx: QueryCtx | MutationCtx,
  changeSetId: Id<"changeSets">
): Promise<Doc<"changeSets">> {
  const changeSet = await ctx.db.get(changeSetId);
  if (!changeSet) {
    throw new Error(`Change set "${changeSetId}" was not found.`);
  }
  return changeSet;
}

async function authorizeChangeSet(
  ctx: QueryCtx | MutationCtx,
  changeSet: Doc<"changeSets">,
  demoSessionId: string | undefined
): Promise<ActorContext> {
  const actor = await resolveActorContext(ctx, {
    orgId: changeSet.orgId,
    demoSessionId,
  });
  assertActorCanAccessChangeSet(actor, changeSet);
  return actor;
}

async function loadSteps(
  ctx: QueryCtx | MutationCtx,
  changeSetId: Id<"changeSets">
): Promise<Doc<"changeSetSteps">[]> {
  return await ctx.db
    .query("changeSetSteps")
    .withIndex("by_changeSet_order", (q) =>
      q.eq("changeSetId", changeSetId)
    )
    .collect();
}

async function loadSnapshots(
  ctx: QueryCtx | MutationCtx,
  changeSetId: Id<"changeSets">
): Promise<Doc<"readSetSnapshots">[]> {
  return await ctx.db
    .query("readSetSnapshots")
    .withIndex("by_changeSet", (q) => q.eq("changeSetId", changeSetId))
    .collect();
}

function toPlanSteps(
  steps: readonly Doc<"changeSetSteps">[]
): PlanStepRecord[] {
  return steps.map((step) => ({
    stepKey: step.stepKey,
    connector: step.connector,
    manifestVersion: step.manifestVersion,
    action: step.action,
    reversibilityTier: step.reversibilityTier,
    argsJson: step.argsJson,
    dependsOnStepKeys: step.dependsOnStepKeys,
    omitted: step.omitted,
  }));
}

function toPreconditions(
  snapshots: readonly Doc<"readSetSnapshots">[]
): PreconditionSnapshotRecord[] {
  return snapshots.map((snapshot) => ({
    connector: snapshot.connector,
    resourceType: snapshot.resourceType,
    resourceId: snapshot.resourceId,
    watchedFields: snapshot.watchedFields,
    watchedValuesJson: snapshot.watchedValuesJson,
    fieldHash: snapshot.fieldHash,
  }));
}

function planFor(
  changeSet: Doc<"changeSets">,
  steps: readonly Doc<"changeSetSteps">[],
  snapshots: readonly Doc<"readSetSnapshots">[],
  revision: number
) {
  return computeChangeSetPlan({
    orgId: changeSet.orgId,
    changeSetId: changeSet._id,
    revision,
    targetEnvironment: changeSet.targetEnvironment,
    steps: toPlanSteps(steps),
    snapshots: toPreconditions(snapshots),
  });
}

async function updateIdempotencyKeys(
  ctx: MutationCtx,
  steps: readonly Doc<"changeSetSteps">[],
  revision: number
): Promise<void> {
  for (const step of steps) {
    if (step.pinnedIdempotencyKey !== undefined) continue;
    await ctx.db.patch(step._id, {
      idempotencyKey: buildIdempotencyKey(
        step.changeSetId,
        step.stepKey,
        revision,
        step.attemptNonce
      ),
    });
  }
}

async function recordEditApprovalEvent(
  ctx: MutationCtx,
  actor: ActorContext,
  changeSet: Doc<"changeSets">,
  args: {
    revision: number;
    planHash: string;
    channel: Doc<"approvalEvents">["channel"];
    signature?: string;
    stepKey?: string;
  }
): Promise<void> {
  const now = Date.now();
  await recordAuditEvent(ctx, {
    orgId: changeSet.orgId,
    changeSetId: changeSet._id,
    eventType: "EDITED",
    payload: {
      stepKey: args.stepKey ?? null,
      revision: args.revision,
      planHash: args.planHash,
      actorId: actor.actorId,
      channel: args.channel,
    },
  });
  await ctx.db.insert("approvalEvents", {
    orgId: changeSet.orgId,
    changeSetId: changeSet._id,
    revision: args.revision,
    planHash: args.planHash,
    actorId: actor.actorId,
    actorRole: actor.actorRole,
    decision: "EDIT",
    channel: args.channel,
    signature: args.signature ?? "",
    jti: `edit:${changeSet._id}:${args.stepKey ?? "step"}:v${args.revision}:${now}`,
    issuedAt: now,
    expiresAt: now + EDIT_SIGNATURE_TTL_MS,
    createdAt: now,
  });
}

function assertEditableStatus(status: Doc<"changeSets">["status"]): void {
  if (
    status !== "DRAFTING" &&
    status !== "OPEN" &&
    status !== "CONFLICT"
  ) {
    throw new Error(
      `Change set cannot be edited while its status is "${status}".`
    );
  }
}

export const listBySession = query({
  args: {
    sessionId: v.string(),
    orgId: v.optional(v.string()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const requestedOrgId =
      args.orgId ??
      (args.demoSessionId !== undefined ? "demo-org" : undefined);
    const actor = await resolveActorContext(ctx, {
      orgId: requestedOrgId,
      demoSessionId: args.demoSessionId,
    });
    if (
      actor.mode === "sandbox" &&
      args.sessionId !== actor.demoSessionId
    ) {
      throw new Error("Sandbox change sets are isolated per demoSessionId.");
    }
    const changeSets = await ctx.db
      .query("changeSets")
      .withIndex("by_session", (q) => q.eq("sessionId", args.sessionId))
      .order("desc")
      .collect();
    return changeSets.filter(
      (changeSet) =>
        changeSet.orgId === actor.orgId &&
        (actor.mode !== "sandbox" ||
          changeSet.sessionId === actor.demoSessionId)
    );
  },
});

export const getBundle = query({
  args: {
    changeSetId: v.id("changeSets"),
    orgId: v.optional(v.string()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await ctx.db.get(args.changeSetId);
    if (!changeSet) return null;

    const actor = await resolveActorContext(ctx, {
      orgId: args.orgId ?? changeSet.orgId,
      demoSessionId: args.demoSessionId,
    });
    assertActorCanAccessChangeSet(actor, changeSet);

    const [steps, readSnapshots, verdicts, approvals, auditEntries] =
      await Promise.all([
        ctx.db
          .query("changeSetSteps")
          .withIndex("by_changeSet_order", (q) =>
            q.eq("changeSetId", args.changeSetId)
          )
          .collect(),
        ctx.db
          .query("readSetSnapshots")
          .withIndex("by_changeSet", (q) =>
            q.eq("changeSetId", args.changeSetId)
          )
          .collect(),
        ctx.db
          .query("policyVerdicts")
          .withIndex("by_changeSet_revision", (q) =>
            q
              .eq("changeSetId", args.changeSetId)
              .eq("revision", changeSet.revision)
          )
          .collect(),
        ctx.db
          .query("approvalEvents")
          .withIndex("by_changeSet", (q) =>
            q.eq("changeSetId", args.changeSetId)
          )
          .collect(),
        ctx.db
          .query("auditLedger")
          .withIndex("by_changeSet_time", (q) =>
            q.eq("changeSetId", args.changeSetId)
          )
          .collect(),
      ]);

    return { changeSet, steps, readSnapshots, verdicts, approvals, auditEntries };
  },
});

export const createDraft = mutation({
  args: {
    orgId: v.string(),
    targetEnvironment: targetEnvironmentValidator,
    title: v.string(),
    agentId: v.string(),
    sessionId: v.string(),
    planHash: v.string(),
    highestTier: reversibilityTierValidator,
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const actor = await resolveActorContext(ctx, {
      orgId: args.orgId,
      demoSessionId: args.demoSessionId,
    });
    assertExternalSaasAllowed(actor, false);

    const sessionId =
      actor.mode === "sandbox" && actor.demoSessionId
        ? actor.demoSessionId
        : args.sessionId;

    return await ctx.db.insert("changeSets", {
      orgId: actor.orgId,
      kind: "NORMAL",
      targetEnvironment: args.targetEnvironment,
      title: args.title,
      agentId: args.agentId,
      sessionId,
      status: "DRAFTING",
      revision: 1,
      planHash: args.planHash,
      highestTier: args.highestTier,
      createdAt: Date.now(),
    });
  },
});

export const stageStep = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    stepKey: v.string(),
    connector: v.string(),
    manifestVersion: v.string(),
    action: v.string(),
    reversibilityTier: reversibilityTierValidator,
    symbolicHandle: v.string(),
    argsJson: v.string(),
    beforeSnapshotJson: v.optional(v.string()),
    semanticDiffJson: v.string(),
    dependsOnStepKeys: v.array(v.string()),
    orderIndex: v.optional(v.number()),
    attemptNonce: v.optional(v.number()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
    await authorizeChangeSet(ctx, changeSet, args.demoSessionId);
    if (changeSet.status !== "DRAFTING") {
      throw new Error(
        `Steps can only be staged while the change set is DRAFTING (current: ${changeSet.status}).`
      );
    }
    parseJsonField(args.argsJson, "argsJson");
    if (args.beforeSnapshotJson !== undefined) {
      parseJsonField(args.beforeSnapshotJson, "beforeSnapshotJson");
    }
    if (args.semanticDiffJson.trim().length === 0) {
      throw new Error("semanticDiffJson is required.");
    }

    const steps = await loadSteps(ctx, args.changeSetId);
    if (steps.some((step) => step.stepKey === args.stepKey)) {
      throw new Error(
        `Step "${args.stepKey}" is already staged in this change set.`
      );
    }

    const nextOrderIndex =
      args.orderIndex ??
      steps.reduce((max, step) => Math.max(max, step.orderIndex), -1) + 1;
    const attemptNonce = args.attemptNonce ?? 1;

    return await ctx.db.insert("changeSetSteps", {
      changeSetId: args.changeSetId,
      stepKey: args.stepKey,
      orderIndex: nextOrderIndex,
      connector: args.connector,
      manifestVersion: args.manifestVersion,
      action: args.action,
      reversibilityTier: args.reversibilityTier,
      symbolicHandle: args.symbolicHandle,
      argsJson: args.argsJson,
      beforeSnapshotJson: args.beforeSnapshotJson,
      semanticDiffJson: args.semanticDiffJson,
      dependsOnStepKeys: args.dependsOnStepKeys,
      omitted: false,
      idempotencyKey: buildIdempotencyKey(
        args.changeSetId,
        args.stepKey,
        changeSet.revision,
        attemptNonce
      ),
      attemptNonce,
      status: "STAGED",
    });
  },
});

export const saveReadSnapshot = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    connector: v.string(),
    resourceType: v.string(),
    resourceId: v.string(),
    watchedFields: v.array(v.string()),
    record: v.any(),
    etagOrUpdatedAt: v.optional(v.string()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
    await authorizeChangeSet(ctx, changeSet, args.demoSessionId);
    if (changeSet.status !== "DRAFTING") {
      throw new Error(
        `Read snapshots can only be recorded while DRAFTING (current: ${changeSet.status}).`
      );
    }

    const { watchedValuesJson, fieldHash } = buildReadSnapshot(
      args.record,
      args.watchedFields
    );
    const capturedAt = Date.now();

    const existing = (await loadSnapshots(ctx, args.changeSetId)).find(
      (snapshot) =>
        snapshot.connector === args.connector &&
        snapshot.resourceType === args.resourceType &&
        snapshot.resourceId === args.resourceId
    );

    const snapshot = {
      changeSetId: args.changeSetId,
      connector: args.connector,
      resourceType: args.resourceType,
      resourceId: args.resourceId,
      watchedFields: args.watchedFields,
      watchedValuesJson,
      fieldHash,
      etagOrUpdatedAt: args.etagOrUpdatedAt,
      capturedAt,
    };

    if (existing) {
      await ctx.db.patch(existing._id, snapshot);
      return existing._id;
    }
    return await ctx.db.insert("readSetSnapshots", snapshot);
  },
});

export const finalizeDraftToOpen = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
    await authorizeChangeSet(ctx, changeSet, args.demoSessionId);
    if (changeSet.status !== "DRAFTING") {
      throw new Error(
        `Only DRAFTING change sets can be finalized (current: ${changeSet.status}).`
      );
    }

    const [steps, snapshots] = await Promise.all([
      loadSteps(ctx, args.changeSetId),
      loadSnapshots(ctx, args.changeSetId),
    ]);
    const plan = planFor(changeSet, steps, snapshots, changeSet.revision);
    await ctx.db.patch(changeSet._id, {
      status: "OPEN",
      planHash: plan.planHash,
      highestTier: plan.highestTier,
    });
    await recordAuditEvent(ctx, {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      eventType: "STAGED",
      payload: {
        kind: changeSet.kind,
        revision: changeSet.revision,
        planHash: plan.planHash,
        stepKeys: steps.map((step) => step.stepKey),
      },
    });
    return {
      changeSetId: changeSet._id,
      status: "OPEN" as const,
      revision: changeSet.revision,
      planHash: plan.planHash,
    };
  },
});

export const editStepInline = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    stepKey: v.string(),
    argsJson: v.optional(v.string()),
    semanticDiffJson: v.optional(v.string()),
    channel: v.optional(approvalChannelValidator),
    signature: v.optional(v.string()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
    const actor = await authorizeChangeSet(
      ctx,
      changeSet,
      args.demoSessionId
    );
    assertEditableStatus(changeSet.status);
    if (args.argsJson === undefined && args.semanticDiffJson === undefined) {
      throw new Error("editStepInline requires argsJson or semanticDiffJson.");
    }
    if (args.argsJson !== undefined) {
      parseJsonField(args.argsJson, "argsJson");
    }
    if (
      args.semanticDiffJson !== undefined &&
      args.semanticDiffJson.trim().length === 0
    ) {
      throw new Error("semanticDiffJson must not be empty.");
    }

    const steps = await loadSteps(ctx, args.changeSetId);
    const target = steps.find((step) => step.stepKey === args.stepKey);
    if (!target) {
      throw new Error(
        `Step "${args.stepKey}" was not found in change set "${args.changeSetId}".`
      );
    }

    const updatedStep: Doc<"changeSetSteps"> = {
      ...target,
      argsJson: args.argsJson ?? target.argsJson,
      semanticDiffJson: args.semanticDiffJson ?? target.semanticDiffJson,
    };
    const updatedSteps = steps.map((step) =>
      step._id === target._id ? updatedStep : step
    );

    const revision = changeSet.revision + 1;
    const snapshots = await loadSnapshots(ctx, args.changeSetId);
    const plan = planFor(changeSet, updatedSteps, snapshots, revision);

    await ctx.db.patch(target._id, {
      argsJson: updatedStep.argsJson,
      semanticDiffJson: updatedStep.semanticDiffJson,
    });
    await updateIdempotencyKeys(ctx, updatedSteps, revision);
    await ctx.db.patch(changeSet._id, {
      revision,
      planHash: plan.planHash,
      highestTier: plan.highestTier,
    });
    await recordEditApprovalEvent(ctx, actor, changeSet, {
      revision,
      planHash: plan.planHash,
      channel: args.channel ?? "web_ui",
      signature: args.signature,
      stepKey: args.stepKey,
    });

    return {
      changeSetId: changeSet._id,
      revision,
      planHash: plan.planHash,
    };
  },
});

export const toggleOmitStep = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    stepKey: v.string(),
    omitted: v.optional(v.boolean()),
    channel: v.optional(approvalChannelValidator),
    signature: v.optional(v.string()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
    const actor = await authorizeChangeSet(
      ctx,
      changeSet,
      args.demoSessionId
    );
    assertEditableStatus(changeSet.status);

    const steps = await loadSteps(ctx, args.changeSetId);
    const target = steps.find((step) => step.stepKey === args.stepKey);
    if (!target) {
      throw new Error(
        `Step "${args.stepKey}" was not found in change set "${args.changeSetId}".`
      );
    }

    const nextOmitted = args.omitted ?? !target.omitted;
    if (nextOmitted === target.omitted) {
      return {
        changeSetId: changeSet._id,
        revision: changeSet.revision,
        planHash: changeSet.planHash,
      };
    }

    if (
      !nextOmitted &&
      changeSet.kind === "RECOVERY" &&
      (await stepSucceededElsewhereInChain(ctx, changeSet, args.stepKey))
    ) {
      throw new Error(
        `Step "${args.stepKey}" already SUCCEEDED in its recovery chain; it cannot be re-enabled.`
      );
    }

    if (nextOmitted) {
      assertCanOmit(
        steps.map((step) => ({
          stepKey: step.stepKey,
          dependsOnStepKeys: step.dependsOnStepKeys,
          omitted: step.omitted,
        })),
        args.stepKey
      );
    }

    const updatedStep: Doc<"changeSetSteps"> = {
      ...target,
      omitted: nextOmitted,
    };
    const updatedSteps = steps.map((step) =>
      step._id === target._id ? updatedStep : step
    );
    const revision = changeSet.revision + 1;
    const snapshots = await loadSnapshots(ctx, args.changeSetId);
    const plan = planFor(changeSet, updatedSteps, snapshots, revision);

    await ctx.db.patch(target._id, { omitted: nextOmitted });
    await updateIdempotencyKeys(ctx, updatedSteps, revision);
    await ctx.db.patch(changeSet._id, {
      revision,
      planHash: plan.planHash,
      highestTier: plan.highestTier,
    });
    await recordEditApprovalEvent(ctx, actor, changeSet, {
      revision,
      planHash: plan.planHash,
      channel: args.channel ?? "web_ui",
      signature: args.signature,
      stepKey: args.stepKey,
    });

    return {
      changeSetId: changeSet._id,
      revision,
      planHash: plan.planHash,
    };
  },
});

export const toggleSimulatedDrift = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    simulatedDrift: v.optional(v.boolean()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
    const actor = await authorizeChangeSet(
      ctx,
      changeSet,
      args.demoSessionId
    );
    assertSandboxDemoControl(actor, changeSet);

    const simulatedDrift =
      args.simulatedDrift ?? !(changeSet.simulatedDrift ?? false);
    await ctx.db.patch(changeSet._id, { simulatedDrift });
    return { changeSetId: changeSet._id, simulatedDrift };
  },
});

export const setSimulatedFailureStep = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    stepKey: v.optional(v.union(v.string(), v.null())),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
    const actor = await authorizeChangeSet(
      ctx,
      changeSet,
      args.demoSessionId
    );
    assertSandboxDemoControl(actor, changeSet);

    const stepKey = args.stepKey ?? null;
    if (stepKey !== null) {
      if (stepKey.trim().length === 0) {
        throw new Error("stepKey must be a non-empty string or null.");
      }
      const steps = await loadSteps(ctx, args.changeSetId);
      if (!steps.some((step) => step.stepKey === stepKey)) {
        throw new Error(
          `Step "${stepKey}" was not found in change set "${args.changeSetId}".`
        );
      }
    }

    await ctx.db.patch(changeSet._id, {
      simulatedFailureStepKey: stepKey ?? undefined,
    });
    return { changeSetId: changeSet._id, simulatedFailureStepKey: stepKey };
  },
});
