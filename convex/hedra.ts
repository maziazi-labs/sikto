"use node";

/**
 * Hedra v3 API actions (`hedra:estimate`, `hedra:submitJob`, `hedra:getJob`)
 * and `hedra:executeApproved`, which runs a locked change set's Hedra steps
 * with the visitor's own API key.
 *
 * The visitor brings their own Hedra key: `apiKey` is an action argument only.
 * It is never written to a table, never passed to `ctx.scheduler`, never
 * logged, and never sent to Sentry. Every action delegates to the pure client
 * in `convex/lib/hedraClient.ts` and returns a typed result instead of
 * throwing on upstream errors.
 *
 * `executeApproved` polls each submitted job inside the action until it is
 * terminal. That keeps the key inside this one action invocation and lets the
 * DAG executor enforce dependency order and record the final output URL
 * atomically; the UI observes completion reactively through `changeSets:getBundle`
 * (no client-side polling mutation that would need the key again).
 */

import { makeFunctionReference } from "convex/server";
import { v } from "convex/values";
import type { StepStatus } from "@sikto/core";
import {
  HEDRA_DEFAULT_MODELS,
  validateHedraToolArguments,
} from "@sikto/registry";

import { action } from "./_generated/server";
import type { Doc, Id } from "./_generated/dataModel";
import { computeChangeSetPlan } from "./lib/changeSetOps";
import {
  buildIdempotencyKey,
  orderSteps,
  simulateStepDispatch,
  substituteStagedValues,
  toPlanStepRecords,
  toPreconditionRecords,
  type StepBinding,
} from "./lib/commitDagOps";
import {
  createHedraClient,
  hedraContentTypeForAction,
  hedraMediaKindForAction,
  type HedraClient,
  type HedraClientError,
  type HedraJobResult,
} from "./lib/hedraClient";
import { captureStepFailure } from "./lib/sentryCapture";

export const estimate = action({
  args: {
    apiKey: v.string(),
    model: v.string(),
    input: v.optional(v.any()),
  },
  handler: async (_ctx, args) => {
    const client = createHedraClient({ apiKey: args.apiKey });
    return await client.estimate(args.model, args.input);
  },
});

export const submitJob = action({
  args: {
    apiKey: v.string(),
    model: v.string(),
    input: v.any(),
    idempotencyKey: v.optional(v.string()),
  },
  handler: async (_ctx, args) => {
    const client = createHedraClient({ apiKey: args.apiKey });
    return await client.submitJob(
      args.model,
      args.input,
      args.idempotencyKey,
    );
  },
});

export const getJob = action({
  args: {
    apiKey: v.string(),
    jobId: v.string(),
  },
  handler: async (_ctx, args) => {
    const client = createHedraClient({ apiKey: args.apiKey });
    return await client.getJob(args.jobId);
  },
});

interface HedraExecutionBundle {
  changeSet: Doc<"changeSets">;
  steps: Doc<"changeSetSteps">[];
  snapshots: Doc<"readSetSnapshots">[];
  approval: Doc<"approvalEvents"> | null;
  productionRecords?: Doc<"sandboxProduction">[];
}

const getBundleRef = makeFunctionReference<
  "query",
  { changeSetId: Id<"changeSets"> },
  HedraExecutionBundle | null
>("commitDagState:getExecutionBundle");

