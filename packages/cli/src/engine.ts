/**
 * Deterministic local merge execution for the CLI HTTP server.
 *
 * Replays a stored change set through the commit DAG using the real
 * `@sikto/core` DAG ordering and `@sikto/registry` manifests:
 *   - `simulatedDrift` aborts into a 3-way conflict without executing;
 *   - `simulatedFailureStepKey` fails that step, skips its dependents (so the
 *     email in step_4 never fires), and synthesizes a Recovery PR;
 *   - a normal merge resolves symbolic handles into production ids, records
 *     the sent email, and synthesizes the reverse-topological Revert PR.
 */

import {
  computePlanHash,
  orderCommitDag,
  readWatchedField,
  type ReversibilityTier,
} from "@sikto/core";
import {
  createDoubleBillingScenario,
  DOUBLE_BILLING_REFUND_HANDLE,
  DOUBLE_BILLING_REFUND_LIVE_ID,
  DOUBLE_BILLING_SENTRY_ISSUE_URL,
  emailManifest,
  evaluateAction,
  githubManifest,
  linearManifest,
  readManifestField,
  resolveActionCapability,
  stripeManifest,
  type ConnectorManifest,
  type InverseAction,
} from "@sikto/registry";

import {
  ChangeSetExistsError,
  type ChangeSetBundle,
  type ChangeSetStepRecord,
  type ConflictRowRecord,
  type LocalStorageDriver,
  type RecoveryPrRecord,
  type RevertPrRecord,
  type RevertStepRecord,
  type SentEmailRecord,
  type StepStatus,
} from "./storage.js";

export class MergeStateError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MergeStateError";
  }
}

export class MergeValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MergeValidationError";
  }
}

export interface MergeExecutionEntry {
  stepKey: string;
  status: StepStatus;
  resolvedHandle?: string;
  resolvedArgs?: Record<string, unknown>;
  error?: {
    message: string;
    sentryEventId: string;
  };
}

export interface MergeResult {
  changeSetId: string;
  status: "CONFLICT" | "MERGED" | "PARTIAL_FAILED";
  revision: number;
  planHash: string;
  execution: MergeExecutionEntry[];
  resolvedHandles: Record<string, string>;
  sentEmails: SentEmailRecord[];
  duplicateEmails: number;
  conflicts: ConflictRowRecord[];
  recoveryPr?: RecoveryPrRecord;
  revertPr?: RevertPrRecord;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJson(text: string | undefined, fallback: unknown): unknown {
  if (text === undefined) return fallback;
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return fallback;
  }
}

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function substituteString(
  value: string,
  replacements: ReadonlyArray<[string, string]>,
): string {
  let next = value;
  for (const [from, to] of replacements) {
    if (from.length > 0) next = next.split(from).join(to);
  }
  return next;
}

function substituteValue(
  value: unknown,
  replacements: ReadonlyArray<[string, string]>,
): unknown {
  if (typeof value === "string") return substituteString(value, replacements);
  if (Array.isArray(value)) {
    return value.map((item) => substituteValue(item, replacements));
  }
  if (isRecord(value)) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = substituteValue(item, replacements);
    }
    return output;
  }
  return value;
}

function buildConflicts(steps: ChangeSetStepRecord[]): ConflictRowRecord[] {
  const refund = steps.find(
    (step) =>
      step.action === "refunds.create" ||
      step.connector === "stripe" &&
        typeof parseJson(step.beforeSnapshotJson, null) === "object" &&
        readWatchedField(
          parseJson(step.beforeSnapshotJson, null),
          "charge.amount_refunded",
        ) !== undefined,
  );
  if (refund) {
    const before = parseJson(refund.beforeSnapshotJson, null);
    const args = parseJson(refund.argsJson, {}) as Record<string, unknown>;
    const snapshotCents = Number(
      readWatchedField(before, "charge.amount_refunded") ?? 0,
    );
    const plannedCents =
      typeof args.amount === "number"
        ? args.amount
        : Number(readWatchedField(before, "charge.amount") ?? 0);
    const productionCents = Number.isFinite(plannedCents) ? plannedCents : 0;
    const snapshotValue = Number.isFinite(snapshotCents) ? snapshotCents : 0;
    const productionValue = formatUsd(productionCents);
    return [
      {
        stepKey: refund.stepKey,
        field: "charge.amount_refunded",
        snapshotAgentValue: formatUsd(snapshotValue),
        productionValue,
        agentPlanValue: `Refund ${productionValue}`,
      },
    ];
  }

  // Generic fallback for arbitrary change sets: use the deterministic
  // showcase conflict definition when the seeded demo steps are present.
  const fallback = createDoubleBillingScenario({ simulatedDrift: true });
  return fallback.conflicts.map((conflict) => ({ ...conflict }));
}

