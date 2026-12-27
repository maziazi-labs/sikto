/**
 * Deterministic browser-side store for the keyless web sandbox.
 *
 * The Convex deployment is optional in this repo. When `VITE_CONVEX_URL` is
 * absent (CI, `pnpm dev` without secrets, the public demo build) the app still
 * needs a fully working PR inbox: stage → inline edit → conflict → merge →
 * recovery → revert. This module provides that with the same deterministic
 * `@sikto/registry` scenario the CLI uses, so the web sandbox and
 * `npx sikto demo` tell the same story.
 *
 * It is intentionally a plain store, not React state: `SandboxTransport`
 * implements the shared `SiktoTransport` contract, and the page subscribes to
 * change notifications to re-render.
 */

import {
  computePlanHash,
  type ReversibilityTier,
} from "@sikto/core";
import {
  createDoubleBillingScenario,
  DOUBLE_BILLING_CHANGE_SET_ID,
  DOUBLE_BILLING_ORG_ID,
  DOUBLE_BILLING_REFUND_LIVE_ID,
  DOUBLE_BILLING_TITLE,
  type DoubleBillingSimulation,
  type RevertStep,
  type ScenarioStep,
  type SentEmail,
} from "@sikto/registry";
import type {
  AuditLedgerEntry,
  ChangeSetBundle,
  ChangeSetFilter,
  ChangeSetKind,
  ChangeSetStatus,
  ConflictResolution,
  ConflictRow,
  DagStep,
  PrInboxItem,
  ReconcileDecision,
  ReversibilityTier as UiReversibilityTier,
  SemanticDiffEntry,
  SiktoRealtimeEvent,
  SiktoTransport,
  StepArgsPatch,
  StepRevision,
  StepStatus,
  TargetEnvironment,
} from "@sikto/ui";

import {
  appendSignedAuditEntry,
  createSeedAuditLedger,
  type SignedAuditLedgerEntry,
} from "./audit";

const DEMO_TIMESTAMP = 1_767_000_000_000;
const DEMO_SESSION_ID = "demo-session";

export interface SandboxStep extends DagStep {
  args: Record<string, unknown>;
  before: unknown;
  after: unknown;
  diff: SemanticDiffEntry[];
  manifestVersion: string;
  omitted: boolean;
  lossyWarning?: string;
  editableFields?: string[];
  blastRadius?: { estimatedCostUsd?: number };
  reconciliationStatus?: string;
}

export interface SandboxRecoveryPr {
  changeSetId: string;
  title: string;
  failedStepKey: string;
  sentryEventId: string;
  sentryIssueUrl?: string;
}

export interface SandboxRevertPr {
  changeSetId: string;
  title: string;
  planHash: string;
  steps: RevertStep[];
}

export interface SandboxChangeSet {
  changeSetId: string;
  orgId: string;
  kind: ChangeSetKind;
  title: string;
  status: ChangeSetStatus;
  revision: number;
  planHash: string;
  targetEnvironment: TargetEnvironment;
  agentId: string;
  sessionId: string;
  highestTier: UiReversibilityTier;
  estimatedCostUsd?: number;
  createdAt: number;
  updatedAt: number;
  parentChangeSetId?: string;
  simulatedDrift: boolean;
  simulatedFailureStepKey: string | null;
  steps: SandboxStep[];
  conflicts: ConflictRow[];
  audit: SignedAuditLedgerEntry[];
  recoveryPr?: SandboxRecoveryPr;
  revertPr?: SandboxRevertPr;
  sentEmails: SentEmail[];
  duplicateEmails: number;
}

function cloneJson<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function tierRank(tier: ReversibilityTier): number {
  if (tier === "REVERSIBLE") return 0;
  if (tier === "NATIVE_DRAFT") return 1;
  return 2;
}

function highestTierOf(steps: readonly SandboxStep[]): ReversibilityTier {
  let highest: ReversibilityTier = "REVERSIBLE";
  for (const step of steps) {
    if (tierRank(step.reversibilityTier) > tierRank(highest)) {
      highest = step.reversibilityTier;
    }
  }
  return highest;
}

function estimatedCostOf(steps: readonly SandboxStep[]): number {
  return (
    Math.round(
      steps.reduce(
        (total, step) => total + (step.blastRadius?.estimatedCostUsd ?? 0),
        0,
      ) * 100,
    ) / 100
  );
}

