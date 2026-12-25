/**
 * Pure planning of a 1-click Revert PR.
 *
 * Only steps that already `SUCCEEDED` with a `REVERSIBLE` (Tier 1) action are
 * compensated, using the connector manifest's `inverseTemplate` and the
 * `beforeSnapshotJson` captured at staging time. Revert steps run in reverse
 * topological order of the original plan, and each carries a post-commit CAS
 * precondition on the state the original step produced, so a revert never
 * overwrites a change somebody else made after the merge.
 */

import {
  emailManifest,
  evaluateAction,
  githubManifest,
  linearManifest,
  readManifestField,
  resolveActionCapability,
  stripeManifest,
  type ConnectorManifest,
} from "@sikto/registry";
import type { ReversibilityTier } from "@sikto/core";

import { orderSteps, type PlanCapableStep } from "./commitDagOps";

const MANIFESTS: Readonly<Record<string, ConnectorManifest>> = {
  [stripeManifest.connector]: stripeManifest,
  [linearManifest.connector]: linearManifest,
  [githubManifest.connector]: githubManifest,
  [emailManifest.connector]: emailManifest,
};

export const REVERT_STEP_PREFIX = "revert_";

/** Last path segment of fields the SaaS updates on its own on every write. */
const SERVER_MANAGED_FIELD =
  /(^|\.)(updated_?at|modified_?at|last_?modified|etag)$/i;

export interface RevertSourceStep extends PlanCapableStep {
  readonly status: string;
  readonly beforeSnapshotJson?: string | undefined;
  readonly productionResourceId?: string | undefined;
  readonly productionOutputJson?: string | undefined;
}

export interface RevertPrecondition {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly watchedFields: readonly string[];
  /** Post-commit state of the resource the original step produced. */
  readonly record: Record<string, unknown>;
}

export interface RevertStepPlan {
  readonly stepKey: string;
  readonly revertsStepKey: string;
  readonly connector: string;
  readonly manifestVersion: string;
  readonly action: string;
  readonly argsJson: string;
  readonly reversibilityTier: ReversibilityTier;
  readonly dependsOnStepKeys: readonly string[];
  readonly semanticDiffJson: string;
  readonly symbolicHandle: string;
  readonly precondition: RevertPrecondition | undefined;
}

export interface RevertSkippedStep {
  readonly stepKey: string;
  readonly reason: string;
}

