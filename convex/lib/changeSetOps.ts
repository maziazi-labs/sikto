/**
 * Pure change-set plan logic shared by the Convex mutations.
 *
 * Everything here is V8-isolate safe and delegated to `@sikto/core` for the
 * canonical RFC 8785 `planHash`, the Kahn DAG ordering and the CAS watched
 * field hash.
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