function stepFromScenario(step: ScenarioStep, orderIndex: number): SandboxStep {
  return {
    stepKey: step.stepKey,
    orderIndex,
    connector: step.connector,
    action: step.action,
    reversibilityTier: step.reversibilityTier,
    status: "STAGED",
    ...(step.symbolicHandle ? { symbolicHandle: step.symbolicHandle } : {}),
    dependsOnStepKeys: [...step.dependsOnStepKeys],
    args: cloneJson(step.args),
    before: cloneJson(step.before),
    after: cloneJson(step.after),
    diff: cloneJson(step.diff),
    manifestVersion: step.manifestVersion,
    omitted: false,
    ...(step.lossyWarning ? { lossyWarning: step.lossyWarning } : {}),
    ...(step.editableFields ? { editableFields: [...step.editableFields] } : {}),
    blastRadius: { ...step.blastRadius },
  };
}

function buildPlan(
  record: Pick<
    SandboxChangeSet,
    "changeSetId" | "orgId" | "targetEnvironment"
  >,
  steps: readonly SandboxStep[],
  revision: number,
): {
  planHash: string;
  highestTier: ReversibilityTier;
  estimatedCostUsd: number;
} {
  const activeSteps = steps
    .filter((step) => !step.omitted)
    .sort((a, b) => a.orderIndex - b.orderIndex);
  return {
    planHash: computePlanHash({
      orgId: record.orgId,
      changeSetId: record.changeSetId,
      revision,
      targetEnvironment: record.targetEnvironment,
      steps: activeSteps.map((step) => ({
        stepKey: step.stepKey,
        connector: step.connector,
        manifestVersion: step.manifestVersion,
        action: step.action,
        args: step.args,
        dependsOnStepKeys: step.dependsOnStepKeys,
        reversibilityTier: step.reversibilityTier,
      })),
      preconditions: [],
    }),
    highestTier: highestTierOf(activeSteps),
    estimatedCostUsd: estimatedCostOf(activeSteps),
  };
}

function toInboxItem(record: SandboxChangeSet): PrInboxItem {
  return {
    changeSetId: record.changeSetId,
    title: record.title,
    kind: record.kind,
    status: record.status,
    revision: record.revision,
    planHash: record.planHash,
    targetEnvironment: record.targetEnvironment,
    agentId: record.agentId,
    highestTier: record.highestTier,
    ...(record.estimatedCostUsd !== undefined
      ? { estimatedCostUsd: record.estimatedCostUsd }
      : {}),
    createdAt: record.createdAt,
    stepCount: record.steps.length,
    ...(record.parentChangeSetId
      ? { parentChangeSetId: record.parentChangeSetId }
      : {}),
  };
}

function toDagStep(step: SandboxStep): DagStep {
  return {
    stepKey: step.stepKey,
    orderIndex: step.orderIndex,
    connector: step.connector,
    action: step.action,
    reversibilityTier: step.reversibilityTier,
    status: step.status,
    ...(step.symbolicHandle ? { symbolicHandle: step.symbolicHandle } : {}),
    ...(step.productionResourceId
      ? { productionResourceId: step.productionResourceId }
      : {}),
    ...(step.hedraJobId ? { hedraJobId: step.hedraJobId } : {}),
    ...(step.hedraJobStatus ? { hedraJobStatus: step.hedraJobStatus } : {}),
    ...(step.outputUrl ? { outputUrl: step.outputUrl } : {}),
    ...(step.outputContentType
      ? { outputContentType: step.outputContentType }
      : {}),
    dependsOnStepKeys: [...step.dependsOnStepKeys],
    ...(step.errorSummary ? { errorSummary: step.errorSummary } : {}),
    ...(step.sentryEventId ? { sentryEventId: step.sentryEventId } : {}),
    args: cloneJson(step.args),
    diff: cloneJson(step.diff),
    omitted: step.omitted,
    ...(step.lossyWarning ? { lossyWarning: step.lossyWarning } : {}),
    ...(step.editableFields
      ? { editableFields: [...step.editableFields] }
      : {}),
    ...(step.blastRadius?.estimatedCostUsd !== undefined
      ? { estimatedCostUsd: step.blastRadius.estimatedCostUsd }
      : {}),
  };
}

