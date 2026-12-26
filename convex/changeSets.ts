import { query, mutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc } from "./_generated/dataModel";
import { v } from "convex/values";
import { reversibilityTierValidator } from "./schema";
import { stepSucceededElsewhereInChain } from "./recovery";
import { recordAuditEvent } from "./lib/auditOps";
import {
  assertActorCanAccessChangeSet,
  assertSandboxDemoControl,
  DEMO_ORG_ID,
  resolveActorContext,
  type ActorContext,
} from "./lib/auth";
import {
  assertCanOmit,
  authorizeChangeSet,
  buildIdempotencyKey,
  buildReadSnapshot,
  createDraftCore,
  finalizeDraftToOpenCore,
  loadChangeSetOrThrow,
  loadSnapshots,
  loadSteps,
  parseJsonField,
  planFor,
  saveReadSnapshotCore,
  stageStepCore,
} from "./lib/changeSetOps";
import {
  HEDRA_WALLET_FIELD,
  hedraWalletSnapshotRecord,
  isSimulatedHedraWallet,
} from "./lib/commitDagOps";
import {
  assertSandboxChangeSetLimit,
  assertSandboxStepLimit,
} from "./sandboxCleanup";
import { loadHedraWalletBalance } from "./sandboxProduction";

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
    if (args.orgId === DEMO_ORG_ID) {
      await assertSandboxChangeSetLimit(ctx, args.demoSessionId);
    }
    return await createDraftCore(ctx, args);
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
    if (changeSet.orgId === DEMO_ORG_ID) {
      // Authorize before the limit check so an invalid session gets the
      // isolation error, not a quota message.
      await authorizeChangeSet(ctx, changeSet, args.demoSessionId);
      await assertSandboxStepLimit(ctx, changeSet.sessionId);
    }
    return await stageStepCore(ctx, args);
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
    return await saveReadSnapshotCore(ctx, args);
  },
});

export const finalizeDraftToOpen = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    return await finalizeDraftToOpenCore(ctx, args);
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

/** Steps named by the 3-way conflict the CAS pre-flight stored. */
function conflictingStepKeys(conflictJson: string | undefined): string[] {
  if (conflictJson === undefined) return [];
  const { entries = [] } = parseJsonField(conflictJson, "conflictJson") as {
    entries?: Array<{ stepKey: string | null }>;
  };
  return entries.flatMap((entry) => entry.stepKey ?? []);
}

/** Fields named by the 3-way conflict the CAS pre-flight stored. */
function conflictingFields(conflictJson: string | undefined): string[] {
  if (conflictJson === undefined) return [];
  const { entries = [] } = parseJsonField(conflictJson, "conflictJson") as {
    entries?: Array<{ field?: string }>;
  };
  return entries.flatMap((entry) => entry.field ?? []);
}

/** `stepKey` plus every active step that depends on it, in plan order. */
function withActiveDependents(
  steps: readonly Doc<"changeSetSteps">[],
  stepKey: string
): string[] {
  const dropped = new Set([stepKey]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const step of steps) {
      if (step.omitted || dropped.has(step.stepKey)) continue;
      if (step.dependsOnStepKeys.some((key) => dropped.has(key))) {
        dropped.add(step.stepKey);
        grew = true;
      }
    }
  }
  return steps
    .filter((step) => dropped.has(step.stepKey))
    .map((step) => step.stepKey);
}

/**
 * Accept the current simulated Hedra wallet balance for the remaining steps:
 * after the conflicting step is left out, the same production edit must not
 * block the PR again.
 */
async function rebaseSimulatedWalletSnapshots(
  ctx: MutationCtx,
  changeSet: Doc<"changeSets">,
  snapshots: readonly Doc<"readSetSnapshots">[]
): Promise<Doc<"readSetSnapshots">[]> {
  const walletSnapshots = snapshots.filter(
    (snapshot) =>
      isSimulatedHedraWallet(snapshot.connector, snapshot.resourceType) &&
      snapshot.watchedFields.includes(HEDRA_WALLET_FIELD)
  );
  if (walletSnapshots.length === 0) return [...snapshots];

  const balanceUsd = await loadHedraWalletBalance(ctx, changeSet.sessionId);
  const { watchedValuesJson, fieldHash } = buildReadSnapshot(
    hedraWalletSnapshotRecord(balanceUsd),
    [HEDRA_WALLET_FIELD]
  );
  const rebased = new Map<string, Doc<"readSetSnapshots">>();
  const capturedAt = Date.now();
  for (const snapshot of walletSnapshots) {
    await ctx.db.patch(snapshot._id, {
      watchedValuesJson,
      fieldHash,
      capturedAt,
    });
    rebased.set(snapshot._id, {
      ...snapshot,
      watchedValuesJson,
      fieldHash,
      capturedAt,
    });
  }
  return snapshots.map((snapshot) => rebased.get(snapshot._id) ?? snapshot);
}

