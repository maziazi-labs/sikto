/**
 * Atomic merge lock (`approveAndLock`) and the V8-side state transitions the
 * Node commit-DAG action is allowed to perform.
 *
 * The `"use node"` executor in `convex/commitDag.ts` never writes to the
 * database directly: every step transition goes through the internal
 * mutations below, which keep the lock (`executionRunId`) enforced and make
 * the Commit DAG stream live to subscribed clients.
 */

import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

import {
  computePayloadHash,
  signApprovalPayload,
  type ApprovalPayload,
} from "@sikto/core";

import {
  internalMutation,
  internalQuery,
  mutation,
} from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import {
  assertActorCanAccessChangeSet,
  resolveActorContext,
} from "./lib/auth";
import { propagateRecoveryMerge } from "./recovery";
import { recordAuditEvent } from "./lib/auditOps";
import { computeChangeSetPlan } from "./lib/changeSetOps";
import {
  STUCK_COMMIT_WATCHDOG_MS,
  approvalPayloadFromRecord,
  checkCasPreflight,
  readSigningKey,
  toPlanStepRecords,
  toPreconditionRecords,
} from "./lib/commitDagOps";

const APPROVAL_TTL_MS = 5 * 60 * 1000;

const approvalChannelValidator = v.union(
  v.literal("web_ui"),
  v.literal("desktop_local"),
  v.literal("desktop_keychain"),
  v.literal("slack"),
  v.literal("photon_deeplink"),
);

const executeRef = makeFunctionReference<
  "action",
  { changeSetId: Id<"changeSets">; executionRunId: string },
  unknown
>("commitDag:execute");

const reapStuckRef = makeFunctionReference<
  "action",
  { changeSetId: Id<"changeSets">; executionRunId: string },
  unknown
>("commitDag:reapStuckCommit");

function newJti(now: number): string {
  const cryptoLike = (
    globalThis as { crypto?: { randomUUID?: () => string } }
  ).crypto;
  if (cryptoLike?.randomUUID) {
    return cryptoLike.randomUUID();
  }
  return `jti_${now}_${Math.random().toString(36).slice(2, 12)}`;
}

async function loadLockedChangeSet(
  ctx: MutationCtx,
  changeSetId: Id<"changeSets">,
  executionRunId: string,
): Promise<Doc<"changeSets">> {
  const changeSet = await ctx.db.get(changeSetId);
  if (!changeSet) {
    throw new Error(`Change set "${changeSetId}" was not found.`);
  }
  if (
    changeSet.status !== "COMMITTING" ||
    changeSet.executionRunId !== executionRunId
  ) {
    throw new Error(
      `Commit execution lock is not held by run "${executionRunId}" (status: ${changeSet.status}).`,
    );
  }
  return changeSet;
}

async function loadStepByKey(
  ctx: MutationCtx,
  changeSetId: Id<"changeSets">,
  stepKey: string,
): Promise<Doc<"changeSetSteps">> {
  const steps = await ctx.db
    .query("changeSetSteps")
    .withIndex("by_changeSet_order", (q) =>
      q.eq("changeSetId", changeSetId),
    )
    .collect();
  const step = steps.find((candidate) => candidate.stepKey === stepKey);
  if (!step) {
    throw new Error(
      `Step "${stepKey}" was not found in change set "${changeSetId}".`,
    );
  }
  return step;
}

/**
 * Atomic approve-and-lock mutation (runs in the V8 isolate):
 *
 *  1. verifies `status === "OPEN" && planHash === expectedPlanHash`,
 *  2. enforces dual-mode auth / RBAC and tenant isolation,
 *  3. signs the canonical approval payload with Ed25519 (`SIKTO_SIGNING_KEY`),
 *  4. stores the signed `approvalEvents` row,
 *  5. locks the change set as `COMMITTING` with an `executionRunId`,
 *  6. schedules `internal.commitDag.execute` and the 90s watchdog.
 *
 * Because Convex serializes mutations, a double-click on Merge cannot lock
 * the same change set twice: the second call observes `COMMITTING` and fails.
 */
