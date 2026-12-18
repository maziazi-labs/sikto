/**
 * Recovery PR spawning.
 *
 * A failed or ambiguous commit produces a child `RECOVERY` change set that
 * inherits the live bindings of the steps that already succeeded and carries
 * only the failed/ambiguous steps for reconciliation. Steps that depend on a
 * failed step (e.g. the outbox email `step_4`) are never copied, so the
 * recovery path cannot double-send an email.
 */

import { v } from "convex/values";

import { internalMutation } from "./_generated/server";
import { computeChangeSetPlan } from "./lib/changeSetOps";
import {
  buildIdempotencyKey,
  toPlanStepRecords,
  toPreconditionRecords,
} from "./lib/commitDagOps";

export interface InheritedBindings {
  readonly handles: Record<string, string>;
  readonly stepIds: Record<string, string>;
}

export const spawnRecoveryPr = internalMutation({
  args: {
    parentChangeSetId: v.id("changeSets"),
    failedStepKey: v.optional(v.string()),
    trigger: v.optional(
      v.union(v.literal("FAILURE"), v.literal("WATCHDOG")),
    ),
  },
  handler: async (ctx, args) => {
    const parent = await ctx.db.get(args.parentChangeSetId);
    if (!parent) {
      throw new Error(
        `Parent change set "${args.parentChangeSetId}" was not found.`,
      );
    }

    const siblings = await ctx.db
      .query("changeSets")
      .withIndex("by_org_status", (q) => q.eq("orgId", parent.orgId))
      .collect();
    const existing = siblings.find(
      (candidate) =>
        candidate.kind === "RECOVERY" &&
        candidate.parentChangeSetId === parent._id,
    );
    if (existing) {
      return {
        recoveryChangeSetId: existing._id,
        created: false as const,
        failedStepKey: args.failedStepKey ?? null,
        stepKeys: [] as string[],
      };
    }

    const [steps, snapshots] = await Promise.all([
      ctx.db
        .query("changeSetSteps")
        .withIndex("by_changeSet_order", (q) =>
          q.eq("changeSetId", parent._id),
        )
        .collect(),
      ctx.db
        .query("readSetSnapshots")
        .withIndex("by_changeSet", (q) => q.eq("changeSetId", parent._id))
        .collect(),
    ]);

    const inherited: InheritedBindings = { handles: {}, stepIds: {} };
    for (const step of steps) {
      if (step.status === "SUCCEEDED" && step.productionResourceId) {
        inherited.stepIds[step.stepKey] = step.productionResourceId;
        if (step.symbolicHandle) {
          inherited.handles[step.symbolicHandle] = step.productionResourceId;
        }
      }
    }

    const selected = steps.filter(
      (step) =>
        !step.omitted &&
        (step.status === "FAILED" ||
          step.status === "AMBIGUOUS" ||
          (args.failedStepKey !== undefined &&
            step.stepKey === args.failedStepKey)),
    );
    if (selected.length === 0) {
      return {
        recoveryChangeSetId: null,
        created: false as const,
        failedStepKey: args.failedStepKey ?? null,
        stepKeys: [] as string[],
      };
    }

    const selectedKeys = new Set(selected.map((step) => step.stepKey));
    const inheritedBindingsJson = JSON.stringify(inherited);
    const now = Date.now();
    const failedStepKey = args.failedStepKey ?? selected[0]?.stepKey ?? "step";

    const recoveryChangeSetId = await ctx.db.insert("changeSets", {
      orgId: parent.orgId,
      kind: "RECOVERY",
      targetEnvironment: parent.targetEnvironment,
      title: `Recovery: ${failedStepKey} failed while committing "${parent.title}"`,
      agentId: parent.agentId,
      sessionId: parent.sessionId,
      status: "OPEN",
      revision: 1,
      planHash: "",
      highestTier: parent.highestTier,
      parentChangeSetId: parent._id,
      inheritedBindingsJson,
      createdAt: now,
    });

    for (let index = 0; index < selected.length; index += 1) {
      const step = selected[index];
      if (!step) continue;
      const doc = {
        changeSetId: recoveryChangeSetId,
        stepKey: step.stepKey,
        orderIndex: index,
        connector: step.connector,
        manifestVersion: step.manifestVersion,
        action: step.action,
        reversibilityTier: step.reversibilityTier,
        symbolicHandle: step.symbolicHandle,
        argsJson: step.argsJson,
        semanticDiffJson: step.semanticDiffJson,
        dependsOnStepKeys: step.dependsOnStepKeys.filter((key) =>
          selectedKeys.has(key),
        ),
        omitted: false,
        idempotencyKey: buildIdempotencyKey(
          recoveryChangeSetId,
          step.stepKey,
          1,
          step.attemptNonce,
        ),
        attemptNonce: step.attemptNonce,
        status: "STAGED" as const,
        reconciliationStatus: "PENDING_RECONCILE",
        ...(step.beforeSnapshotJson !== undefined
          ? { beforeSnapshotJson: step.beforeSnapshotJson }
          : {}),
      };
      await ctx.db.insert("changeSetSteps", doc);
    }

    for (const snapshot of snapshots) {
      await ctx.db.insert("readSetSnapshots", {
        changeSetId: recoveryChangeSetId,
        connector: snapshot.connector,
        resourceType: snapshot.resourceType,
        resourceId: snapshot.resourceId,
        watchedFields: snapshot.watchedFields,
        watchedValuesJson: snapshot.watchedValuesJson,
        fieldHash: snapshot.fieldHash,
        ...(snapshot.etagOrUpdatedAt !== undefined
          ? { etagOrUpdatedAt: snapshot.etagOrUpdatedAt }
          : {}),
        capturedAt: snapshot.capturedAt,
      });
    }

    const recoverySteps = await ctx.db
      .query("changeSetSteps")
      .withIndex("by_changeSet_order", (q) =>
        q.eq("changeSetId", recoveryChangeSetId),
      )
      .collect();
    const recoverySnapshots = await ctx.db
      .query("readSetSnapshots")
      .withIndex("by_changeSet", (q) =>
        q.eq("changeSetId", recoveryChangeSetId),
      )
      .collect();
    const plan = computeChangeSetPlan({
      orgId: parent.orgId,
      changeSetId: recoveryChangeSetId,
      revision: 1,
      targetEnvironment: parent.targetEnvironment,
      steps: toPlanStepRecords(recoverySteps),
      snapshots: toPreconditionRecords(recoverySnapshots),
    });
    await ctx.db.patch(recoveryChangeSetId, {
      planHash: plan.planHash,
      highestTier: plan.highestTier,
    });

    return {
      recoveryChangeSetId,
      created: true as const,
      failedStepKey,
      stepKeys: selected.map((step) => step.stepKey),
    };
  },
});