/**
 * Reviewer resolution of a 3-way conflict.
 *
 *  - `DROP_STEP` omits the conflicting step and the steps that depend on it.
 *    The PR returns to `OPEN` with a new `planHash`, so it needs a fresh
 *    approval; any other drifted step conflicts again at the next merge.
 *  - `RERUN_AGENT` rejects this PR: the plan was built on stale reads, so the
 *    agent has to open a new one.
 *
 * Neither path lets the drifted plan through unchanged. Force Apply is not
 * offered here.
 */
export const resolveConflict = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    resolution: v.union(v.literal("DROP_STEP"), v.literal("RERUN_AGENT")),
    stepKey: v.optional(v.string()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
    const actor = await authorizeChangeSet(ctx, changeSet, args.demoSessionId);
    if (changeSet.status !== "CONFLICT") {
      throw new Error(
        `Change set is not in CONFLICT (current: ${changeSet.status}).`
      );
    }

    const finish = async (result: {
      status: "OPEN" | "REJECTED";
      revision: number;
      planHash: string;
      droppedStepKeys: string[];
    }) => {
      await recordAuditEvent(ctx, {
        orgId: changeSet.orgId,
        changeSetId: changeSet._id,
        eventType: "CONFLICT_RESOLVED",
        payload: {
          resolution: args.resolution,
          actorId: actor.actorId,
          ...result,
        },
      });
      return { changeSetId: changeSet._id, ...result };
    };

    if (args.resolution === "RERUN_AGENT") {
      await ctx.db.patch(changeSet._id, { status: "REJECTED" });
      return await finish({
        status: "REJECTED",
        revision: changeSet.revision,
        planHash: changeSet.planHash,
        droppedStepKeys: [],
      });
    }

    const stepKey = args.stepKey;
    if (
      stepKey === undefined ||
      !conflictingStepKeys(changeSet.conflictJson).includes(stepKey)
    ) {
      throw new Error(`Step "${stepKey ?? ""}" is not part of the conflict.`);
    }

    const steps = await loadSteps(ctx, args.changeSetId);
    const droppedStepKeys = withActiveDependents(steps, stepKey);
    const updatedSteps = steps.map((step) =>
      droppedStepKeys.includes(step.stepKey) ? { ...step, omitted: true } : step
    );
    for (const step of steps) {
      if (droppedStepKeys.includes(step.stepKey)) {
        await ctx.db.patch(step._id, { omitted: true });
      }
    }

    if (updatedSteps.every((step) => step.omitted)) {
      await ctx.db.patch(changeSet._id, { status: "REJECTED" });
      return await finish({
        status: "REJECTED",
        revision: changeSet.revision,
        planHash: changeSet.planHash,
        droppedStepKeys,
      });
    }

    // The read-set snapshots stay: the CAS pre-flight skips those of omitted
    // steps, and re-enabling a dropped step brings its check back.
    const revision = changeSet.revision + 1;
    const snapshots = conflictingFields(changeSet.conflictJson).includes(
      HEDRA_WALLET_FIELD
    )
      ? await rebaseSimulatedWalletSnapshots(
          ctx,
          changeSet,
          await loadSnapshots(ctx, args.changeSetId)
        )
      : await loadSnapshots(ctx, args.changeSetId);
    const plan = planFor(changeSet, updatedSteps, snapshots, revision);
    await updateIdempotencyKeys(ctx, updatedSteps, revision);
    await ctx.db.patch(changeSet._id, {
      status: "OPEN",
      revision,
      planHash: plan.planHash,
      highestTier: plan.highestTier,
      conflictJson: undefined,
    });
    return await finish({
      status: "OPEN",
      revision,
      planHash: plan.planHash,
      droppedStepKeys,
    });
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