export const approveAndLock = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    expectedPlanHash: v.string(),
    channel: v.optional(approvalChannelValidator),
    demoSessionId: v.optional(v.string()),
    /**
     * When true the caller drives execution itself: Hedra live mode calls
     * `hedra:executeApproved` with the visitor's key right after this lock.
     * Only the watchdog is scheduled, so the simulated executor cannot race
     * the live Hedra submit.
     */
    deferExecution: v.optional(v.boolean()),
  },
  handler: async (ctx, args) => {
    const changeSet = await ctx.db.get(args.changeSetId);
    if (!changeSet) {
      throw new Error(`Change set "${args.changeSetId}" was not found.`);
    }
    if (changeSet.status !== "OPEN") {
      throw new Error(
        `Change set is not OPEN (current: ${changeSet.status}); merge lock denied.`,
      );
    }
    if (changeSet.planHash !== args.expectedPlanHash) {
      throw new Error(
        "Plan hash mismatch: the change set changed since it was reviewed.",
      );
    }

    const actor = await resolveActorContext(ctx, {
      orgId: changeSet.orgId,
      demoSessionId: args.demoSessionId,
    });
    assertActorCanAccessChangeSet(actor, changeSet);

    const [steps, snapshots] = await Promise.all([
      ctx.db
        .query("changeSetSteps")
        .withIndex("by_changeSet_order", (q) =>
          q.eq("changeSetId", args.changeSetId),
        )
        .collect(),
      ctx.db
        .query("readSetSnapshots")
        .withIndex("by_changeSet", (q) =>
          q.eq("changeSetId", args.changeSetId),
        )
        .collect(),
    ]);
    if (steps.every((step) => step.omitted)) {
      throw new Error("Change set has no active steps to commit.");
    }
    // A Recovery PR must not resend a failed paid step before its first
    // attempt is settled. Settlement happens in `recovery:reconcileStep`.
    if (changeSet.kind === "RECOVERY") {
      const unsettledSteps = steps.filter(
        (step) =>
          !step.omitted && step.reconciliationStatus === "PENDING_RECONCILE",
      );
      if (unsettledSteps.length > 0) {
        throw new Error(
          `Recovery PR has unsettled step(s) still PENDING_RECONCILE: ${unsettledSteps
            .map((step) => step.stepKey)
            .join(", ")}. Settle the step first before approving.`,
        );
      }
    }

    // CAS pre-flight against the visitor's live production tab before locking.
    // Drift aborts to CONFLICT with no approval signature and no dispatch.
    const productionRecords = await ctx.db
      .query("sandboxProduction")
      .withIndex("by_session", (q) =>
        q.eq("demoSessionId", actor.demoSessionId ?? changeSet.sessionId),
      )
      .collect();
    const preflight = checkCasPreflight({
      snapshots,
      steps,
      productionRecords,
    });
    if (preflight.drifted) {
      await ctx.db.patch(changeSet._id, {
        status: "CONFLICT",
        conflictJson: preflight.conflictJson,
        executionRunId: undefined,
        executionError: undefined,
      });
      await recordAuditEvent(ctx, {
        orgId: changeSet.orgId,
        changeSetId: changeSet._id,
        eventType: "CONFLICT",
        payload: { conflictHash: computePayloadHash(preflight.conflictJson) },
      });
      return {
        changeSetId: changeSet._id,
        status: "CONFLICT" as const,
        conflictJson: preflight.conflictJson,
      };
    }

    // Recompute the canonical plan hash so a stale stored hash cannot lock.
    const plan = computeChangeSetPlan({
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      revision: changeSet.revision,
      targetEnvironment: changeSet.targetEnvironment,
      steps: toPlanStepRecords(steps),
      snapshots: toPreconditionRecords(snapshots),
    });
    if (plan.planHash !== args.expectedPlanHash) {
      throw new Error(
        "Recomputed plan hash does not match expectedPlanHash.",
      );
    }

    const signingKey = readSigningKey();
    const issuedAt = Date.now();
    const expiresAt = issuedAt + APPROVAL_TTL_MS;
    const jti = newJti(issuedAt);
    const payload: ApprovalPayload = {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      revision: changeSet.revision,
      planHash: changeSet.planHash,
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      decision: "APPROVE",
      issuedAt,
      expiresAt,
      jti,
    };
    const signature = signApprovalPayload(payload, signingKey);

    const approvalEventId = await ctx.db.insert("approvalEvents", {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      revision: changeSet.revision,
      planHash: changeSet.planHash,
      actorId: actor.actorId,
      actorRole: actor.actorRole,
      decision: "APPROVE",
      channel: args.channel ?? "web_ui",
      signature,
      jti,
      issuedAt,
      expiresAt,
      createdAt: issuedAt,
    });

    const executionRunId = `run_${changeSet._id}_${issuedAt}_${jti.slice(0, 8)}`;
    await ctx.db.patch(changeSet._id, {
      status: "COMMITTING",
      executionRunId,
      executionError: undefined,
      conflictJson: undefined,
    });
    await recordAuditEvent(ctx, {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      eventType: "APPROVED",
      payload: {
        approvalEventId,
        revision: changeSet.revision,
        planHash: changeSet.planHash,
        actorId: actor.actorId,
        actorRole: actor.actorRole,
        channel: args.channel ?? "web_ui",
        executionRunId,
      },
    });

    if (args.deferExecution !== true) {
      await ctx.scheduler.runAfter(0, executeRef, {
        changeSetId: changeSet._id,
        executionRunId,
      });
    }
    await ctx.scheduler.runAfter(STUCK_COMMIT_WATCHDOG_MS, reapStuckRef, {
      changeSetId: changeSet._id,
      executionRunId,
    });

    return {
      changeSetId: changeSet._id,
      status: "COMMITTING" as const,
      executionRunId,
      planHash: changeSet.planHash,
      approvalEventId,
      expiresAt,
    };
  },
});