function toBundle(record: SandboxChangeSet): ChangeSetBundle {
  const diff = record.steps.flatMap((step) =>
    step.omitted
      ? []
      : step.diff.map((entry) => ({
          ...entry,
          path: `${step.stepKey}.${entry.path}`,
        })),
  );
  return {
    changeSet: toInboxItem(record),
    steps: record.steps.map(toDagStep),
    diff,
    audit: record.audit.map((entry) => ({
      eventType: entry.eventType,
      payloadHash: entry.payloadHash,
      prevEntryHash: entry.prevEntryHash,
      entryHash: entry.entryHash,
      timestamp: entry.timestamp,
      ...(entry.actorId ? { actorId: entry.actorId } : {}),
      ...(entry.signatureVerified !== undefined
        ? { signatureVerified: entry.signatureVerified }
        : {}),
    })) as AuditLedgerEntry[],
    conflicts: record.conflicts,
    readSnapshots: [],
    approvals: [],
  };
}

function seedNormalChangeSet(): SandboxChangeSet {
  const scenario = createDoubleBillingScenario({
    changeSetId: DOUBLE_BILLING_CHANGE_SET_ID,
    orgId: DOUBLE_BILLING_ORG_ID,
    simulatedDrift: false,
    simulatedFailureStepKey: null,
  });
  const steps = scenario.steps.map(stepFromScenario);
  return {
    changeSetId: DOUBLE_BILLING_CHANGE_SET_ID,
    orgId: DOUBLE_BILLING_ORG_ID,
    kind: "NORMAL",
    title: DOUBLE_BILLING_TITLE,
    status: "OPEN",
    revision: scenario.revision,
    planHash: scenario.planHash,
    targetEnvironment: "production",
    agentId: "agent_mastra",
    sessionId: DEMO_SESSION_ID,
    highestTier: scenario.highestTier,
    estimatedCostUsd: scenario.estimatedCostUsd,
    createdAt: DEMO_TIMESTAMP,
    updatedAt: DEMO_TIMESTAMP,
    simulatedDrift: false,
    simulatedFailureStepKey: null,
    steps,
    conflicts: [],
    audit: createSeedAuditLedger(
      DOUBLE_BILLING_CHANGE_SET_ID,
      scenario.planHash,
      DEMO_TIMESTAMP,
    ),
    sentEmails: [],
    duplicateEmails: 0,
  };
}

function mapScenarioConflicts(
  simulation: DoubleBillingSimulation,
): ConflictRow[] {
  return simulation.conflicts.map((conflict) => ({
    field: conflict.field,
    snapshotAgentValue: conflict.snapshotAgentValue,
    productionValue: conflict.productionValue,
    agentPlanValue: conflict.agentPlanValue,
    drifted: true,
  }));
}

function descendantsOf(
  steps: readonly SandboxStep[],
  stepKey: string,
): Set<string> {
  const result = new Set<string>([stepKey]);
  let changed = true;
  while (changed) {
    changed = false;
    for (const step of steps) {
      if (
        !result.has(step.stepKey) &&
        step.dependsOnStepKeys.some((key) => result.has(key))
      ) {
        result.add(step.stepKey);
        changed = true;
      }
    }
  }
  return result;
}

export class SandboxStore {
  private readonly changeSets = new Map<string, SandboxChangeSet>();
  private readonly listeners = new Set<(event: SiktoRealtimeEvent) => void>();
  private version = 0;

  constructor() {
    const seed = seedNormalChangeSet();
    this.changeSets.set(seed.changeSetId, seed);
  }

  list(filter: ChangeSetFilter = {}): PrInboxItem[] {
    return [...this.changeSets.values()]
      .filter((record) => {
        if (filter.status && !filter.status.includes(record.status)) {
          return false;
        }
        if (filter.kind && !filter.kind.includes(record.kind)) {
          return false;
        }
        if (filter.sessionId && filter.sessionId !== record.sessionId) {
          return false;
        }
        return true;
      })
      .sort((a, b) => b.createdAt - a.createdAt)
      .map(toInboxItem);
  }

  get(changeSetId: string): ChangeSetBundle {
    const record = this.changeSets.get(changeSetId);
    if (!record) {
      throw new Error(`Change set "${changeSetId}" was not found.`);
    }
    return toBundle(record);
  }

