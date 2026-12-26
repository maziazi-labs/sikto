/**
 * Recovery PR, reconciliation, and Revert PR.
 *
 * - A failed or ambiguous commit produces a child `RECOVERY` change set that
 *   inherits the live bindings of the steps that already succeeded and carries
 *   only the unsent steps: the failed/ambiguous step plus any skipped dependent
 *   that was never dispatched (e.g. downstream Hedra generations). The outbox
 *   email is never copied, so the recovery path cannot double-send an email.
 * - `reconcileStep` lets an operator resolve an `AMBIGUOUS`/`FAILED` step.
 * - `synthesizeRevertPr` stages a `REVERT` change set that compensates the
 *   Tier 1 steps that already succeeded. It still needs a normal `planHash`
 *   approval before anything runs.
 */

import { v } from "convex/values";

import { internalMutation, mutation } from "./_generated/server";
import type { MutationCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { recordAuditEvent } from "./lib/auditOps";
import {
  assertActorCanAccessChangeSet,
  resolveActorContext,
} from "./lib/auth";
import {
  assertCanOmit,
  buildReadSnapshot,
  computeChangeSetPlan,
} from "./lib/changeSetOps";
import {
  buildIdempotencyKey,
  simulateStepDispatch,
  toPlanStepRecords,
  toPreconditionRecords,
} from "./lib/commitDagOps";
import { REVERT_STEP_PREFIX, planRevertSteps } from "./lib/revertOps";

export interface InheritedBindings {
  readonly handles: Record<string, string>;
  readonly stepIds: Record<string, string>;
}

export const RECONCILE_ACTIONS = [
  "RUN_RECONCILE_CHECK",
  "CONFIRM_ALREADY_APPLIED",
  "CONFIRM_NOT_APPLIED_RETRY",
  "SKIP_STEP",
] as const;

export type ReconcileAction = (typeof RECONCILE_ACTIONS)[number];

/** Child change sets that can still be edited or approved. */
const LIVE_CHILD_STATUSES: ReadonlySet<Doc<"changeSets">["status"]> = new Set([
  "DRAFTING",
  "OPEN",
  "CONFLICT",
  "APPROVED",
  "COMMITTING",
]);

const EDITABLE_CHILD_STATUSES: ReadonlySet<Doc<"changeSets">["status"]> =
  new Set(["DRAFTING", "OPEN", "CONFLICT"]);

async function loadSteps(
  ctx: Pick<MutationCtx, "db">,
  changeSetId: Id<"changeSets">,
): Promise<Doc<"changeSetSteps">[]> {
  return await ctx.db
    .query("changeSetSteps")
    .withIndex("by_changeSet_order", (q) => q.eq("changeSetId", changeSetId))
    .collect();
}

async function loadSnapshots(
  ctx: Pick<MutationCtx, "db">,
  changeSetId: Id<"changeSets">,
): Promise<Doc<"readSetSnapshots">[]> {
  return await ctx.db
    .query("readSetSnapshots")
    .withIndex("by_changeSet", (q) => q.eq("changeSetId", changeSetId))
    .collect();
}

async function loadChildren(
  ctx: Pick<MutationCtx, "db">,
  parentChangeSetId: Id<"changeSets">,
  kind: "RECOVERY" | "REVERT",
): Promise<Doc<"changeSets">[]> {
  const children = await ctx.db
    .query("changeSets")
    .withIndex("by_parent", (q) => q.eq("parentChangeSetId", parentChangeSetId))
    .collect();
  return children.filter((child) => child.kind === kind);
}

interface ChainRow {
  readonly changeSet: Doc<"changeSets">;
  readonly steps: Doc<"changeSetSteps">[];
  readonly step: Doc<"changeSetSteps">;
}

/**
 * Every change set of the recovery chain `start` belongs to: the original
 * change set plus all of its `RECOVERY` descendants, oldest generation first.
 * Step statuses are copied per generation, so anything that must hold for a
 * step "anywhere in the chain" has to look at all of these.
 */
async function loadRecoveryChain(
  ctx: Pick<MutationCtx, "db">,
  start: Doc<"changeSets">,
): Promise<Doc<"changeSets">[]> {
  let root = start;
  for (let hops = 0; hops < 16; hops += 1) {
    if (root.kind !== "RECOVERY" || !root.parentChangeSetId) break;
    const parent = await ctx.db.get(root.parentChangeSetId);
    if (!parent) break;
    root = parent;
  }
  const members: Doc<"changeSets">[] = [root];
  for (let index = 0; index < members.length && members.length < 64; index += 1) {
    const current = members[index];
    if (!current) continue;
    for (const child of await loadChildren(ctx, current._id, "RECOVERY")) {
      if (!members.some((member) => member._id === child._id)) {
        members.push(child);
      }
    }
  }
  return members;
}

/**
 * True when `stepKey` SUCCEEDED in any other generation of the chain of
 * `changeSet`, so re-enabling it here would run it a second time.
 */
export async function stepSucceededElsewhereInChain(
  ctx: Pick<MutationCtx, "db">,
  changeSet: Doc<"changeSets">,
  stepKey: string,
): Promise<boolean> {
  for (const member of await loadRecoveryChain(ctx, changeSet)) {
    if (member._id === changeSet._id) continue;
    const memberStep = (await loadSteps(ctx, member._id)).find(
      (candidate) => candidate.stepKey === stepKey,
    );
    if (memberStep?.status === "SUCCEEDED") return true;
  }
  return false;
}

/** Step keys already reverted by a non-rejected Revert PR in the chain. */
async function revertedStepKeysInChain(
  ctx: Pick<MutationCtx, "db">,
  chain: readonly Doc<"changeSets">[],
): Promise<Set<string>> {
  const reverted = new Set<string>();
  for (const member of chain) {
    for (const revert of await loadChildren(ctx, member._id, "REVERT")) {
      if (revert.status === "REJECTED") continue;
      for (const step of await loadSteps(ctx, revert._id)) {
        // An omitted step still counts while omit is reversible. Once the PR
        // has run (MERGED/PARTIAL_FAILED) it can no longer be edited, so an
        // omitted step never ran and is free for another Revert PR.
        const frozen =
          revert.status === "MERGED" || revert.status === "PARTIAL_FAILED";
        if (
          step.stepKey.startsWith(REVERT_STEP_PREFIX) &&
          !(step.omitted && frozen)
        ) {
          reverted.add(step.stepKey.slice(REVERT_STEP_PREFIX.length));
        }
      }
    }
  }
  return reverted;
}

/**
 * The live Recovery PR of `parentChangeSetId`, looking through failed
 * generations: when the first Recovery PR itself failed and spawned its own,
 * the deepest live descendant is the one that must carry any retry, so no
 * parallel branch can run the same step twice. `REJECTED` children never
 * count; a `MERGED` child is handled by `propagateRecoveryMerge`.
 */
async function findLiveRecovery(
  ctx: Pick<MutationCtx, "db">,
  parentChangeSetId: Id<"changeSets">,
  depth = 0,
): Promise<Doc<"changeSets"> | undefined> {
  if (depth > 16) return undefined;
  for (const child of await loadChildren(ctx, parentChangeSetId, "RECOVERY")) {
    if (LIVE_CHILD_STATUSES.has(child.status)) return child;
    if (child.status === "PARTIAL_FAILED") {
      const nested = await findLiveRecovery(ctx, child._id, depth + 1);
      if (nested) return nested;
    }
  }
  return undefined;
}

/**
 * When a Recovery PR merges, mark the steps it completed as `SUCCEEDED` on
 * its parent (and, for nested recoveries, on every ancestor), so a resolved
 * step can never be reconciled or spawned again.
 */
export async function propagateRecoveryMerge(
  ctx: MutationCtx,
  merged: Doc<"changeSets">,
): Promise<void> {
  let current = merged;
  for (let hops = 0; hops < 16; hops += 1) {
    if (current.kind !== "RECOVERY" || !current.parentChangeSetId) return;
    const parent = await ctx.db.get(current.parentChangeSetId);
    if (!parent) return;
    const [currentSteps, parentSteps] = await Promise.all([
      loadSteps(ctx, current._id),
      loadSteps(ctx, parent._id),
    ]);
    const synced: string[] = [];
    for (const done of currentSteps) {
      if (done.omitted || done.status !== "SUCCEEDED") continue;
      const target = parentSteps.find((step) => step.stepKey === done.stepKey);
      if (!target || (target.status !== "FAILED" && target.status !== "AMBIGUOUS")) {
        continue;
      }
      await ctx.db.patch(target._id, {
        status: "SUCCEEDED",
        productionResourceId: done.productionResourceId,
        productionOutputJson: done.productionOutputJson,
        errorSummary: undefined,
        reconciliationStatus: "RECOVERED_BY_RECOVERY_PR",
      });
      synced.push(done.stepKey);
    }
    if (synced.length === 0) return;
    await recordAuditEvent(ctx, {
      orgId: parent.orgId,
      changeSetId: parent._id,
      eventType: "RECONCILED",
      payload: {
        action: "RECOVERY_MERGED",
        recoveryChangeSetId: current._id,
        stepKeys: synced,
      },
    });
    current = parent;
  }
}

async function recomputeChildPlan(
  ctx: Pick<MutationCtx, "db">,
  child: Doc<"changeSets">,
  revision: number,
): Promise<{ planHash: string; highestTier: Doc<"changeSets">["highestTier"] }> {
  const [steps, snapshots] = await Promise.all([
    loadSteps(ctx, child._id),
    loadSnapshots(ctx, child._id),
  ]);
  const plan = computeChangeSetPlan({
    orgId: child.orgId,
    changeSetId: child._id,
    revision,
    targetEnvironment: child.targetEnvironment,
    steps: toPlanStepRecords(steps),
    snapshots: toPreconditionRecords(snapshots),
  });
  return { planHash: plan.planHash, highestTier: plan.highestTier };
}

export interface RecoverySpawnArgs {
  readonly parentChangeSetId: Id<"changeSets">;
  readonly failedStepKey?: string | undefined;
  readonly trigger?: "FAILURE" | "WATCHDOG" | "RECONCILE" | undefined;
}

export interface RecoverySpawnResult {
  readonly recoveryChangeSetId: Id<"changeSets"> | null;
  readonly created: boolean;
  readonly failedStepKey: string | null;
  readonly stepKeys: string[];
}

/**
 * Create (or find) the live Recovery PR of a failed parent.
 *
 * Idempotent: a parent has at most one live `RECOVERY` child, so a failure
 * followed by the watchdog cannot spawn two.
 */
export async function createRecoveryPr(
  ctx: MutationCtx,
  args: RecoverySpawnArgs,
): Promise<RecoverySpawnResult> {
  const parent = await ctx.db.get(args.parentChangeSetId);
  if (!parent) {
    throw new Error(
      `Parent change set "${args.parentChangeSetId}" was not found.`,
    );
  }

  const existing = await findLiveRecovery(ctx, parent._id);
  if (existing) {
    return {
      recoveryChangeSetId: existing._id,
      created: false,
      failedStepKey: args.failedStepKey ?? null,
      stepKeys: [],
    };
  }

  const [steps, snapshots] = await Promise.all([
    loadSteps(ctx, parent._id),
    loadSnapshots(ctx, parent._id),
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

  // A step that SUCCEEDED in any generation of the chain is done: never
  // carry it into a new Recovery PR.
  const resolvedElsewhere = new Set<string>();
  for (const member of await loadRecoveryChain(ctx, parent)) {
    if (member._id === parent._id) continue;
    for (const memberStep of await loadSteps(ctx, member._id)) {
      if (memberStep.status === "SUCCEEDED") resolvedElsewhere.add(memberStep.stepKey);
    }
  }
  // Failed/ambiguous steps are always recoverable. A SKIPPED dependent was
  // never dispatched either, so a recoverable step can include it (e.g. the
  // Hedra audio step after a failed video step). The email outbox stays
  // excluded so the recovery path can never double-send an email.
  const selected = steps.filter(
    (step) =>
      !step.omitted &&
      !resolvedElsewhere.has(step.stepKey) &&
      (step.status === "FAILED" ||
        step.status === "AMBIGUOUS" ||
        (step.status === "SKIPPED" &&
          step.dispatchedAt === undefined &&
          step.productionResourceId === undefined &&
          step.connector !== "email")),
  );
  if (selected.length === 0) {
    return {
      recoveryChangeSetId: null,
      created: false,
      failedStepKey: args.failedStepKey ?? null,
      stepKeys: [],
    };
  }

  const selectedKeys = new Set(selected.map((step) => step.stepKey));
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
    inheritedBindingsJson: JSON.stringify(inherited),
    createdAt: now,
  });

  for (let index = 0; index < selected.length; index += 1) {
    const step = selected[index];
    if (!step) continue;
    // An AMBIGUOUS step may already have reached the connector: retry it with
    // the original key so the connector can de-duplicate. A FAILED step gets
    // a fresh key from the new change set.
    const pinnedKey =
      step.status === "AMBIGUOUS"
        ? (step.pinnedIdempotencyKey ?? step.idempotencyKey)
        : undefined;
    await ctx.db.insert("changeSetSteps", {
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
      idempotencyKey:
        pinnedKey ??
        buildIdempotencyKey(
          recoveryChangeSetId,
          step.stepKey,
          1,
          step.attemptNonce,
        ),
      ...(pinnedKey !== undefined ? { pinnedIdempotencyKey: pinnedKey } : {}),
      attemptNonce: step.attemptNonce,
      status: "STAGED" as const,
      reconciliationStatus: "PENDING_RECONCILE",
      ...(step.beforeSnapshotJson !== undefined
        ? { beforeSnapshotJson: step.beforeSnapshotJson }
        : {}),
      // Link the Recovery PR to the Sentry event of the original failure.
      ...(step.sentryEventId !== undefined
        ? { sentryEventId: step.sentryEventId }
        : {}),
    });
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

  const recoveryChangeSet = await ctx.db.get(recoveryChangeSetId);
  if (!recoveryChangeSet) {
    throw new Error("Recovery change set vanished while staging.");
  }
  const plan = await recomputeChildPlan(ctx, recoveryChangeSet, 1);
  await ctx.db.patch(recoveryChangeSetId, plan);

  await recordAuditEvent(ctx, {
    orgId: parent.orgId,
    changeSetId: recoveryChangeSetId,
    eventType: "STAGED",
    payload: {
      kind: "RECOVERY",
      parentChangeSetId: parent._id,
      planHash: plan.planHash,
      stepKeys: selected.map((step) => step.stepKey),
    },
  });
  await recordAuditEvent(ctx, {
    orgId: parent.orgId,
    changeSetId: parent._id,
    eventType: "RECOVERY_SPAWNED",
    payload: {
      recoveryChangeSetId,
      failedStepKey,
      trigger: args.trigger ?? "FAILURE",
    },
  });

  return {
    recoveryChangeSetId,
    created: true,
    failedStepKey,
    stepKeys: selected.map((step) => step.stepKey),
  };
}

export const spawnRecoveryPr = internalMutation({
  args: {
    parentChangeSetId: v.id("changeSets"),
    failedStepKey: v.optional(v.string()),
    trigger: v.optional(
      v.union(v.literal("FAILURE"), v.literal("WATCHDOG")),
    ),
  },
  handler: async (ctx, args) => createRecoveryPr(ctx, args),
});

/**
 * Sandbox lookup of whether a step's effect already exists at the connector.
 *
 * Week 1 has no live connector read, so the answer is derived from what the
 * executor recorded: a recorded resource id means the connector accepted the
 * call, a `FAILED` step failed before dispatch completed, and an `AMBIGUOUS`
 * step with no recorded id cannot be decided.
 */
function lookupAppliedState(
  step: Doc<"changeSetSteps">,
): "APPLIED" | "NOT_APPLIED" | "INCONCLUSIVE" {
  if (step.productionResourceId !== undefined) return "APPLIED";
  if (step.status === "FAILED") return "NOT_APPLIED";
  return "INCONCLUSIVE";
}

/**
 * Remove an already-resolved step from a still-editable Recovery PR.
 *
 * Rejects the PR when nothing is left to run; otherwise bumps the revision and
 * recomputes `planHash`, exactly like `toggleOmitStep`.
 */
async function omitStepFromChild(
  ctx: MutationCtx,
  child: Doc<"changeSets">,
  childSteps: readonly Doc<"changeSetSteps">[],
  childStep: Doc<"changeSetSteps">,
  actorId: string,
): Promise<void> {
  const remaining = childSteps.filter(
    (step) => !step.omitted && step._id !== childStep._id,
  );
  await ctx.db.patch(childStep._id, { omitted: true });
  if (remaining.length === 0) {
    await ctx.db.patch(child._id, { status: "REJECTED" });
    await recordAuditEvent(ctx, {
      orgId: child.orgId,
      changeSetId: child._id,
      eventType: "EDITED",
      payload: {
        stepKey: childStep.stepKey,
        revision: child.revision,
        planHash: child.planHash,
        actorId,
        rejected: true,
      },
    });
    return;
  }

  const revision = child.revision + 1;
  const plan = await recomputeChildPlan(ctx, child, revision);
  for (const step of childSteps) {
    if (step.pinnedIdempotencyKey !== undefined) continue;
    await ctx.db.patch(step._id, {
      idempotencyKey: buildIdempotencyKey(
        child._id,
        step.stepKey,
        revision,
        step.attemptNonce,
      ),
    });
  }
  await ctx.db.patch(child._id, { revision, ...plan });
  await recordAuditEvent(ctx, {
    orgId: child.orgId,
    changeSetId: child._id,
    eventType: "EDITED",
    payload: {
      stepKey: childStep.stepKey,
      revision,
      planHash: plan.planHash,
      actorId,
      rejected: false,
    },
  });
}

/**
 * Operator resolution of an `AMBIGUOUS` or `FAILED` step of a parent change
 * set. The parent keeps its terminal status; the live Recovery PR is kept in
 * sync so nothing is dispatched twice.
 *
 *  - `RUN_RECONCILE_CHECK`: look up whether the effect already exists.
 *  - `CONFIRM_ALREADY_APPLIED`: mark the step `SUCCEEDED` (same idempotency
 *    key, so the resource id is the one the connector already returned) and
 *    drop it from the Recovery PR.
 *  - `CONFIRM_NOT_APPLIED_RETRY`: queue the step for retry in the Recovery PR.
 *    `attemptNonce` is bumped only for `FAILED` steps; an `AMBIGUOUS` step
 *    keeps its key so the connector can still de-duplicate the call.
 *  - `SKIP_STEP`: mark the step `SKIPPED` and drop it from the Recovery PR.
 */
export const reconcileStep = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    stepKey: v.string(),
    action: v.union(
      v.literal("RUN_RECONCILE_CHECK"),
      v.literal("CONFIRM_ALREADY_APPLIED"),
      v.literal("CONFIRM_NOT_APPLIED_RETRY"),
      v.literal("SKIP_STEP"),
    ),
    productionResourceId: v.optional(v.string()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await ctx.db.get(args.changeSetId);
    if (!changeSet) {
      throw new Error(`Change set "${args.changeSetId}" was not found.`);
    }
    const actor = await resolveActorContext(ctx, {
      orgId: changeSet.orgId,
      demoSessionId: args.demoSessionId,
    });
    assertActorCanAccessChangeSet(actor, changeSet);
    if (changeSet.status === "COMMITTING") {
      throw new Error("Change set is committing; wait for the lock to release.");
    }

    const chain = await loadRecoveryChain(ctx, changeSet);
    if (chain.some((member) => member.status === "COMMITTING")) {
      throw new Error(
        "A change set in this recovery chain is committing; wait for it to finish.",
      );
    }
    const rows: ChainRow[] = [];
    for (const member of chain) {
      const memberSteps = await loadSteps(ctx, member._id);
      const memberStep = memberSteps.find((c) => c.stepKey === args.stepKey);
      if (memberStep) rows.push({ changeSet: member, steps: memberSteps, step: memberStep });
    }
    const own = rows.find((row) => row.changeSet._id === changeSet._id);
    if (!own) {
      throw new Error(
        `Step "${args.stepKey}" was not found in change set "${changeSet._id}".`,
      );
    }
    const step = own.step;
    if (step.status !== "AMBIGUOUS" && step.status !== "FAILED") {
      throw new Error(
        `Step "${args.stepKey}" is ${step.status}; only AMBIGUOUS or FAILED steps can be reconciled.`,
      );
    }
    // A step resolved in any generation must never be run from another one.
    if (rows.some((row) => row.step.status === "SUCCEEDED")) {
      throw new Error(
        `Step "${args.stepKey}" already SUCCEEDED in its recovery chain; nothing is left to reconcile.`,
      );
    }
    const isTerminal = (row: ChainRow) =>
      row.step.status === "AMBIGUOUS" || row.step.status === "FAILED";
    // The newest generation that still holds the step unresolved: the attempt
    // that may have reached the connector last.
    const latest = [...rows].reverse().find(isTerminal) ?? own;

    const fromStatus = step.status;
    let recovery = await findLiveRecovery(ctx, chain[0]?._id ?? changeSet._id);

    let outcome: string = args.action;
    const touched: Array<Doc<"changeSets">> = [];

    if (args.action === "RUN_RECONCILE_CHECK") {
      const state = lookupAppliedState(step);
      outcome = `CHECKED_${state}`;
      await ctx.db.patch(step._id, { reconciliationStatus: outcome });
      const childSteps = recovery ? await loadSteps(ctx, recovery._id) : [];
      const childStep = childSteps.find((c) => c.stepKey === step.stepKey);
      if (childStep) {
        await ctx.db.patch(childStep._id, { reconciliationStatus: outcome });
      }
    } else if (
      args.action === "CONFIRM_ALREADY_APPLIED" ||
      args.action === "SKIP_STEP"
    ) {
      // Resolve the step across the WHOLE chain: terminal generations get the
      // result, and the live Recovery PR drops it, so no generation can run it.
      const pending = rows.filter(
        (row) =>
          !isTerminal(row) &&
          !row.step.omitted &&
          EDITABLE_CHILD_STATUSES.has(row.changeSet.status),
      );
      for (const row of pending) {
        assertCanOmit(
          row.steps.map((c) => ({
            stepKey: c.stepKey,
            dependsOnStepKeys: c.dependsOnStepKeys,
            omitted: c.omitted,
          })),
          step.stepKey,
        );
      }

      const attemptKey = latest.step.pinnedIdempotencyKey ?? latest.step.idempotencyKey;
      const productionResourceId =
        args.productionResourceId ??
        latest.step.productionResourceId ??
        simulateStepDispatch({
          stepKey: step.stepKey,
          connector: step.connector,
          action: step.action,
          symbolicHandle: step.symbolicHandle,
          idempotencyKey: attemptKey,
          resolvedArgs: undefined,
        }).productionResourceId;
      outcome =
        args.action === "CONFIRM_ALREADY_APPLIED"
          ? "CONFIRMED_APPLIED"
          : "SKIPPED_BY_OPERATOR";

      for (const row of rows.filter(isTerminal)) {
        await ctx.db.patch(
          row.step._id,
          args.action === "CONFIRM_ALREADY_APPLIED"
            ? {
                status: "SUCCEEDED",
                productionResourceId,
                productionOutputJson: JSON.stringify({
                  ok: true,
                  reconciled: true,
                  idempotencyKey: attemptKey,
                  productionResourceId,
                }),
                errorSummary: undefined,
                reconciliationStatus: outcome,
              }
            : { status: "SKIPPED", reconciliationStatus: outcome },
        );
        if (row.changeSet._id !== changeSet._id) touched.push(row.changeSet);
      }
      for (const row of pending) {
        await omitStepFromChild(ctx, row.changeSet, row.steps, row.step, actor.actorId);
      }
    } else {
      // CONFIRM_NOT_APPLIED_RETRY
      outcome = "RETRY_QUEUED";

      if (!recovery) {
        const spawned = await createRecoveryPr(ctx, {
          parentChangeSetId: latest.changeSet._id,
          failedStepKey: step.stepKey,
          trigger: "RECONCILE",
        });
        recovery = spawned.recoveryChangeSetId
          ? ((await ctx.db.get(spawned.recoveryChangeSetId)) ?? undefined)
          : undefined;
      }
      if (!recovery || !EDITABLE_CHILD_STATUSES.has(recovery.status)) {
        throw new Error(
          "No editable Recovery PR is available to carry the retry.",
        );
      }
      const childSteps = await loadSteps(ctx, recovery._id);
      const childStep = childSteps.find((c) => c.stepKey === step.stepKey);
      if (!childStep) {
        throw new Error(
          `Recovery PR "${recovery._id}" does not carry step "${step.stepKey}".`,
        );
      }

      // A double click must not burn another attemptNonce.
      if (childStep.reconciliationStatus === "CONFIRMED_NOT_APPLIED") {
        return {
          changeSetId: changeSet._id,
          stepKey: step.stepKey,
          action: args.action,
          outcome: "RETRY_ALREADY_QUEUED",
          recoveryChangeSetId: recovery._id,
        };
      }

      // The key and nonce follow the attempt this Recovery PR retries, i.e.
      // its direct parent's step, whichever ancestor the operator clicked.
      const basisRow =
        rows.find((row) => row.changeSet._id === recovery?.parentChangeSetId) ??
        latest;
      const basis = basisRow.step;
      if (basis.status === "AMBIGUOUS") {
        // Same attempt: keep the original key so the connector can
        // de-duplicate if the first call did land.
        const lineageKey = basis.pinnedIdempotencyKey ?? basis.idempotencyKey;
        await ctx.db.patch(basis._id, { reconciliationStatus: outcome });
        await ctx.db.patch(childStep._id, {
          idempotencyKey: lineageKey,
          pinnedIdempotencyKey: lineageKey,
          reconciliationStatus: "CONFIRMED_NOT_APPLIED",
        });
      } else if (basis.status === "FAILED") {
        const attemptNonce = basis.attemptNonce + 1;
        await ctx.db.patch(basis._id, {
          attemptNonce,
          idempotencyKey: buildIdempotencyKey(
            basisRow.changeSet._id,
            basis.stepKey,
            basisRow.changeSet.revision,
            attemptNonce,
          ),
          pinnedIdempotencyKey: undefined,
          reconciliationStatus: outcome,
        });
        await ctx.db.patch(childStep._id, {
          attemptNonce,
          idempotencyKey: buildIdempotencyKey(
            recovery._id,
            step.stepKey,
            recovery.revision,
            attemptNonce,
          ),
          pinnedIdempotencyKey: undefined,
          reconciliationStatus: "CONFIRMED_NOT_APPLIED",
        });
      } else {
        throw new Error(
          `Step "${step.stepKey}" is ${basis.status} in "${basisRow.changeSet._id}"; nothing to retry.`,
        );
      }
      if (basis._id !== step._id) {
        await ctx.db.patch(step._id, { reconciliationStatus: outcome });
      }
    }

    for (const other of touched) {
      await recordAuditEvent(ctx, {
        orgId: other.orgId,
        changeSetId: other._id,
        eventType: "RECONCILED",
        payload: {
          stepKey: step.stepKey,
          action: args.action,
          outcome,
          viaChangeSetId: changeSet._id,
          actorId: actor.actorId,
        },
      });
    }

    await recordAuditEvent(ctx, {
      orgId: changeSet.orgId,
      changeSetId: changeSet._id,
      eventType: "RECONCILED",
      payload: {
        stepKey: step.stepKey,
        action: args.action,
        outcome,
        fromStatus,
        actorId: actor.actorId,
      },
    });

    return {
      changeSetId: changeSet._id,
      stepKey: step.stepKey,
      action: args.action,
      outcome,
      recoveryChangeSetId: recovery?._id ?? null,
    };
  },
});

