"use node";

/**
 * Node-side Commit DAG executor.
 *
 * Marked `"use node"` because the action verifies the Ed25519 approval and
 * (in the recovery slice) talks to `@sentry/node`. Every database write goes
 * through the internal V8 mutations of `convex/commitDagState.ts`, keeping
 * the atomic lock enforced while step transitions stream live to clients.
 */

import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";

import {
  approvalPublicKeyHex,
  verifyApprovalSignature,
  type DagOrder,
  type StepStatus,
} from "@sikto/core";

import { internalAction } from "./_generated/server";
import type { ActionCtx } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { computeChangeSetPlan } from "./lib/changeSetOps";
import { simulateHedraStepDispatch } from "./lib/hedraClient";
import { captureStepFailure } from "./lib/sentryCapture";
import {
  STUCK_COMMIT_WATCHDOG_MS,
  approvalPayloadFromRecord,
  buildIdempotencyKey,
  checkCasPreflight,
  orderSteps,
  readSigningKey,
  simulateStepDispatch,
  substituteStagedValues,
  toPlanStepRecords,
  toPreconditionRecords,
  type StepBinding,
} from "./lib/commitDagOps";

interface ExecutionBundle {
  changeSet: Doc<"changeSets">;
  steps: Doc<"changeSetSteps">[];
  snapshots: Doc<"readSetSnapshots">[];
  approval: Doc<"approvalEvents"> | null;
  productionRecords?: Doc<"sandboxProduction">[];
}

const getBundleRef = makeFunctionReference<
  "query",
  { changeSetId: Id<"changeSets"> },
  ExecutionBundle | null
>("commitDagState:getExecutionBundle");

const markDispatchingRef = makeFunctionReference<
  "mutation",
  { changeSetId: Id<"changeSets">; executionRunId: string; stepKey: string },
  { ok: true }
>("commitDagState:markStepDispatching");

const markSucceededRef = makeFunctionReference<
  "mutation",
  {
    changeSetId: Id<"changeSets">;
    executionRunId: string;
    stepKey: string;
    idempotencyKey: string;
    productionResourceId: string;
    productionOutputJson: string;
    hedraJobId?: string;
    hedraJobStatus?: string;
    outputUrl?: string;
    outputContentType?: string;
  },
  { ok: true }
>("commitDagState:markStepSucceeded");

const markFailedRef = makeFunctionReference<
  "mutation",
  {
    changeSetId: Id<"changeSets">;
    executionRunId: string;
    stepKey: string;
    errorSummary: string;
    sentryEventId?: string;
  },
  { ok: true }
>("commitDagState:markStepFailed");

const markSkippedRef = makeFunctionReference<
  "mutation",
  { changeSetId: Id<"changeSets">; executionRunId: string; stepKey: string },
  { ok: true }
>("commitDagState:markStepSkipped");

const markMergedRef = makeFunctionReference<
  "mutation",
  { changeSetId: Id<"changeSets">; executionRunId: string },
  { ok: true }
>("commitDagState:markCommitMerged");

const markFailedCommitRef = makeFunctionReference<
  "mutation",
  { changeSetId: Id<"changeSets">; executionRunId: string; executionError: string },
  { ok: true }
>("commitDagState:markCommitFailed");

const markConflictRef = makeFunctionReference<
  "mutation",
  { changeSetId: Id<"changeSets">; executionRunId: string; conflictJson: string },
  { ok: true }
>("commitDagState:markCommitConflict");

const releaseLockRef = makeFunctionReference<
  "mutation",
  { changeSetId: Id<"changeSets">; executionRunId: string; reason: string },
  { ok: true }
>("commitDagState:releaseCommitLock");

const markStuckRef = makeFunctionReference<
  "mutation",
  { changeSetId: Id<"changeSets">; executionRunId: string },
  { ambiguousStepKeys: string[]; succeededStepKeys: string[] }
>("commitDagState:markStuckStepsAmbiguous");

const spawnRecoveryRef = makeFunctionReference<
  "mutation",
  {
    parentChangeSetId: Id<"changeSets">;
    failedStepKey?: string;
    trigger?: "FAILURE" | "WATCHDOG";
  },
  { recoveryChangeSetId: Id<"changeSets"> | null }