  getRecord(changeSetId: string): SandboxChangeSet {
    const record = this.changeSets.get(changeSetId);
    if (!record) {
      throw new Error(`Change set "${changeSetId}" was not found.`);
    }
    return record;
  }

  has(changeSetId: string): boolean {
    return this.changeSets.has(changeSetId);
  }

  /**
   * Register a Convex-backed change set under its real `_id` so the
   * deterministic commit/recovery/revert paths can operate on it while the
   * backend mutations from PR #27/#7 are not deployed yet.
   */
  adopt(record: SandboxChangeSet): void {
    if (this.changeSets.has(record.changeSetId)) return;
    this.changeSets.set(record.changeSetId, record);
    this.emit({ changeSetId: record.changeSetId, type: "CHANGESET_STATUS" });
  }

  subscribe(listener: (event: SiktoRealtimeEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  toggleDrift(changeSetId: string, simulatedDrift: boolean): void {
    const record = this.getRecord(changeSetId);
    record.simulatedDrift = simulatedDrift;
    record.updatedAt = Date.now();
    this.appendAudit(record, "SANDBOX_DRIFT_TOGGLED", {
      simulatedDrift,
    });
    this.emit({ changeSetId, type: "CHANGESET_STATUS" });
  }

  toggleFailure(changeSetId: string, stepKey: string | null): void {
    const record = this.getRecord(changeSetId);
    if (
      stepKey !== null &&
      !record.steps.some((step) => step.stepKey === stepKey)
    ) {
      throw new Error(`Unknown step "${stepKey}".`);
    }
    record.simulatedFailureStepKey = stepKey;
    record.updatedAt = Date.now();
    this.appendAudit(record, "SANDBOX_FAILURE_TOGGLED", {
      simulatedFailureStepKey: stepKey,
    });
    this.emit({ changeSetId, type: "CHANGESET_STATUS" });
  }

  updateStep(
    changeSetId: string,
    stepKey: string,
    patch: StepArgsPatch,
  ): StepRevision {
    const record = this.getRecord(changeSetId);
    if (record.status === "MERGED" || record.status === "COMMITTING") {
      throw new Error(`Change set "${changeSetId}" is not editable anymore.`);
    }
    const step = record.steps.find((candidate) => candidate.stepKey === stepKey);
    if (!step) {
      throw new Error(`Step "${stepKey}" was not found.`);
    }

    if (patch.args) {
      const nextArgs = { ...step.args };
      for (const [key, value] of Object.entries(patch.args)) {
        if (step.editableFields && !step.editableFields.includes(key)) {
          throw new Error(`Field "${key}" is not editable on ${stepKey}.`);
        }
        const previous = step.args[key];
        nextArgs[key] =
          typeof previous === "number" &&
          typeof value === "string" &&
          value.trim() !== "" &&
          Number.isFinite(Number(value))
            ? Number(value)
            : value;
      }
      step.args = nextArgs;
      this.syncAfterValues(step, patch.args);
    }

    if (patch.omitted !== undefined) {
      const affected = patch.omitted
        ? descendantsOf(record.steps, stepKey)
        : new Set([stepKey]);
      for (const key of affected) {
        const target = record.steps.find((candidate) => candidate.stepKey === key);
        if (target) target.omitted = patch.omitted;
      }
    }

    record.revision += 1;
    const plan = buildPlan(record, record.steps, record.revision);
    record.planHash = plan.planHash;
    record.highestTier = plan.highestTier;
    record.estimatedCostUsd = plan.estimatedCostUsd;
    record.status = "OPEN";
    record.updatedAt = Date.now();
    this.appendAudit(record, "STEP_EDITED", {
      stepKey,
      args: patch.args ?? null,
      omitted: patch.omitted ?? null,
      revision: record.revision,
      planHash: record.planHash,
    });
    this.emit({ changeSetId, stepKey, type: "STEP_STATUS" });
    this.emit({ changeSetId, type: "AUDIT_APPENDED" });
    return { revision: record.revision, planHash: record.planHash };
  }

  resolveConflict(
    changeSetId: string,
    stepKey: string,
    resolution: ConflictResolution,
  ): void {
    const record = this.getRecord(changeSetId);
    if (resolution === "DROP_STEP") {
      this.updateStep(changeSetId, stepKey, { omitted: true });
      record.conflicts = [];
      this.appendAudit(record, "CONFLICT_RESOLVED", {
        stepKey,
        resolution,
      });
      this.emit({ changeSetId, stepKey, type: "CONFLICT" });
      return;
    }
    if (resolution === "RERUN_AGENT") {
      record.simulatedDrift = false;
      record.conflicts = [];
      record.status = "OPEN";
      record.updatedAt = Date.now();
      this.appendAudit(record, "CONFLICT_RESOLVED", {
        stepKey,
        resolution,
      });
      this.emit({ changeSetId, stepKey, type: "CONFLICT" });
      return;
    }
    // FORCE_APPLY is admin-only; the workspace RBAC guard in `rbac.ts`
    // rejects it before it reaches the sandbox store.
    record.simulatedDrift = false;
    record.conflicts = [];
    record.status = "OPEN";
    record.updatedAt = Date.now();
    this.appendAudit(record, "CONFLICT_RESOLVED", {
      stepKey,
      resolution,
    });
    this.emit({ changeSetId, stepKey, type: "CONFLICT" });
  }

  async approveAndLock(
    changeSetId: string,
    expectedPlanHash: string,
    options: { sentryEventId?: string } = {},
  ): Promise<void> {
    const record = this.getRecord(changeSetId);
    if (record.planHash !== expectedPlanHash) {
      throw new Error(
        `Plan hash changed from ${expectedPlanHash} to ${record.planHash}; refresh the PR.`,
      );
    }
    if (record.status === "MERGED") {
      throw new Error("This Business PR is already merged.");
    }

    const simulation = createDoubleBillingScenario({
      changeSetId: record.changeSetId,
      orgId: record.orgId,
      revision: record.revision,
      simulatedDrift: record.simulatedDrift,
      simulatedFailureStepKey: record.simulatedFailureStepKey,
    });

    for (const step of record.steps) {
      step.status = step.omitted ? "SKIPPED" : "STAGED";
      step.productionResourceId = undefined;
      step.errorSummary = undefined;
      step.sentryEventId = undefined;
    }

    if (record.simulatedDrift) {
      record.status = "CONFLICT";
      record.conflicts = mapScenarioConflicts(simulation);
      record.updatedAt = Date.now();
      this.appendAudit(record, "CONFLICT_DETECTED", {
        conflicts: record.conflicts,
      });
      this.emit({ changeSetId, type: "CONFLICT" });
      return;
    }

    for (const execution of simulation.execution) {
      const step = record.steps.find(
        (candidate) => candidate.stepKey === execution.stepKey,
      );
      if (!step) continue;
      // A left-out step never runs, and neither does a step that waits for it.
      if (step.omitted) continue;
      const dependenciesSucceeded = step.dependsOnStepKeys.every(
        (dependency) =>
          record.steps.find((candidate) => candidate.stepKey === dependency)
            ?.status === "SUCCEEDED",
      );
      if (!dependenciesSucceeded) {
        step.status = "SKIPPED";
        continue;
      }
      step.status = execution.status as StepStatus;
      if (execution.status === "SUCCEEDED") {
        step.productionResourceId =
          execution.resolvedHandle ??
          (step.symbolicHandle
            ? simulation.resolvedHandles[step.symbolicHandle]
            : undefined) ??
          (step.stepKey === "step_3"
            ? DOUBLE_BILLING_REFUND_LIVE_ID
            : undefined);
        if (step.productionResourceId) {
          this.emit({
            changeSetId,
            stepKey: step.stepKey,
            type: "HANDLE_RESOLVED",
            payload: { from: step.symbolicHandle, to: step.productionResourceId },
          });
        }
      }
      if (execution.status === "FAILED") {
        step.errorSummary =
          execution.error?.message ??
          "Simulated 504 Gateway Timeout while dispatching the step.";
        step.sentryEventId =
          options.sentryEventId ??
          execution.error?.sentryEventId ??
          `sentry-sandbox-${step.stepKey}`;
      }
    }

    const failedStep =
      record.simulatedFailureStepKey !== null
        ? record.steps.find(
            (step) => step.stepKey === record.simulatedFailureStepKey,
          )
        : undefined;
    if (failedStep?.status === "FAILED") {
      record.status = "PARTIAL_FAILED";
      record.sentEmails = this.buildSentEmails(record, simulation);
      record.duplicateEmails = simulation.duplicateEmails;
      record.updatedAt = Date.now();
      this.appendAudit(record, "STEP_FAILED", {
        stepKey: record.simulatedFailureStepKey,
        sentryEventId: failedStep.sentryEventId ?? null,
      });
      this.spawnRecoveryPr(record);
      this.emit({ changeSetId, type: "CHANGESET_STATUS" });
      return;
    }

    record.status = "MERGED";
    record.conflicts = [];
    record.sentEmails = this.buildSentEmails(record, simulation);
    record.duplicateEmails = simulation.duplicateEmails;
    record.updatedAt = Date.now();
    if (simulation.revertPr) {
      record.revertPr = {
        changeSetId: simulation.revertPr.changeSetId,
        title: simulation.revertPr.title,
        planHash: simulation.revertPr.planHash,
        steps: cloneJson(simulation.revertPr.steps),
      };
    }
    this.appendAudit(record, "CHANGESET_MERGED", {
      revision: record.revision,
      planHash: record.planHash,
      resolvedHandles: simulation.resolvedHandles,
      duplicateEmails: simulation.duplicateEmails,
    });
    this.emit({ changeSetId, type: "CHANGESET_STATUS" });
  }

  materializeRevert(changeSetId: string): ChangeSetBundle {
    const parent = this.getRecord(changeSetId);
    if (!parent.revertPr) {
      throw new Error("No revert plan has been synthesized for this PR.");
    }
    const existing = this.changeSets.get(parent.revertPr.changeSetId);
    if (existing) return toBundle(existing);

    const steps: SandboxStep[] = parent.revertPr.steps.map((step, index) => ({
      stepKey: step.stepKey,
      orderIndex: index + 1,
      connector: step.connector,
      action: step.action,
      reversibilityTier: step.reversibilityTier,
      status: "STAGED",
      dependsOnStepKeys: [...step.dependsOnStepKeys],
      args: cloneJson(step.args),
      before: {},
      after: {},
      diff: [],
      manifestVersion: step.manifestVersion,
      omitted: false,
      blastRadius: { estimatedCostUsd: 0 },
    }));
    const plan = buildPlan(
      {
        changeSetId: parent.revertPr.changeSetId,
        orgId: parent.orgId,
        targetEnvironment: parent.targetEnvironment,
      },
      steps,
      1,
    );
    const record: SandboxChangeSet = {
      changeSetId: parent.revertPr.changeSetId,
      orgId: parent.orgId,
      kind: "REVERT",
      title: parent.revertPr.title,
      status: "OPEN",
      revision: 1,
      planHash: parent.revertPr.planHash || plan.planHash,
      targetEnvironment: parent.targetEnvironment,
      agentId: parent.agentId,
      sessionId: parent.sessionId,
      highestTier: plan.highestTier,
      estimatedCostUsd: plan.estimatedCostUsd,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      parentChangeSetId: parent.changeSetId,
      simulatedDrift: false,
      simulatedFailureStepKey: null,
      steps,
      conflicts: [],
      audit: createSeedAuditLedger(
        parent.revertPr.changeSetId,
        parent.revertPr.planHash || plan.planHash,
        Date.now(),
      ),
      sentEmails: [],
      duplicateEmails: 0,
    };
    record.audit = appendSignedAuditEntry(record.audit, {
      eventType: "REVERT_PR_STAGED",
      payload: {
        parentChangeSetId: parent.changeSetId,
        stepKeys: steps.map((step) => step.stepKey),
      },
      changeSetId: record.changeSetId,
      revision: 1,
      planHash: record.planHash,
      timestamp: Date.now(),
    });
    this.changeSets.set(record.changeSetId, record);
    this.emit({ changeSetId: record.changeSetId, type: "CHANGESET_STATUS" });
    return toBundle(record);
  }

  reconcile(
    changeSetId: string,
    stepKey: string,
    decision: ReconcileDecision,
  ): void {
    const record = this.getRecord(changeSetId);
    const step = record.steps.find((candidate) => candidate.stepKey === stepKey);
    if (!step) {
      throw new Error(`Step "${stepKey}" was not found.`);
    }
    if (decision === "CONFIRM_ALREADY_APPLIED") {
      step.status = "SUCCEEDED";
      step.reconciliationStatus = "CONFIRMED_APPLIED";
    } else if (decision === "CONFIRM_NOT_APPLIED") {
      step.status = "STAGED";
      step.reconciliationStatus = "CONFIRMED_NOT_APPLIED";
    } else if (decision === "SKIP_STEP") {
      step.status = "SKIPPED";
      step.reconciliationStatus = "SKIPPED";
    } else {
      step.reconciliationStatus = "PENDING_RECONCILE";
    }
    record.updatedAt = Date.now();
    this.appendAudit(record, "STEP_RECONCILED", { stepKey, decision });
    this.emit({ changeSetId, stepKey, type: "STEP_STATUS" });
  }

  private spawnRecoveryPr(parent: SandboxChangeSet): void {
    if (parent.recoveryPr) {
      const existing = this.changeSets.get(parent.recoveryPr.changeSetId);
      if (existing) return;
    }
    const failedKey = parent.simulatedFailureStepKey;
    const failedStep = parent.steps.find((step) => step.stepKey === failedKey);
    if (!failedStep) return;

    const recoveryChangeSetId = `${parent.changeSetId}_recovery`;
    const recoveryStep: SandboxStep = {
      ...cloneJson(failedStep),
      orderIndex: 1,
      dependsOnStepKeys: [],
      status: "AMBIGUOUS",
      reconciliationStatus: "PENDING_RECONCILE",
    };
    const plan = buildPlan(
      {
        changeSetId: recoveryChangeSetId,
        orgId: parent.orgId,
        targetEnvironment: parent.targetEnvironment,
      },
      [recoveryStep],
      1,
    );
    const sentryEventId =
      failedStep.sentryEventId ?? `sentry-sandbox-${failedStep.stepKey}`;
    const record: SandboxChangeSet = {
      changeSetId: recoveryChangeSetId,
      orgId: parent.orgId,
      kind: "RECOVERY",
      title: `Recovery: ${failedStep.stepKey} failed while committing "${parent.title}"`,
      status: "PARTIAL_FAILED",
      revision: 1,
      planHash: plan.planHash,
      targetEnvironment: parent.targetEnvironment,
      agentId: parent.agentId,
      sessionId: parent.sessionId,
      highestTier: plan.highestTier,
      estimatedCostUsd: plan.estimatedCostUsd,
      createdAt: Date.now(),
      updatedAt: Date.now(),
      parentChangeSetId: parent.changeSetId,
      simulatedDrift: false,
      simulatedFailureStepKey: null,
      steps: [recoveryStep],
      conflicts: [],
      audit: createSeedAuditLedger(
        recoveryChangeSetId,
        plan.planHash,
        Date.now(),
      ),
      sentEmails: [],
      duplicateEmails: 0,
    };
    record.audit = appendSignedAuditEntry(record.audit, {
      eventType: "RECOVERY_PR_CREATED",
      payload: {
        parentChangeSetId: parent.changeSetId,
        failedStepKey: failedStep.stepKey,
        sentryEventId,
      },
      changeSetId: recoveryChangeSetId,
      revision: 1,
      planHash: plan.planHash,
      timestamp: Date.now(),
    });
    parent.recoveryPr = {
      changeSetId: recoveryChangeSetId,
      title: record.title,
      failedStepKey: failedStep.stepKey,
      sentryEventId,
    };
    this.changeSets.set(recoveryChangeSetId, record);
  }

  private syncAfterValues(
    step: SandboxStep,
    patch: Record<string, unknown>,
  ): void {
    const after = step.after;
    if (typeof after === "object" && after !== null && !Array.isArray(after)) {
      const record = after as Record<string, unknown>;
      for (const [key, value] of Object.entries(patch)) {
        if (Object.prototype.hasOwnProperty.call(record, key)) {
          record[key] = value;
        }
      }
    }
    for (const [key, value] of Object.entries(patch)) {
      const entry = step.diff.find(
        (candidate) =>
          candidate.path === key || candidate.path.endsWith(`.${key}`),
      );
      if (entry) {
        entry.after = value;
        entry.kind = entry.before === undefined ? "added" : "modified";
      }
    }
  }

  private buildSentEmails(
    record: SandboxChangeSet,
    simulation: DoubleBillingSimulation,
  ): SentEmail[] {
    const liveId = DOUBLE_BILLING_REFUND_LIVE_ID;
    const emailSteps = record.steps.filter((step) => step.connector === "email");
    const emails: SentEmail[] = [];
    for (const step of emailSteps) {
      if (step.omitted || step.status !== "SUCCEEDED") continue;
      const to = typeof step.args.to === "string" ? step.args.to : "";
      const subject =
        typeof step.args.subject === "string" ? step.args.subject : "";
      const rawBody = typeof step.args.body === "string" ? step.args.body : "";
      if (!to) continue;
      emails.push({
        to,
        subject,
        body: rawBody
          .replaceAll("{{step_3.id}}", liveId)
          .replaceAll("{{step_3}}", liveId),
      });
    }
    // With an email step in the plan, its own status decides: a left-out or
    // skipped email is never sent.
    return emailSteps.length > 0 ? emails : simulation.sentEmails;
  }

  private appendAudit(
    record: SandboxChangeSet,
    eventType: string,
    payload: unknown,
  ): void {
    record.audit = appendSignedAuditEntry(record.audit, {
      eventType,
      payload,
      changeSetId: record.changeSetId,
      revision: record.revision,
      planHash: record.planHash,
      timestamp: Date.now(),
    });
  }

  private emit(event: SiktoRealtimeEvent): void {
    this.version += 1;
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  getVersion(): number {
    return this.version;
  }
}

export const sandboxStore = new SandboxStore();

/** `SiktoTransport` implementation backed by the deterministic sandbox store. */
export class SandboxTransport implements SiktoTransport {
  constructor(private readonly store: SandboxStore = sandboxStore) {}

  async listChangeSets(filter?: ChangeSetFilter): Promise<PrInboxItem[]> {
    return this.store.list(filter);
  }

  async getChangeSet(changeSetId: string): Promise<ChangeSetBundle> {
    return this.store.get(changeSetId);
  }

  listSync(filter?: ChangeSetFilter): PrInboxItem[] {
    return this.store.list(filter);
  }

  getSync(changeSetId: string): ChangeSetBundle {
    return this.store.get(changeSetId);
  }

  addAudit(changeSetId: string, eventType: string, payload: unknown): void {
    const record = this.store.getRecord(changeSetId);
    record.audit = appendSignedAuditEntry(record.audit, {
      eventType,
      payload,
      changeSetId: record.changeSetId,
      revision: record.revision,
      planHash: record.planHash,
      timestamp: Date.now(),
    });
    record.updatedAt = Date.now();
  }

  getVersion(): number {
    return this.store.getVersion();
  }

  async updateStepArgs(
    changeSetId: string,
    stepKey: string,
    patch: StepArgsPatch,
  ): Promise<StepRevision> {
    return this.store.updateStep(changeSetId, stepKey, patch);
  }

  async resolveConflict(
    changeSetId: string,
    stepKey: string,
    resolution: ConflictResolution,
  ): Promise<void> {
    this.store.resolveConflict(changeSetId, stepKey, resolution);
  }

  async reconcileStep(
    changeSetId: string,
    stepKey: string,
    decision: ReconcileDecision,
  ): Promise<void> {
    this.store.reconcile(changeSetId, stepKey, decision);
  }

  async approveAndLock(
    changeSetId: string,
    expectedPlanHash: string,
    options: { sentryEventId?: string } = {},
  ): Promise<void> {
    await this.store.approveAndLock(changeSetId, expectedPlanHash, options);
  }

  toggleDrift(changeSetId: string, simulatedDrift: boolean): void {
    this.store.toggleDrift(changeSetId, simulatedDrift);
  }

  toggleFailure(changeSetId: string, stepKey: string | null): void {
    this.store.toggleFailure(changeSetId, stepKey);
  }

  materializeRevert(changeSetId: string): ChangeSetBundle {
    return this.store.materializeRevert(changeSetId);
  }

  getRecord(changeSetId: string): SandboxChangeSet {
    return this.store.getRecord(changeSetId);
  }

  subscribe(listener: (event: SiktoRealtimeEvent) => void): () => void {
    return this.store.subscribe(listener);
  }
}

export const sandboxTransport = new SandboxTransport();