function inverseFor(step: ChangeSetStepRecord): InverseAction | undefined {
  if (step.inverse) return step.inverse;
  const before = parseJson(step.beforeSnapshotJson, undefined);
  const args = parseJson(step.argsJson, {}) as Record<string, unknown>;
  const manifest = manifestFor(step.connector);
  if (!manifest) return undefined;
  const evaluation = evaluateAction({
    manifest,
    action: step.action,
    before,
    args,
    after: parseJson(step.afterSnapshotJson, args),
  });
  return evaluation.inverse;
}

function manifestFor(connector: string): ConnectorManifest | undefined {
  switch (connector) {
    case "stripe":
      return stripeManifest;
    case "linear":
      return linearManifest;
    case "github":
      return githubManifest;
    case "email":
      return emailManifest;
    default:
      return undefined;
  }
}

function synthesizeRevertPr(
  bundle: ChangeSetBundle,
  orderedSteps: readonly ChangeSetStepRecord[],
): RevertPrRecord | undefined {
  const reversible = [...orderedSteps]
    .reverse()
    .filter(
      (step) =>
        step.reversibilityTier === "REVERSIBLE" && inverseFor(step) !== undefined,
    );
  if (reversible.length === 0) return undefined;

  const steps: RevertStepRecord[] = reversible.map((step, index) => {
    const inverse = inverseFor(step) as InverseAction;
    const manifest = manifestFor(step.connector);
    const capability = manifest
      ? resolveActionCapability(manifest, inverse.action, inverse.args)
      : undefined;
    const after = parseJson(step.afterSnapshotJson, undefined);
    const postCommitCasPreconditions = (capability?.spec.watchedCasFields ?? []).map(
      (field) => ({
        field,
        expected: readManifestField(after, field),
      }),
    );
    return {
      stepKey: `revert_${step.stepKey}`,
      revertsStepKey: step.stepKey,
      connector: step.connector,
      manifestVersion: manifest?.version ?? step.manifestVersion,
      action: inverse.action,
      args: inverse.args,
      reversibilityTier:
        (capability?.reversibilityTier as ReversibilityTier | undefined) ??
        "REVERSIBLE",
      idempotencyStrategy: capability?.idempotencyStrategy ?? "NONE",
      dependsOnStepKeys:
        index === 0 ? [] : [`revert_${reversible[index - 1]!.stepKey}`],
      postCommitCasPreconditions,
    };
  });

  const changeSetId = `${bundle.changeSet.changeSetId}_revert`;
  const planHash = computePlanHash({
    orgId: bundle.changeSet.orgId,
    changeSetId,
    revision: 1,
    targetEnvironment: bundle.changeSet.targetEnvironment,
    steps: steps.map((step) => ({
      stepKey: step.stepKey,
      connector: step.connector,
      manifestVersion: step.manifestVersion,
      action: step.action,
      args: step.args,
      dependsOnStepKeys: step.dependsOnStepKeys,
      reversibilityTier: step.reversibilityTier,
    })),
    preconditions: [],
  });

  return {
    kind: "REVERT",
    parentChangeSetId: bundle.changeSet.changeSetId,
    changeSetId,
    planHash,
    title: `Revert: ${bundle.changeSet.title}`,
    steps,
  };
}

/**
 * Execute a merge attempt for a change set. Returns the deterministic result
 * and persists all execution state through the driver.
 */