>("recovery:spawnRecoveryPr");

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function releaseLock(
  ctx: ActionCtx,
  args: { changeSetId: Id<"changeSets">; executionRunId: string },
  reason: string,
): Promise<void> {
  await ctx.runMutation(releaseLockRef, {
    changeSetId: args.changeSetId,
    executionRunId: args.executionRunId,
    reason,
  });
}

/**
 * Execute an approved change set.
 *
 * 1. Re-verify the Ed25519 approval signature, its expiry, and that the
 *    recomputed canonical `planHash` equals the signed one.
 * 2. CAS pre-flight: re-check every read-set snapshot; drift aborts to
 *    `CONFLICT` with 3-way conflict data before any mutation.
 * 3. Execute the active steps in Kahn DAG order, substituting `staged://`
 *    handles and `{{stepKey.id}}` tokens with live production ids.
 */
export const execute = internalAction({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
  },
  handler: async (ctx, args) => {
    const bundle = await ctx.runQuery(getBundleRef, {
      changeSetId: args.changeSetId,
    });
    if (!bundle) {
      return { status: "missing" as const };
    }
    const { changeSet, steps, snapshots, approval } = bundle;
    if (
      changeSet.status !== "COMMITTING" ||
      changeSet.executionRunId !== args.executionRunId
    ) {
      return { status: "stale-run" as const };
    }

    const now = Date.now();
    let signingKey: string;
    try {
      signingKey = readSigningKey();
    } catch (error) {
      await releaseLock(ctx, args, errorMessage(error));
      return { status: "aborted" as const };
    }

    if (!approval || approval.decision !== "APPROVE") {
      await releaseLock(ctx, args, "No APPROVE approval event was found.");
      return { status: "aborted" as const };
    }
    const payload = approvalPayloadFromRecord({
      ...approval,
      changeSetId: approval.changeSetId,
    });
    const payloadMatches =
      payload.orgId === changeSet.orgId &&
      payload.changeSetId === changeSet._id &&
      payload.revision === changeSet.revision &&
      payload.planHash === changeSet.planHash;
    const signatureValid =
      payloadMatches &&
      verifyApprovalSignature(
        payload,
        approval.signature,
        approvalPublicKeyHex(signingKey),
        { now },
      );
    if (!signatureValid) {
      await releaseLock(
        ctx,
        args,
        "Approval signature verification failed or the approval expired.",
      );
      return { status: "aborted" as const };
    }

    let recomputedPlanHash: string;
    try {
      recomputedPlanHash = computeChangeSetPlan({
        orgId: changeSet.orgId,
        changeSetId: changeSet._id,
        revision: changeSet.revision,
        targetEnvironment: changeSet.targetEnvironment,
        steps: toPlanStepRecords(steps),
        snapshots: toPreconditionRecords(snapshots),
      }).planHash;
    } catch (error) {
      await releaseLock(ctx, args, errorMessage(error));
      return { status: "aborted" as const };
    }
    if (recomputedPlanHash !== changeSet.planHash) {
      await releaseLock(
        ctx,
        args,
        "Recomputed plan hash does not match the approved planHash.",
      );
      return { status: "aborted" as const };
    }

    // CAS pre-flight re-check before any connector mutation.
    const preflight = checkCasPreflight({
      snapshots,
      steps,
      simulatedDrift: changeSet.simulatedDrift === true,
      productionRecords: bundle.productionRecords,
    });
    if (preflight.drifted) {
      await ctx.runMutation(markConflictRef, {
        changeSetId: args.changeSetId,
        executionRunId: args.executionRunId,
        conflictJson: preflight.conflictJson,
      });
      return { status: "CONFLICT" as const };
    }

    let order: DagOrder;
    try {
      order = orderSteps(steps);
    } catch (error) {
      await releaseLock(ctx, args, errorMessage(error));
      return { status: "aborted" as const };
    }

    const stepByKey = new Map(steps.map((step) => [step.stepKey, step]));
    const statusByKey = new Map<string, StepStatus>();
    const binding: { handles: Record<string, string>; stepIds: Record<string, string> } =
      { handles: {}, stepIds: {} };
    if (changeSet.inheritedBindingsJson) {
      try {
        const inherited = JSON.parse(changeSet.inheritedBindingsJson) as {
          handles?: Record<string, string>;
          stepIds?: Record<string, string>;
        };
        Object.assign(binding.handles, inherited.handles ?? {});
        Object.assign(binding.stepIds, inherited.stepIds ?? {});
      } catch {
        // Malformed inherited bindings are ignored: the executor then fails
        // closed on unresolved staged handles instead of substituting them.
      }
    }
    let failed = false;
    let failureMessage = "";
    let firstFailedStepKey: string | undefined;

    for (const stepKey of order.order) {
      const step = stepByKey.get(stepKey);
      if (!step) continue;

      // Idempotent resume: a scheduled-action retry must not re-dispatch a
      // step that already succeeded, and a FAILED/AMBIGUOUS step is never
      // retried blindly (only `reconcileStep` may requeue it).
      if (step.status === "SUCCEEDED") {
        if (step.productionResourceId) {
          binding.stepIds[step.stepKey] = step.productionResourceId;
          if (step.symbolicHandle) {
            binding.handles[step.symbolicHandle] = step.productionResourceId;
          }
        }
        statusByKey.set(step.stepKey, "SUCCEEDED");
        continue;
      }
      if (step.status === "FAILED" || step.status === "AMBIGUOUS") {
        failed = true;
        firstFailedStepKey ??= step.stepKey;
        failureMessage =
          step.errorSummary ?? `Step ${step.stepKey} is ${step.status}.`;
        statusByKey.set(step.stepKey, step.status);
        continue;
      }
      if (step.status === "SKIPPED") {
        statusByKey.set(step.stepKey, "SKIPPED");
        continue;
      }

      if (failed) {
        await ctx.runMutation(markSkippedRef, {
          changeSetId: args.changeSetId,
          executionRunId: args.executionRunId,
          stepKey: step.stepKey,
        });
        statusByKey.set(step.stepKey, "SKIPPED");
        continue;
      }

      const dependenciesSucceeded = step.dependsOnStepKeys.every(
        (dependency) => statusByKey.get(dependency) === "SUCCEEDED",
      );
      if (!dependenciesSucceeded) {
        await ctx.runMutation(markSkippedRef, {
          changeSetId: args.changeSetId,
          executionRunId: args.executionRunId,
          stepKey: step.stepKey,
        });
        statusByKey.set(step.stepKey, "SKIPPED");
        continue;
      }

      await ctx.runMutation(markDispatchingRef, {
        changeSetId: args.changeSetId,
        executionRunId: args.executionRunId,
        stepKey: step.stepKey,
      });

      try {
        const parsedArgs: unknown = JSON.parse(step.argsJson);
        const activeBinding: StepBinding = binding;
        const resolvedArgs = substituteStagedValues(parsedArgs, activeBinding);
        if (changeSet.simulatedFailureStepKey === step.stepKey) {
          throw new Error(
            `Simulated failure at ${step.stepKey} (${step.connector}.${step.action})`,
          );
        }
        const idempotencyKey =
          step.pinnedIdempotencyKey ??
          buildIdempotencyKey(
            changeSet._id,
            step.stepKey,
            changeSet.revision,
            step.attemptNonce,
          );
        const outcome = simulateStepDispatch({
          stepKey: step.stepKey,
          connector: step.connector,
          action: step.action,
          symbolicHandle: step.symbolicHandle,
          idempotencyKey,
          resolvedArgs,
        });
        binding.stepIds[step.stepKey] = outcome.productionResourceId;
        if (step.symbolicHandle) {
          binding.handles[step.symbolicHandle] = outcome.productionResourceId;
        }
        if (step.connector === "hedra") {
          const simulated = simulateHedraStepDispatch({
            stepKey: step.stepKey,
            action: step.action,
            idempotencyKey,
            resolvedArgs,
            productionResourceId: outcome.productionResourceId,
          });
          await ctx.runMutation(markSucceededRef, {
            changeSetId: args.changeSetId,
            executionRunId: args.executionRunId,
            stepKey: step.stepKey,
            idempotencyKey,
            productionResourceId: outcome.productionResourceId,
            productionOutputJson: simulated.productionOutputJson,
            hedraJobId: simulated.hedraJobId,
            hedraJobStatus: simulated.hedraJobStatus,
            outputUrl: simulated.outputUrl,
            outputContentType: simulated.outputContentType,
          });
        } else {
          await ctx.runMutation(markSucceededRef, {
            changeSetId: args.changeSetId,
            executionRunId: args.executionRunId,
            stepKey: step.stepKey,
            idempotencyKey,
            productionResourceId: outcome.productionResourceId,
            productionOutputJson: outcome.productionOutputJson,
          });
        }
        statusByKey.set(step.stepKey, "SUCCEEDED");
      } catch (error) {
        failed = true;
        firstFailedStepKey ??= step.stepKey;
        failureMessage = errorMessage(error);
        // Capture first so the event id lands on the same FAILED transition.
        const capture = await captureStepFailure(error, {
          orgId: changeSet.orgId,
          changeSetId: changeSet._id,
          executionRunId: args.executionRunId,
          stepKey: step.stepKey,
          connector: step.connector,
          action: step.action,
          attemptNonce: step.attemptNonce,
        });
        await ctx.runMutation(markFailedRef, {
          changeSetId: args.changeSetId,
          executionRunId: args.executionRunId,
          stepKey: step.stepKey,
          errorSummary: failureMessage,
          ...(capture.eventId !== undefined
            ? { sentryEventId: capture.eventId }
            : {}),
        });
        statusByKey.set(step.stepKey, "FAILED");
      }
    }

    if (failed) {
      await ctx.runMutation(markFailedCommitRef, {
        changeSetId: args.changeSetId,
        executionRunId: args.executionRunId,
        executionError: failureMessage,
      });
      // Dependents of the failed step were SKIPPED above; recovery carries the
      // failed step plus unsent non-email dependents, while the outbox email
      // is never copied, so it can never fire twice.
      const recovery = await ctx.runMutation(spawnRecoveryRef, {
        parentChangeSetId: args.changeSetId,
        ...(firstFailedStepKey !== undefined
          ? { failedStepKey: firstFailedStepKey }
          : {}),
        trigger: "FAILURE",
      });
      return {
        status: "PARTIAL_FAILED" as const,
        recoveryChangeSetId: recovery.recoveryChangeSetId,
      };
    }

    await ctx.runMutation(markMergedRef, {
      changeSetId: args.changeSetId,
      executionRunId: args.executionRunId,
    });
    return { status: "MERGED" as const };
  },
});