/** Internal read model consumed by the commit-DAG Node action. */
export const getExecutionBundle = internalQuery({
  args: { changeSetId: v.id("changeSets") },
  handler: async (ctx, args) => {
    const changeSet = await ctx.db.get(args.changeSetId);
    if (!changeSet) return null;

    const [steps, snapshots, approvals, productionRecords] = await Promise.all([
      ctx.db
        .query("changeSetSteps")
        .withIndex("by_changeSet_order", (q) =>
          q.eq("changeSetId", args.changeSetId),
        )
        .collect(),
      ctx.db
        .query("readSetSnapshots")
        .withIndex("by_changeSet", (q) =>
          q.eq("changeSetId", args.changeSetId),
        )
        .collect(),
      ctx.db
        .query("approvalEvents")
        .withIndex("by_changeSet", (q) =>
          q.eq("changeSetId", args.changeSetId),
        )
        .collect(),
      ctx.db
        .query("sandboxProduction")
        .withIndex("by_session", (q) =>
          q.eq("demoSessionId", changeSet.sessionId),
        )
        .collect(),
    ]);
    const approval =
      approvals
        .filter((event) => event.decision === "APPROVE")
        .sort((a, b) => b.issuedAt - a.issuedAt)[0] ?? null;

    return { changeSet, steps, snapshots, approval, productionRecords };
  },
});

export const markStepDispatching = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
    stepKey: v.string(),
    hedraJobId: v.optional(v.string()),
    hedraJobStatus: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    await loadLockedChangeSet(ctx, args.changeSetId, args.executionRunId);
    const step = await loadStepByKey(ctx, args.changeSetId, args.stepKey);
    const patch: Partial<Doc<"changeSetSteps">> = {
      status: "DISPATCHING",
      dispatchedAt: step.dispatchedAt ?? Date.now(),
    };
    if (args.hedraJobId !== undefined) patch.hedraJobId = args.hedraJobId;
    if (args.hedraJobStatus !== undefined) {
      patch.hedraJobStatus = args.hedraJobStatus;
    }
    await ctx.db.patch(step._id, patch);
    return { ok: true as const };
  },
});