const markDispatchingRef = makeFunctionReference<
  "mutation",
  {
    changeSetId: Id<"changeSets">;
    executionRunId: string;
    stepKey: string;
    hedraJobId?: string;
    hedraJobStatus?: string;
  },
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
    hedraJobId?: string;
    hedraJobStatus?: string;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseObject(json: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

/** Remove the visitor's key and its id/secret segments from any error text. */
export function redactHedraKey(text: string, apiKey: string): string {
  let output = text;
  const key = apiKey.trim();
  if (key.length === 0) return output;
  output = output.split(key).join("[redacted]");
  const segments = key
    .split(":")
    .map((segment) => segment.trim())
    .filter((segment) => segment.length >= 3)
    .sort((a, b) => b.length - a.length);
  for (const segment of segments) {
    output = output.split(segment).join("[redacted]");
  }
  return output;
}

function defaultModelForAction(action: string): string | undefined {
  const media = hedraMediaKindForAction(action);
  return media ? HEDRA_DEFAULT_MODELS[media] : undefined;
}

function buildSubmitInput(
  rawArgs: Record<string, unknown>,
): Record<string, unknown> {
  if (isRecord(rawArgs.input)) return rawArgs.input;
  const { model: _model, input: _input, ...rest } = rawArgs;
  return rest;
}

function readPositiveIntEnv(name: string, fallback: number): number {
  const raw = process.env[name];
  if (!raw) return fallback;
  const parsed = Number(raw);
  return Number.isFinite(parsed) && parsed > 0 ? Math.floor(parsed) : fallback;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

type HedraPollResult =
  | { kind: "completed"; job: HedraJobResult }
  | { kind: "failed"; job: HedraJobResult; message: string }
  | { kind: "error"; error: HedraClientError }
  | { kind: "timeout"; status: string; waitedMs: number };

async function pollHedraJob(
  client: HedraClient,
  jobId: string,
): Promise<HedraPollResult> {
  const pollIntervalMs = readPositiveIntEnv("HEDRA_POLL_INTERVAL_MS", 1_000);
  const timeoutMs = readPositiveIntEnv("HEDRA_JOB_TIMEOUT_MS", 120_000);
  const startedAt = Date.now();
  let lastStatus = "IN_QUEUE";
  for (;;) {
    const result = await client.getJob(jobId);
    if (!result.ok) {
      return { kind: "error", error: result };
    }
    lastStatus = result.data.status;
    if (lastStatus === "COMPLETED") {
      return { kind: "completed", job: result.data };
    }
    if (lastStatus === "FAILED") {
      const upstream = result.data.error;
      const message =
        upstream?.message ?? `Hedra job ${jobId} ended with status FAILED.`;
      return { kind: "failed", job: result.data, message };
    }
    if (Date.now() - startedAt >= timeoutMs) {
      return { kind: "timeout", status: lastStatus, waitedMs: Date.now() - startedAt };
    }
    await sleep(pollIntervalMs);
  }
}

function firstOutput(job: HedraJobResult) {
  return (job.outputs ?? []).find(
    (output) => typeof output.url === "string" && output.url.length > 0,
  );
}

/**
 * Execute the Hedra steps of an approved change set with the visitor's key.
 *
 * 1. Re-checks the commit lock (`COMMITTING` + `executionRunId`) and that the
 *    recomputed canonical `planHash` matches the approved one. A mismatch is
 *    rejected before any Hedra submit.
 * 2. Walks the DAG in topological order, submitting each ready Hedra step with
 *    its canonical idempotency key and polling until the job is terminal.
 * 3. Records job ids, status, and output URLs through internal mutations of
 *    `commitDagState.ts`.
 * 4. On `insufficient_balance`, `invalid_key`, or a failed job: marks the step
 *    FAILED, skips its dependents, captures the failure in Sentry (without the
 *    key), and spawns a Recovery PR carrying the unsent steps.
 *
 * Callers in live mode should pass `deferExecution: true` to
 * `commitDagState:approveAndLock` so the simulated executor does not race this
 * action.
 */
export const executeApproved = action({
  args: {
    changeSetId: v.id("changeSets"),
    planHash: v.string(),
    apiKey: v.string(),
  },
  handler: async (ctx, args) => {
    const bundle = await ctx.runQuery(getBundleRef, {
      changeSetId: args.changeSetId,
    });
    if (!bundle) {
      throw new Error(`Change set "${args.changeSetId}" was not found.`);
    }
    const { changeSet, steps, snapshots } = bundle;
    const executionRunId = changeSet.executionRunId;
    if (changeSet.status !== "COMMITTING" || !executionRunId) {
      throw new Error(
        `Change set "${args.changeSetId}" is not locked for commit (current: ${changeSet.status}).`,
      );
    }
    if (changeSet.planHash !== args.planHash) {
      throw new Error(
        "Plan hash mismatch: the change set changed since it was approved.",
      );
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
      throw new Error(
        `Could not recompute the approved plan hash: ${errorMessage(error)}`,
      );
    }
    if (recomputedPlanHash !== args.planHash) {
      throw new Error(
        "Plan hash mismatch: the change set changed since it was approved.",
      );
    }

    const hedraSteps = steps.filter(
      (step) => !step.omitted && step.connector === "hedra",
    );
    if (hedraSteps.length === 0) {
      return {
        ok: true as const,
        status: "NO_HEDRA_STEPS" as const,
        changeSetId: changeSet._id,
      };
    }

    const order = orderSteps(steps);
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
        // Malformed inherited bindings are ignored: unresolved handles stay
        // unresolved instead of being substituted with a stale id.
      }
    }
    const client = createHedraClient({ apiKey: args.apiKey });
    const submittedStepKeys: string[] = [];
    const stepResults: Array<{
      stepKey: string;
      status: string;
      jobId?: string;
      outputUrl?: string;
    }> = [];
    let failed = false;
    let firstFailedStepKey: string | undefined;
    let failureMessage = "";

    const recordFailure = async (
      step: Doc<"changeSetSteps">,
      message: string,
      jobId?: string,
      jobStatus?: string,
    ): Promise<void> => {
      const safeMessage = redactHedraKey(message, args.apiKey);
      const capture = await captureStepFailure(new Error(safeMessage), {
        orgId: changeSet.orgId,
        changeSetId: changeSet._id,
        executionRunId,
        stepKey: step.stepKey,
        connector: step.connector,
        action: step.action,
        attemptNonce: step.attemptNonce,
      });
      await ctx.runMutation(markFailedRef, {
        changeSetId: args.changeSetId,
        executionRunId,
        stepKey: step.stepKey,
        errorSummary: safeMessage,
        ...(capture.eventId !== undefined
          ? { sentryEventId: capture.eventId }
          : {}),
        ...(jobId !== undefined ? { hedraJobId: jobId } : {}),
        ...(jobStatus !== undefined ? { hedraJobStatus: jobStatus } : {}),
      });
      failed = true;
      firstFailedStepKey ??= step.stepKey;
      if (!failureMessage) failureMessage = safeMessage;
      statusByKey.set(step.stepKey, "FAILED");
      stepResults.push({
        stepKey: step.stepKey,
        status: "FAILED",
        ...(jobId !== undefined ? { jobId } : {}),
      });
    };

    for (const stepKey of order.order) {
      const step = stepByKey.get(stepKey);
      if (!step || step.omitted) continue;

      if (step.status === "SUCCEEDED") {
        if (step.productionResourceId) {
          binding.stepIds[step.stepKey] = step.productionResourceId;
          if (step.symbolicHandle) {
            binding.handles[step.symbolicHandle] = step.productionResourceId;
          }
        }
        statusByKey.set(step.stepKey, "SUCCEEDED");
        stepResults.push({
          stepKey: step.stepKey,
          status: "SUCCEEDED",
          ...(step.hedraJobId ? { jobId: step.hedraJobId } : {}),
          ...(step.outputUrl ? { outputUrl: step.outputUrl } : {}),
        });
        continue;
      }
      if (step.status === "FAILED" || step.status === "AMBIGUOUS") {
        failed = true;
        firstFailedStepKey ??= step.stepKey;
        if (!failureMessage) {
          failureMessage =
            step.errorSummary ?? `Step ${step.stepKey} is ${step.status}.`;
        }
        statusByKey.set(step.stepKey, step.status);
        stepResults.push({ stepKey: step.stepKey, status: step.status });
        continue;
      }
      if (step.status === "SKIPPED") {
        statusByKey.set(step.stepKey, "SKIPPED");
        stepResults.push({ stepKey: step.stepKey, status: "SKIPPED" });
        continue;
      }
      if (failed) {
        await ctx.runMutation(markSkippedRef, {
          changeSetId: args.changeSetId,
          executionRunId,
          stepKey: step.stepKey,
        });
        statusByKey.set(step.stepKey, "SKIPPED");
        stepResults.push({ stepKey: step.stepKey, status: "SKIPPED" });
        continue;
      }

      const dependenciesSucceeded = step.dependsOnStepKeys.every(
        (dependency) => statusByKey.get(dependency) === "SUCCEEDED",
      );
      if (!dependenciesSucceeded) {
        await ctx.runMutation(markSkippedRef, {
          changeSetId: args.changeSetId,
          executionRunId,
          stepKey: step.stepKey,
        });
        statusByKey.set(step.stepKey, "SKIPPED");
        stepResults.push({ stepKey: step.stepKey, status: "SKIPPED" });
        continue;
      }

      const rawArgs = parseObject(step.argsJson);
      if (!rawArgs) {
        await recordFailure(
          step,
          `Step ${step.stepKey} has invalid argsJson.`,
          undefined,
          "INVALID_ARGS",
        );
        continue;
      }
      const resolvedUnknown = substituteStagedValues(rawArgs, binding as StepBinding);
      const resolvedArgs = isRecord(resolvedUnknown) ? resolvedUnknown : rawArgs;
      const idempotencyKey =
        step.pinnedIdempotencyKey ??
        buildIdempotencyKey(
          changeSet._id,
          step.stepKey,
          changeSet.revision,
          step.attemptNonce,
        );

      if (step.connector === "hedra") {
        const validation = validateHedraToolArguments(
          step.action,
          resolvedArgs,
        );
        if (!validation.ok) {
          await recordFailure(
            step,
            `Hedra step ${step.stepKey} rejected: ${validation.error}`,
            undefined,
            "INVALID_ARGS",
          );
          continue;
        }
      }

      await ctx.runMutation(markDispatchingRef, {
        changeSetId: args.changeSetId,
        executionRunId,
        stepKey: step.stepKey,
      });

      if (step.connector !== "hedra") {
        // Non-Hedra steps keep the commit DAG's deterministic simulator, so a
        // mixed DAG still reaches MERGED without racing the scheduled executor.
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
        await ctx.runMutation(markSucceededRef, {
          changeSetId: args.changeSetId,
          executionRunId,
          stepKey: step.stepKey,
          idempotencyKey,
          productionResourceId: outcome.productionResourceId,
          productionOutputJson: outcome.productionOutputJson,
        });
        statusByKey.set(step.stepKey, "SUCCEEDED");
        stepResults.push({
          stepKey: step.stepKey,
          status: "SUCCEEDED",
        });
        continue;
      }

      const modelArg =
        typeof resolvedArgs.model === "string" ? resolvedArgs.model.trim() : "";
      const model = modelArg || defaultModelForAction(step.action) || "";
      const input = buildSubmitInput(resolvedArgs);

      const submit = await client.submitJob(model, input, idempotencyKey);
      if (!submit.ok) {
        const suffix =
          submit.status !== null ? ` (HTTP ${submit.status})` : "";
        await recordFailure(
          step,
          `Hedra submit failed for ${step.action}: ${submit.error}${suffix}: ${submit.message}`,
          undefined,
          "SUBMIT_FAILED",
        );
        continue;
      }

      const jobId = submit.data.job_id;
      const submitStatus = submit.data.status;
      await ctx.runMutation(markDispatchingRef, {
        changeSetId: args.changeSetId,
        executionRunId,
        stepKey: step.stepKey,
        hedraJobId: jobId,
        hedraJobStatus: submitStatus,
      });

      const polled = await pollHedraJob(client, jobId);
      if (polled.kind === "error") {
        const suffix =
          polled.error.status !== null ? ` (HTTP ${polled.error.status})` : "";
        await recordFailure(
          step,
          `Hedra status check failed for job ${jobId}: ${polled.error.error}${suffix}: ${polled.error.message}`,
          jobId,
          "STATUS_ERROR",
        );
        continue;
      }
      if (polled.kind === "timeout") {
        await recordFailure(
          step,
          `Hedra job ${jobId} did not finish within ${polled.waitedMs}ms (last status: ${polled.status}).`,
          jobId,
          polled.status,
        );
        continue;
      }
      if (polled.kind === "failed") {
        const code = polled.job.error?.code ?? "FAILED";
        await recordFailure(
          step,
          `Hedra job ${jobId} failed (${code}): ${polled.message}`,
          jobId,
          "FAILED",
        );
        continue;
      }

      const output = firstOutput(polled.job);
      const outputUrl =
        typeof output?.url === "string" && output.url.length > 0
          ? output.url
          : undefined;
      const outputContentType =
        (typeof output?.content_type === "string" &&
        output.content_type.length > 0
          ? output.content_type
          : undefined) ?? hedraContentTypeForAction(step.action);
      const productionOutputJson = JSON.stringify({
        ok: true,
        simulated: false,
        connector: "hedra",
        action: step.action,
        stepKey: step.stepKey,
        idempotencyKey,
        productionResourceId: jobId,
        job_id: jobId,
        jobId,
        status: polled.job.status,
        model: polled.job.model,
        resolvedArgs,
        outputs: polled.job.outputs ?? [],
        ...(outputUrl !== undefined ? { outputUrl } : {}),
      });
      await ctx.runMutation(markSucceededRef, {
        changeSetId: args.changeSetId,
        executionRunId,
        stepKey: step.stepKey,
        idempotencyKey,
        productionResourceId: jobId,
        productionOutputJson,
        hedraJobId: jobId,
        hedraJobStatus: polled.job.status,
        ...(outputUrl !== undefined ? { outputUrl } : {}),
        ...(outputContentType !== undefined ? { outputContentType } : {}),
      });
      binding.stepIds[step.stepKey] = jobId;
      if (step.symbolicHandle) {
        binding.handles[step.symbolicHandle] = jobId;
      }
      submittedStepKeys.push(step.stepKey);
      statusByKey.set(step.stepKey, "SUCCEEDED");
      stepResults.push({
        stepKey: step.stepKey,
        status: "SUCCEEDED",
        jobId,
        ...(outputUrl !== undefined ? { outputUrl } : {}),
      });
    }

    if (failed) {
      await ctx.runMutation(markFailedCommitRef, {
        changeSetId: args.changeSetId,
        executionRunId,
        executionError: failureMessage || "Hedra execution failed.",
      });
      const recovery = await ctx.runMutation(spawnRecoveryRef, {
        parentChangeSetId: args.changeSetId,
        ...(firstFailedStepKey !== undefined
          ? { failedStepKey: firstFailedStepKey }
          : {}),
        trigger: "FAILURE",
      });
      return {
        ok: false as const,
        status: "PARTIAL_FAILED" as const,
        changeSetId: changeSet._id,
        failedStepKey: firstFailedStepKey,
        error: failureMessage,
        recoveryChangeSetId: recovery.recoveryChangeSetId,
        submittedStepKeys,
        steps: stepResults,
      };
    }

    const allSucceeded = steps
      .filter((step) => !step.omitted)
      .every((step) => statusByKey.get(step.stepKey) === "SUCCEEDED");
    if (!allSucceeded) {
      return {
        ok: true as const,
        status: "HEDRA_SUCCEEDED" as const,
        changeSetId: changeSet._id,
        submittedStepKeys,
        steps: stepResults,
      };
    }

    await ctx.runMutation(markMergedRef, {
      changeSetId: args.changeSetId,
      executionRunId,
    });
    return {
      ok: true as const,
      status: "MERGED" as const,
      changeSetId: changeSet._id,
      submittedStepKeys,
      steps: stepResults,
    };
  },
});