/**
 * 90s watchdog scheduled by `approveAndLock`.
 *
 * Steps still in `DISPATCHING` become `AMBIGUOUS` (same `attemptNonce`, no
 * blind retry) and a Recovery PR is spawned automatically.
 */
export const reapStuckCommit = internalAction({
  args: {
    changeSetId: v.id("changeSets"),
    executionRunId: v.string(),
  },
  handler: async (ctx, args) => {
    const bundle = await ctx.runQuery(getBundleRef, {
      changeSetId: args.changeSetId,
    });
    if (!bundle) {
      return { status: "missing" as const };
    }
    if (
      bundle.changeSet.status !== "COMMITTING" ||
      bundle.changeSet.executionRunId !== args.executionRunId
    ) {
      return { status: "stale-run" as const };
    }
    const stuck = bundle.steps.filter(
      (step) => step.status === "DISPATCHING",
    );
    if (stuck.length === 0) {
      return { status: "no-stuck-steps" as const };
    }

    const result = await ctx.runMutation(markStuckRef, {
      changeSetId: args.changeSetId,
      executionRunId: args.executionRunId,
    });
    if (result.ambiguousStepKeys.length === 0) {
      return { status: "no-stuck-steps" as const };
    }

    const recovery = await ctx.runMutation(spawnRecoveryRef, {
      parentChangeSetId: args.changeSetId,
      failedStepKey: result.ambiguousStepKeys[0],
      trigger: "WATCHDOG",
    });
    return {
      status: "reaped" as const,
      waitedMs: STUCK_COMMIT_WATCHDOG_MS,
      ambiguousStepKeys: result.ambiguousStepKeys,
      recoveryChangeSetId: recovery.recoveryChangeSetId,
    };
  },
});