export const markStepSucceeded = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
    stepKey: v.string(),
    idempotencyKey: v.string(),
    productionResourceId: v.string(),
    productionOutputJson: v.string(),
    hedraJobId: v.optional(v.string()),
    hedraJobStatus: v.optional(v.string()),
    outputUrl: v.optional(v.string()),
    outputContentType: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadLockedChangeSet(
      ctx,
      args.changeSetId,
      args.executionRunId,
    );
    const step = await loadStepByKey(ctx, args.changeSetId, args.stepKey);
    const patch: Partial<Doc<"changeSetSteps">> = {
      status: "SUCCEEDED",
      idempotencyKey: args.idempotencyKey,
      productionResourceId: args.productionResourceId,
      productionOutputJson: args.productionOutputJson,
      errorSummary: undefined,
      sentryEventId: undefined,
      reconciliationStatus: undefined,
    };
    if (args.hedraJobId !== undefined) patch.hedraJobId = args.hedraJobId;
    if (args.hedraJobStatus !== undefined) {
      patch.hedraJobStatus = args.hedraJobStatus;
    }
    if (args.outputUrl !== undefined) patch.outputUrl = args.outputUrl;
    if (args.outputContentType !== undefined) {
      patch.outputContentType = args.outputContentType;
    }
    await ctx.db.patch(step._id, patch);
    await recordAuditEvent(ctx, {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      eventType: "STEP_SUCCEEDED",
      payload: {
        stepKey: step.stepKey,
        executionRunId: args.executionRunId,
        idempotencyKey: args.idempotencyKey,
        productionResourceId: args.productionResourceId,
        hedraJobId: args.hedraJobId ?? null,
      },
    });
    return { ok: true as const };
  },
});

export const markStepFailed = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
    stepKey: v.string(),
    errorSummary: v.string(),
    sentryEventId: v.optional(v.string()),
    hedraJobId: v.optional(v.string()),
    hedraJobStatus: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadLockedChangeSet(
      ctx,
      args.changeSetId,
      args.executionRunId,
    );
    const step = await loadStepByKey(ctx, args.changeSetId, args.stepKey);
    const patch: Partial<Doc<"changeSetSteps">> = {
      status: "FAILED",
      errorSummary: args.errorSummary,
      reconciliationStatus: "PENDING_RECONCILE",
    };
    if (args.sentryEventId !== undefined) {
      patch.sentryEventId = args.sentryEventId;
    }
    if (args.hedraJobId !== undefined) patch.hedraJobId = args.hedraJobId;
    if (args.hedraJobStatus !== undefined) {
      patch.hedraJobStatus = args.hedraJobStatus;
    }
    await ctx.db.patch(step._id, patch);
    // The error text may quote customer data, so only its hash is chained.
    await recordAuditEvent(ctx, {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      eventType: "STEP_FAILED",
      payload: {
        stepKey: step.stepKey,
        status: "FAILED",
        executionRunId: args.executionRunId,
        errorHash: computePayloadHash(args.errorSummary),
        sentryEventId: args.sentryEventId ?? null,
        hedraJobId: args.hedraJobId ?? null,
      },
    });
    return { ok: true as const };
  },
});

export const markStepSkipped = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
    stepKey: v.string(),
  },
  handler: async (ctx, args) => {
    await loadLockedChangeSet(ctx, args.changeSetId, args.executionRunId);
    const step = await loadStepByKey(ctx, args.changeSetId, args.stepKey);
    await ctx.db.patch(step._id, { status: "SKIPPED" });
    return { ok: true as const };
  },
});