export async function mergeChangeSet(
  driver: LocalStorageDriver,
  changeSetId: string,
): Promise<MergeResult> {
  const initial = await driver.getChangeSet(changeSetId);
  const record = initial.changeSet;
  if (record.status === "MERGED") {
    throw new MergeStateError(
      `Change set "${changeSetId}" is already MERGED. Synthesize a revert PR instead.`,
    );
  }
  if (
    record.status !== "OPEN" &&
    record.status !== "CONFLICT" &&
    record.status !== "PARTIAL_FAILED"
  ) {
    throw new MergeStateError(
      `Change set "${changeSetId}" cannot be merged from status ${record.status}.`,
    );
  }

  const activeKeys = new Set(
    initial.steps.filter((step) => !step.omitted).map((step) => step.stepKey),
  );
  const failureKey = record.simulatedFailureStepKey;
  if (failureKey !== undefined && !activeKeys.has(failureKey)) {
    throw new MergeValidationError(
      `Unknown simulatedFailureStepKey "${failureKey}".`,
    );
  }

  await driver.resetExecution(changeSetId);

  const planHash = record.planHash;

  if (record.simulatedDrift) {
    const conflicts = buildConflicts(initial.steps);
    await driver.setConflicts(changeSetId, conflicts);
    const transitioned = await driver.transitionChangeSetStatus(
      changeSetId,
      planHash,
      "CONFLICT",
    );
    if (!transitioned) {
      throw new MergeStateError("Change set planHash changed before merge.");
    }
    return {
      changeSetId,
      status: "CONFLICT",
      revision: record.revision,
      planHash,
      execution: initial.steps.map((step) => ({
        stepKey: step.stepKey,
        status: "STAGED",
      })),
      resolvedHandles: {},
      sentEmails: [],
      duplicateEmails: 0,
      conflicts,
    };
  }

  const byKey = new Map(initial.steps.map((step) => [step.stepKey, step]));
  const order = orderCommitDag(
    initial.steps.map((step) => ({
      stepKey: step.stepKey,
      dependsOnStepKeys: step.dependsOnStepKeys,
      reversibilityTier: step.reversibilityTier,
      omitted: step.omitted,
    })),
  );
  const orderedSteps = order.order.map(
    (stepKey) => byKey.get(stepKey) as ChangeSetStepRecord,
  );

  const statuses = new Map<string, StepStatus>();
  const liveIds = new Map<string, string>();
  const handleByStepKey = new Map<string, string>();
  const resolvedHandles: Record<string, string> = {};
  const sentEmails: SentEmailRecord[] = [];
  const execution: MergeExecutionEntry[] = [];
  let failedStep: {
    stepKey: string;
    message: string;
    sentryEventId: string;
  } | undefined;

  for (const step of orderedSteps) {
    const dependenciesSucceeded = step.dependsOnStepKeys.every(
      (dependency) =>
        !activeKeys.has(dependency) || statuses.get(dependency) === "SUCCEEDED",
    );

    if (failureKey === step.stepKey) {
      statuses.set(step.stepKey, "FAILED");
      const message = `Simulated failure at ${step.stepKey} (${step.connector}.${step.action})`;
      const sentryEventId = `sentry-event-${step.stepKey}`;
      await driver.transitionStepStatus(changeSetId, step.stepKey, {
        status: "FAILED",
        errorSummary: message,
        sentryEventId,
      });
      execution.push({
        stepKey: step.stepKey,
        status: "FAILED",
        error: { message, sentryEventId },
      });
      if (!failedStep) failedStep = { stepKey: step.stepKey, message, sentryEventId };
      continue;
    }

    if (!dependenciesSucceeded) {
      statuses.set(step.stepKey, "SKIPPED");
      await driver.transitionStepStatus(changeSetId, step.stepKey, {
        status: "SKIPPED",
      });
      execution.push({ stepKey: step.stepKey, status: "SKIPPED" });
      continue;
    }

    statuses.set(step.stepKey, "SUCCEEDED");
    const args = parseJson(step.argsJson, {}) as Record<string, unknown>;
    const replacements: Array<[string, string]> = [];
    for (const [dependency, liveId] of liveIds) {
      replacements.push([`{{${dependency}.id}}`, liveId]);
      const handle = handleByStepKey.get(dependency);
      if (handle !== undefined) replacements.push([handle, liveId]);
    }
    const resolvedArgs = substituteValue(args, replacements) as Record<
      string,
      unknown
    >;

    const entry: MergeExecutionEntry = {
      stepKey: step.stepKey,
      status: "SUCCEEDED",
      resolvedArgs,
    };

    const update: Parameters<LocalStorageDriver["transitionStepStatus"]>[2] = {
      status: "SUCCEEDED",
      productionOutputJson: JSON.stringify(resolvedArgs),
    };

    if (step.symbolicHandle.length > 0) {
      const liveId =
        step.symbolicHandle === DOUBLE_BILLING_REFUND_HANDLE
          ? DOUBLE_BILLING_REFUND_LIVE_ID
          : `live_${step.connector}_${step.stepKey}`;
      liveIds.set(step.stepKey, liveId);
      handleByStepKey.set(step.stepKey, step.symbolicHandle);
      resolvedHandles[step.symbolicHandle] = liveId;
      entry.resolvedHandle = liveId;
      update.productionResourceId = liveId;
    }

    await driver.transitionStepStatus(changeSetId, step.stepKey, update);

    if (
      step.action === "resend.emails.send" ||
      step.action === "gmail.messages.send"
    ) {
      sentEmails.push({
        to: String(resolvedArgs.to ?? ""),
        subject: String(resolvedArgs.subject ?? ""),
        body: String(resolvedArgs.body ?? ""),
      });
    }
    execution.push(entry);
  }

  if (failedStep) {
    const recoveryPr: RecoveryPrRecord = {
      kind: "RECOVERY",
      parentChangeSetId: changeSetId,
      title: `Recovery: ${failedStep.stepKey} failed while committing "${record.title}"`,
      failedStepKey: failedStep.stepKey,
      sentryIssueUrl: DOUBLE_BILLING_SENTRY_ISSUE_URL,
      sentryEventId: failedStep.sentryEventId,
    };
    await driver.updateChangeSet(changeSetId, {
      recoveryPr,
      resolvedHandles,
      sentEmails,
      duplicateEmails: 0,
    });
    const transitioned = await driver.transitionChangeSetStatus(
      changeSetId,
      planHash,
      "PARTIAL_FAILED",
    );
    if (!transitioned) {
      throw new MergeStateError("Change set planHash changed before merge.");
    }
    return {
      changeSetId,
      status: "PARTIAL_FAILED",
      revision: record.revision,
      planHash,
      execution,
      resolvedHandles,
      sentEmails,
      duplicateEmails: 0,
      conflicts: [],
      recoveryPr,
    };
  }

  const revertPr = synthesizeRevertPr(initial, orderedSteps);
  await driver.updateChangeSet(changeSetId, {
    ...(revertPr ? { revertPr } : {}),
    resolvedHandles,
    sentEmails,
    duplicateEmails: 0,
  });
  const transitioned = await driver.transitionChangeSetStatus(
    changeSetId,
    planHash,
    "MERGED",
  );
  if (!transitioned) {
    throw new MergeStateError("Change set planHash changed before merge.");
  }
  return {
    changeSetId,
    status: "MERGED",
    revision: record.revision,
    planHash,
    execution,
    resolvedHandles,
    sentEmails,
    duplicateEmails: 0,
    conflicts: [],
    ...(revertPr ? { revertPr } : {}),
  };
}