export interface RevertPlan {
  /** Revert steps in execution order (reverse topological). */
  readonly steps: readonly RevertStepPlan[];
  readonly skipped: readonly RevertSkippedStep[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parseRecord(json: string | undefined): Record<string, unknown> | undefined {
  if (json === undefined) return undefined;
  try {
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Arguments the executor actually sent (live ids substituted). */
function appliedArgs(step: RevertSourceStep): Record<string, unknown> {
  const output = parseRecord(step.productionOutputJson);
  if (output && isRecord(output.resolvedArgs)) return output.resolvedArgs;
  return parseRecord(step.argsJson) ?? {};
}

/** Transitive dependencies of every step key. */
function ancestorsByStep(
  steps: readonly PlanCapableStep[],
): Map<string, Set<string>> {
  const byKey = new Map(steps.map((step) => [step.stepKey, step]));
  const cache = new Map<string, Set<string>>();
  const visit = (stepKey: string): Set<string> => {
    const cached = cache.get(stepKey);
    if (cached) return cached;
    const result = new Set<string>();
    cache.set(stepKey, result);
    for (const dependency of byKey.get(stepKey)?.dependsOnStepKeys ?? []) {
      result.add(dependency);
      for (const inherited of visit(dependency)) result.add(inherited);
    }
    return result;
  };
  for (const step of steps) visit(step.stepKey);
  return cache;
}

/**
 * @param alreadyReverted step keys that another Revert PR of the same recovery
 *   chain already compensates; each step is reverted by exactly one PR.
 */
export function planRevertSteps(
  steps: readonly RevertSourceStep[],
  alreadyReverted: ReadonlySet<string> = new Set(),
): RevertPlan {
  const byKey = new Map(steps.map((step) => [step.stepKey, step]));
  const ancestors = ancestorsByStep(steps);
  const topological = orderSteps(steps).order;

  const skipped: RevertSkippedStep[] = [];
  const candidates: RevertSourceStep[] = [];
  for (const stepKey of [...topological].reverse()) {
    const step = byKey.get(stepKey);
    if (!step || step.status !== "SUCCEEDED") continue;
    if (alreadyReverted.has(stepKey)) {
      skipped.push({
        stepKey,
        reason: "Already reverted by another Revert PR in this recovery chain.",
      });
      continue;
    }
    if (step.reversibilityTier !== "REVERSIBLE") {
      skipped.push({
        stepKey,
        reason: `Tier ${step.reversibilityTier} actions cannot be reverted automatically.`,
      });
      continue;
    }
    candidates.push(step);
  }

  const planned: Array<
    Omit<RevertStepPlan, "dependsOnStepKeys"> & { readonly source: string }
  > = [];
  for (const step of candidates) {
    const manifest = MANIFESTS[step.connector];
    if (!manifest) {
      skipped.push({
        stepKey: step.stepKey,
        reason: `No connector manifest for "${step.connector}".`,
      });
      continue;
    }

    const before = parseRecord(step.beforeSnapshotJson);
    const isCreate = step.action.endsWith(".create");
    if (!before && !isCreate) {
      skipped.push({
        stepKey: step.stepKey,
        reason: "No before-snapshot was captured, so the prior state is unknown.",
      });
      continue;
    }

    const applied = appliedArgs(step);
    const evaluation = evaluateAction({
      manifest,
      action: step.action,
      before: before ?? {},
      args: applied,
      after: { ...(before ?? {}), ...applied },
      ...(step.productionResourceId !== undefined
        ? { createdId: step.productionResourceId }
        : {}),
    });
    if (!evaluation.inverse) {
      skipped.push({
        stepKey: step.stepKey,
        reason: `"${step.connector}.${step.action}" declares no inverse action.`,
      });
      continue;
    }

    const inverse = evaluation.inverse;
    const capability = resolveActionCapability(
      manifest,
      inverse.action,
      inverse.args,
    );

    // Post-commit CAS: only watch fields the original step actually produced.
    // Server-managed fields (`updatedAt`, etags) change because of the commit
    // itself, so the stale before-snapshot value would be a false conflict.
    const postCommit = { ...(before ?? {}), ...applied };
    const watchedFields = evaluation.spec.watchedCasFields.filter(
      (field) =>
        readManifestField(postCommit, field) !== undefined &&
        (!SERVER_MANAGED_FIELD.test(field) ||
          readManifestField(applied, field) !== undefined),
    );
    const resourceId = step.productionResourceId;

    planned.push({
      source: step.stepKey,
      stepKey: `${REVERT_STEP_PREFIX}${step.stepKey}`,
      revertsStepKey: step.stepKey,
      connector: step.connector,
      manifestVersion: manifest.version,
      action: inverse.action,
      argsJson: JSON.stringify(inverse.args),
      reversibilityTier: capability.reversibilityTier,
      semanticDiffJson: JSON.stringify({
        summary: `Revert ${step.stepKey}: ${step.connector}.${step.action} → ${inverse.action}`,
        revertsStepKey: step.stepKey,
      }),
      symbolicHandle: `staged://${step.connector}/revert/${step.stepKey}`,
      precondition:
        resourceId !== undefined && watchedFields.length > 0
          ? {
              connector: step.connector,
              resourceType: step.action.split(".")[0] ?? step.action,
              resourceId,
              watchedFields,
              record: postCommit,
            }
          : undefined,
    });
  }

  // `candidates` is already in reverse topological order. A revert must also
  // wait for the revert of every later step that (transitively) depended on
  // the step it compensates.
  const plannedSources = new Set(planned.map((entry) => entry.source));
  const result: RevertStepPlan[] = planned.map(({ source, ...entry }) => {
    const dependsOnStepKeys: string[] = [];
    for (const other of plannedSources) {
      if (other !== source && ancestors.get(other)?.has(source)) {
        dependsOnStepKeys.push(`${REVERT_STEP_PREFIX}${other}`);
      }
    }
    return { ...entry, dependsOnStepKeys };
  });

  return { steps: result, skipped };
}