/**
 * Stage a 1-click Revert PR for a merged (or partially merged) change set.
 *
 * Idempotent: a parent has at most one live `REVERT` child. The PR is left
 * `OPEN`; it must still be approved against its own `planHash`.
 */
export const synthesizeRevertPr = mutation({
  args: {
    changeSetId: v.id("changeSets"),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const parent = await ctx.db.get(args.changeSetId);
    if (!parent) {
      throw new Error(`Change set "${args.changeSetId}" was not found.`);
    }
    const actor = await resolveActorContext(ctx, {
      orgId: parent.orgId,
      demoSessionId: args.demoSessionId,
    });
    assertActorCanAccessChangeSet(actor, parent);

    if (parent.kind === "REVERT") {
      throw new Error("A Revert PR cannot itself be reverted.");
    }
    if (parent.status !== "MERGED" && parent.status !== "PARTIAL_FAILED") {
      throw new Error(
        `Only MERGED or PARTIAL_FAILED change sets can be reverted (current: ${parent.status}).`,
      );
    }

    // Any non-rejected Revert PR counts: a MERGED one already undid the change
    // (a second would "revert" state that is no longer there), and a
    // PARTIAL_FAILED one must be resolved first.
    const existing = (await loadChildren(ctx, parent._id, "REVERT")).find(
      (child) => child.status !== "REJECTED",
    );
    if (existing) {
      return {
        revertChangeSetId: existing._id,
        planHash: existing.planHash,
        status: existing.status,
        created: false as const,
        stepKeys: [] as string[],
        skipped: [] as Array<{ stepKey: string; reason: string }>,
      };
    }

    const parentSteps = await loadSteps(ctx, parent._id);
    // A recovered step is SUCCEEDED in both the Recovery PR and its parent:
    // whichever Revert PR comes first owns it, the other leaves it alone.
    const chain = await loadRecoveryChain(ctx, parent);
    const plan = planRevertSteps(
      parentSteps,
      await revertedStepKeysInChain(ctx, chain),
    );
    if (plan.steps.length === 0) {
      throw new Error(
        plan.skipped.length > 0
          ? `Nothing can be reverted: ${plan.skipped
              .map((entry) => `${entry.stepKey} (${entry.reason})`)
              .join("; ")}`
          : "Nothing can be reverted: no Tier 1 step has succeeded.",
      );
    }

    const revertChangeSetId = await ctx.db.insert("changeSets", {
      orgId: parent.orgId,
      kind: "REVERT",
      targetEnvironment: parent.targetEnvironment,
      title: `Revert: ${parent.title}`,
      agentId: parent.agentId,
      sessionId: parent.sessionId,
      status: "OPEN",
      revision: 1,
      planHash: "",
      highestTier: "REVERSIBLE",
      parentChangeSetId: parent._id,
      createdAt: Date.now(),
    });

    for (let index = 0; index < plan.steps.length; index += 1) {
      const step = plan.steps[index];
      if (!step) continue;
      await ctx.db.insert("changeSetSteps", {
        changeSetId: revertChangeSetId,
        stepKey: step.stepKey,
        orderIndex: index,
        connector: step.connector,
        manifestVersion: step.manifestVersion,
        action: step.action,
        reversibilityTier: step.reversibilityTier,
        symbolicHandle: step.symbolicHandle,
        argsJson: step.argsJson,
        semanticDiffJson: step.semanticDiffJson,
        dependsOnStepKeys: [...step.dependsOnStepKeys],
        omitted: false,
        idempotencyKey: buildIdempotencyKey(
          revertChangeSetId,
          step.stepKey,
          1,
          1,
        ),
        attemptNonce: 1,
        status: "STAGED",
      });

      const precondition = step.precondition;
      if (precondition) {
        const snapshot = buildReadSnapshot(
          precondition.record,
          precondition.watchedFields,
        );
        await ctx.db.insert("readSetSnapshots", {
          changeSetId: revertChangeSetId,
          connector: precondition.connector,
          resourceType: precondition.resourceType,
          resourceId: precondition.resourceId,
          watchedFields: [...precondition.watchedFields],
          watchedValuesJson: snapshot.watchedValuesJson,
          fieldHash: snapshot.fieldHash,
          capturedAt: Date.now(),
        });
      }
    }

    const revertChangeSet = await ctx.db.get(revertChangeSetId);
    if (!revertChangeSet) {
      throw new Error("Revert change set vanished while staging.");
    }
    const computed = await recomputeChildPlan(ctx, revertChangeSet, 1);
    await ctx.db.patch(revertChangeSetId, computed);

    await recordAuditEvent(ctx, {
      orgId: parent.orgId,
      changeSetId: revertChangeSetId,
      eventType: "STAGED",
      payload: {
        kind: "REVERT",
        parentChangeSetId: parent._id,
        planHash: computed.planHash,
        stepKeys: plan.steps.map((step) => step.stepKey),
      },
    });
    await recordAuditEvent(ctx, {
      orgId: parent.orgId,
      changeSetId: parent._id,
      eventType: "REVERT_SYNTHESIZED",
      payload: {
        revertChangeSetId,
        actorId: actor.actorId,
        skipped: plan.skipped.map((entry) => entry.stepKey),
      },
    });

    return {
      revertChangeSetId,
      planHash: computed.planHash,
      status: "OPEN" as const,
      created: true as const,
      stepKeys: plan.steps.map((step) => step.stepKey),
      skipped: [...plan.skipped],
    };
  },
});
