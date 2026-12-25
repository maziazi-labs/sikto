/**
 * Change-set logic shared by the Convex mutations and the public sandbox.
 *
 * The pure planning helpers are V8-isolate safe and delegated to
 * `@sikto/core` for the canonical RFC 8785 `planHash`, the Kahn DAG ordering
 * and the CAS watched field hash. The mutation cores below are reused by
 * `convex/changeSets.ts` and `convex/sandbox.ts` so the public sandbox seeds a
 * session through the exact same staging path as a live agent.
 */

import {
  assertCanOmit,
  computePlanHash,
  computeWatchedFieldHash,
  computeWatchedValues,
  orderCommitDag,
  type PlanHashStep,
  type ReversibilityTier,
} from "@sikto/core";

import type { Doc, Id } from "../_generated/dataModel";
import type { MutationCtx, QueryCtx } from "../_generated/server";
import { recordAuditEvent } from "./auditOps";
import {
  assertActorCanAccessChangeSet,
  assertExternalSaasAllowed,
  resolveActorContext,
  type ActorContext,
} from "./auth";

export interface PlanStepRecord {
  readonly stepKey: string;
  readonly connector: string;
  readonly manifestVersion: string;
  readonly action: string;
  readonly reversibilityTier: ReversibilityTier;
  readonly argsJson: string;
  readonly dependsOnStepKeys: readonly string[];
  readonly omitted: boolean;
}

export interface PreconditionSnapshotRecord {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly watchedFields: readonly string[];
  readonly watchedValuesJson: string;
  readonly fieldHash: string;
}

export interface ChangeSetPlanInput {
  readonly orgId: string;
  readonly changeSetId: string;
  readonly revision: number;
  readonly targetEnvironment: string;
  readonly steps: readonly PlanStepRecord[];
  readonly snapshots: readonly PreconditionSnapshotRecord[];
}

export interface ChangeSetPlanResult {
  readonly planHash: string;
  readonly highestTier: ReversibilityTier;
  readonly orderedStepKeys: readonly string[];
}

/** Parse and validate a stored `argsJson` string. */
export function parseJsonField(json: string, fieldName: string): unknown {
  try {
    return JSON.parse(json);
  } catch (error) {
    const detail = error instanceof Error ? error.message : String(error);
    throw new Error(`Invalid ${fieldName}: ${detail}`);
  }
}

/** Recompute the canonical `planHash` over the active steps and preconditions. */
export function computeChangeSetPlan(
  input: ChangeSetPlanInput,
): ChangeSetPlanResult {
  const dag = orderCommitDag(
    input.steps.map((step) => ({
      stepKey: step.stepKey,
      dependsOnStepKeys: step.dependsOnStepKeys,
      reversibilityTier: step.reversibilityTier,
      omitted: step.omitted,
    })),
  );

  const byStepKey = new Map(input.steps.map((step) => [step.stepKey, step]));
  const activeSteps: PlanHashStep[] = dag.order.map((stepKey) => {
    const step = byStepKey.get(stepKey);
    if (!step) {
      throw new Error(`Unknown step "${stepKey}" in ordered plan.`);
    }
    return {
      stepKey: step.stepKey,
      connector: step.connector,
      manifestVersion: step.manifestVersion,
      action: step.action,
      args: parseJsonField(step.argsJson, `argsJson of ${step.stepKey}`),
      dependsOnStepKeys: step.dependsOnStepKeys,
      reversibilityTier: step.reversibilityTier,
    };
  });

  const preconditions = [...input.snapshots]
    .sort((a, b) =>
      `${a.connector}\u0000${a.resourceType}\u0000${a.resourceId}`.localeCompare(
        `${b.connector}\u0000${b.resourceType}\u0000${b.resourceId}`,
      ),
    )
    .map((snapshot) => ({
      connector: snapshot.connector,
      resourceType: snapshot.resourceType,
      resourceId: snapshot.resourceId,
      watchedFields: [...snapshot.watchedFields].sort(),
      watchedValues: parseJsonField(
        snapshot.watchedValuesJson,
        `watchedValuesJson of ${snapshot.resourceType}/${snapshot.resourceId}`,
      ),
      fieldHash: snapshot.fieldHash,
    }));

  return {
    planHash: computePlanHash({
      orgId: input.orgId,
      changeSetId: input.changeSetId,
      revision: input.revision,
      targetEnvironment: input.targetEnvironment,
      steps: activeSteps,
      preconditions,
    }),
    highestTier: dag.highestTier,
    orderedStepKeys: dag.order,
  };
}

/** Compute the persisted CAS snapshot fields of a read-set capture. */
export function buildReadSnapshot(
  record: unknown,
  watchedFields: readonly string[],
): { watchedValuesJson: string; fieldHash: string } {
  const watchedValues = computeWatchedValues(record, watchedFields);
  return {
    watchedValuesJson: JSON.stringify(watchedValues ?? {}),
    fieldHash: computeWatchedFieldHash(record, watchedFields),
  };
}

/** Re-exported so mutations can enforce DAG integrity before omitting. */
export { assertCanOmit };

export function buildIdempotencyKey(
  changeSetId: string,
  stepKey: string,
  revision: number,
  attemptNonce: number,
): string {
  return `sikto_${changeSetId}_${stepKey}_v${revision}_a${attemptNonce}`;
}

export async function loadChangeSetOrThrow(
  ctx: QueryCtx | MutationCtx,
  changeSetId: Id<"changeSets">,
): Promise<Doc<"changeSets">> {
  const changeSet = await ctx.db.get(changeSetId);
  if (!changeSet) {
    throw new Error(`Change set "${changeSetId}" was not found.`);
  }
  return changeSet;
}