export const markCommitMerged = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadLockedChangeSet(
      ctx,
      args.changeSetId,
      args.executionRunId,
    );
    await ctx.db.patch(args.changeSetId, {
      status: "MERGED",
      conflictJson: undefined,
      executionError: undefined,
    });
    await recordAuditEvent(ctx, {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      eventType: "MERGED",
      payload: {
        executionRunId: args.executionRunId,
        planHash: changeSet.planHash,
        revision: changeSet.revision,
      },
    });
    // A merged Recovery PR resolves the failed steps of its parent chain.
    await propagateRecoveryMerge(ctx, changeSet);
    return { ok: true as const };
  },
});

export const markCommitFailed = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
    executionError: v.string(),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadLockedChangeSet(
      ctx,
      args.changeSetId,
      args.executionRunId,
    );
    await ctx.db.patch(args.changeSetId, {
      status: "PARTIAL_FAILED",
      executionError: args.executionError,
    });
    await recordAuditEvent(ctx, {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      eventType: "COMMIT_FAILED",
      payload: {
        executionRunId: args.executionRunId,
        errorHash: computePayloadHash(args.executionError),
      },
    });
    return { ok: true as const };
  },
});

export const markCommitConflict = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
    conflictJson: v.string(),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadLockedChangeSet(
      ctx,
      args.changeSetId,
      args.executionRunId,
    );
    await ctx.db.patch(args.changeSetId, {
      status: "CONFLICT",
      conflictJson: args.conflictJson,
      executionRunId: undefined,
      executionError: undefined,
    });
    await recordAuditEvent(ctx, {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      eventType: "CONFLICT",
      payload: {
        executionRunId: args.executionRunId,
        conflictHash: computePayloadHash(args.conflictJson),
      },
    });
    return { ok: true as const };
  },
});

/** Release the lock back to OPEN when signature/plan verification fails. */
export const releaseCommitLock = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    await loadLockedChangeSet(ctx, args.changeSetId, args.executionRunId);
    await ctx.db.patch(args.changeSetId, {
      status: "OPEN",
      executionRunId: undefined,
      executionError: args.reason,
    });
    return { ok: true as const };
  },
});

/**
 * Watchdog transition: every step still `DISPATCHING` when the 90s watchdog
 * fires is marked `AMBIGUOUS` (never blindly retried) and the change set
 * becomes `PARTIAL_FAILED`.
 */
export const markStuckStepsAmbiguous = internalMutation({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
  },
  handler: async (ctx, args) => {
    const changeSet = await loadLockedChangeSet(
      ctx,
      args.changeSetId,
      args.executionRunId,
    );
    const steps = await ctx.db
      .query("changeSetSteps")
      .withIndex("by_changeSet_order", (q) =>
        q.eq("changeSetId", args.changeSetId),
      )
      .collect();
    const ambiguousStepKeys: string[] = [];
    const succeededStepKeys: string[] = [];
    for (const step of steps) {
      if (step.status === "DISPATCHING") {
        ambiguousStepKeys.push(step.stepKey);
        await ctx.db.patch(step._id, {
          status: "AMBIGUOUS",
          reconciliationStatus: "PENDING_RECONCILE",
        });
        await recordAuditEvent(ctx, {
          orgId: changeSet.orgId,
          changeSetId: changeSet._id,
          eventType: "STEP_FAILED",
          payload: {
            stepKey: step.stepKey,
            status: "AMBIGUOUS",
            executionRunId: args.executionRunId,
            reason: "WATCHDOG",
          },
        });
      } else if (step.status === "SUCCEEDED") {
        succeededStepKeys.push(step.stepKey);
      }
    }
    if (ambiguousStepKeys.length > 0) {
      await ctx.db.patch(args.changeSetId, {
        status: "PARTIAL_FAILED",
        executionRunId: undefined,
        executionError: `Watchdog: step(s) ${ambiguousStepKeys.join(", ")} stuck in DISPATCHING past ${STUCK_COMMIT_WATCHDOG_MS / 1000}s.`,
      });
    }
    return { ambiguousStepKeys, succeededStepKeys };
  },
});