/** Materialize the stored Revert PR as a new REVERT change set. */
export async function materializeRevertPr(
  driver: LocalStorageDriver,
  changeSetId: string,
): Promise<ChangeSetBundle> {
  const bundle = await driver.getChangeSet(changeSetId);
  const revertPr = bundle.changeSet.revertPr;
  if (!revertPr) {
    throw new MergeStateError(
      `Change set "${changeSetId}" has no synthesized Revert PR; merge it first.`,
    );
  }
  try {
    await driver.createChangeSet({
      orgId: bundle.changeSet.orgId,
      changeSetId: revertPr.changeSetId,
      kind: "REVERT",
      targetEnvironment: bundle.changeSet.targetEnvironment,
      title: revertPr.title,
      agentId: bundle.changeSet.agentId,
      sessionId: bundle.changeSet.sessionId,
      status: "OPEN",
      revision: 1,
      planHash: revertPr.planHash,
      highestTier: "REVERSIBLE",
      estimatedCostUsd: 0,
      parentChangeSetId: changeSetId,
    });
    for (const [index, step] of revertPr.steps.entries()) {
      await driver.appendStep(revertPr.changeSetId, {
        stepKey: step.stepKey,
        orderIndex: index + 1,
        connector: step.connector,
        manifestVersion: step.manifestVersion,
        action: step.action,
        reversibilityTier: step.reversibilityTier,
        argsJson: JSON.stringify(step.args),
        semanticDiffJson: "[]",
        dependsOnStepKeys: step.dependsOnStepKeys,
        omitted: false,
        idempotencyKey: `sikto_${revertPr.changeSetId}_${step.stepKey}_v1_a1`,
        attemptNonce: 1,
        status: "STAGED",
        postCommitCasPreconditions: step.postCommitCasPreconditions,
      });
    }
  } catch (error) {
    if (!(error instanceof ChangeSetExistsError)) throw error;
  }
  return driver.getChangeSet(revertPr.changeSetId);
}