export async function authorizeChangeSet(
  ctx: QueryCtx | MutationCtx,
  changeSet: Doc<"changeSets">,
  demoSessionId: string | undefined,
): Promise<ActorContext> {
  const actor = await resolveActorContext(ctx, {
    orgId: changeSet.orgId,
    demoSessionId,
  });
  assertActorCanAccessChangeSet(actor, changeSet);
  return actor;
}

export async function loadSteps(
  ctx: QueryCtx | MutationCtx,
  changeSetId: Id<"changeSets">,
): Promise<Doc<"changeSetSteps">[]> {
  return await ctx.db
    .query("changeSetSteps")
    .withIndex("by_changeSet_order", (q) =>
      q.eq("changeSetId", changeSetId),
    )
    .collect();
}

export async function loadSnapshots(
  ctx: QueryCtx | MutationCtx,
  changeSetId: Id<"changeSets">,
): Promise<Doc<"readSetSnapshots">[]> {
  return await ctx.db
    .query("readSetSnapshots")
    .withIndex("by_changeSet", (q) => q.eq("changeSetId", changeSetId))
    .collect();
}

export function toPlanSteps(
  steps: readonly Doc<"changeSetSteps">[],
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

export function toPreconditions(
  snapshots: readonly Doc<"readSetSnapshots">[],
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

export function planFor(
  changeSet: Doc<"changeSets">,
  steps: readonly Doc<"changeSetSteps">[],
  snapshots: readonly Doc<"readSetSnapshots">[],
  revision: number,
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

export async function saveReadSnapshotCore(
  ctx: MutationCtx,
  args: SaveReadSnapshotInput,
): Promise<Id<"readSetSnapshots">> {
  const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
  await authorizeChangeSet(ctx, changeSet, args.demoSessionId);
  if (changeSet.status !== "DRAFTING") {
    throw new Error(
      `Read snapshots can only be recorded while DRAFTING (current: ${changeSet.status}).`,
    );
  }

  const { watchedValuesJson, fieldHash } = buildReadSnapshot(
    args.record,
    args.watchedFields,
  );
  const capturedAt = Date.now();

  const existing = (await loadSnapshots(ctx, args.changeSetId)).find(
    (snapshot) =>
      snapshot.connector === args.connector &&
      snapshot.resourceType === args.resourceType &&
      snapshot.resourceId === args.resourceId,
  );

  const snapshot = {
    changeSetId: args.changeSetId,
    connector: args.connector,
    resourceType: args.resourceType,
    resourceId: args.resourceId,
    watchedFields: [...args.watchedFields],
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
}

export interface SaveReadSnapshotInput {
  readonly changeSetId: Id<"changeSets">;
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly watchedFields: readonly string[];
  readonly record: unknown;
  readonly etagOrUpdatedAt?: string;
  readonly demoSessionId?: string;
}

export interface CreateDraftInput {
  readonly orgId: string;
  readonly targetEnvironment: Doc<"changeSets">["targetEnvironment"];
  readonly title: string;
  readonly agentId: string;
  readonly sessionId: string;
  readonly planHash: string;
  readonly highestTier: ReversibilityTier;
  readonly demoSessionId?: string;
}

export async function createDraftCore(
  ctx: MutationCtx,
  args: CreateDraftInput,
): Promise<Id<"changeSets">> {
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
}

export interface StageStepInput {
  readonly changeSetId: Id<"changeSets">;
  readonly stepKey: string;
  readonly connector: string;
  readonly manifestVersion: string;
  readonly action: string;
  readonly reversibilityTier: ReversibilityTier;
  readonly symbolicHandle: string;
  readonly argsJson: string;
  readonly beforeSnapshotJson?: string;
  readonly semanticDiffJson: string;
  readonly dependsOnStepKeys: readonly string[];
  readonly orderIndex?: number;
  readonly attemptNonce?: number;
  readonly demoSessionId?: string;
}

export async function stageStepCore(
  ctx: MutationCtx,
  args: StageStepInput,
): Promise<Id<"changeSetSteps">> {
  const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
  await authorizeChangeSet(ctx, changeSet, args.demoSessionId);
  if (changeSet.status !== "DRAFTING") {
    throw new Error(
      `Steps can only be staged while the change set is DRAFTING (current: ${changeSet.status}).`,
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
      `Step "${args.stepKey}" is already staged in this change set.`,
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
    dependsOnStepKeys: [...args.dependsOnStepKeys],
    omitted: false,
    idempotencyKey: buildIdempotencyKey(
      args.changeSetId,
      args.stepKey,
      changeSet.revision,
      attemptNonce,
    ),
    attemptNonce,
    status: "STAGED",
  });
}

export interface FinalizeDraftToOpenInput {
  readonly changeSetId: Id<"changeSets">;
  readonly demoSessionId?: string;
}

export async function finalizeDraftToOpenCore(
  ctx: MutationCtx,
  args: FinalizeDraftToOpenInput,
): Promise<{
  changeSetId: Id<"changeSets">;
  status: "OPEN";
  revision: number;
  planHash: string;
}> {
  const changeSet = await loadChangeSetOrThrow(ctx, args.changeSetId);
  await authorizeChangeSet(ctx, changeSet, args.demoSessionId);
  if (changeSet.status !== "DRAFTING") {
    throw new Error(
      `Only DRAFTING change sets can be finalized (current: ${changeSet.status}).`,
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
    status: "OPEN",
    revision: changeSet.revision,
    planHash: plan.planHash,
  };
}
