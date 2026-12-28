/**
 * `ConvexTransport` — the `@sikto/ui` bridge to the live Convex backend.
 *
 * Reads are reactive: `useConvexSiktoData` subscribes to `changeSets:getBundle`
 * and `changeSets:listBySession` with `useQuery`, so the PR inbox, DAG, audit
 * ledger, and conflict modal update from the Convex websocket without polling.
 *
 * Writes use the mutations that already exist on `main` (`editStepInline`,
 * `toggleOmitStep`, `toggleSimulatedDrift`, `setSimulatedFailureStep`). The
 * commit/recovery/revert mutations land with PR #27/#7; until they are merged,
 * `useConvexSiktoData` falls back to `SandboxTransport` for those actions so
 * the demo never dead-ends.
 */

import { useConvex, useQuery } from "convex/react";
import { makeFunctionReference } from "convex/server";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";

import type {
  ApprovalEvent,
  AuditLedgerEntry,
  ChangeSetBundle,
  ChangeSetFilter,
  ChangeSetKind,
  ChangeSetStatus,
  ConflictResolution,
  ConflictRow,
  DagStep,
  PrInboxItem,
  ReadSnapshot,
  ReconcileDecision,
  ReversibilityTier,
  SemanticDiffEntry,
  SiktoTransport,
  SiktoRealtimeEvent,
  StepArgsPatch,
  StepRevision,
  StepStatus,
  TargetEnvironment,
} from "@sikto/ui";
import { omitStepOrder } from "@sikto/ui";

import { sandboxStore, sandboxTransport } from "./sandbox-store";
import type { SandboxChangeSet, SandboxStep } from "./sandbox-store";

const DEMO_ORG_ID = "demo-org";

interface ConvexChangeSetDoc {
  _id: string;
  orgId: string;
  kind: ChangeSetKind;
  targetEnvironment: TargetEnvironment;
  title: string;
  agentId: string;
  sessionId: string;
  status: ChangeSetStatus;
  revision: number;
  planHash: string;
  estimatedCostUsd?: number;
  highestTier: ReversibilityTier;
  simulatedDrift?: boolean;
  simulatedFailureStepKey?: string;
  parentChangeSetId?: string;
  conflictJson?: string;
  createdAt: number;
}

interface ConvexStepDoc {
  stepKey: string;
  orderIndex: number;
  connector: string;
  manifestVersion: string;
  action: string;
  reversibilityTier: ReversibilityTier;
  symbolicHandle: string;
  argsJson: string;
  semanticDiffJson: string;
  dependsOnStepKeys: string[];
  omitted: boolean;
  status: StepStatus;
  productionResourceId?: string;
  hedraJobId?: string;
  hedraJobStatus?: string;
  outputUrl?: string;
  outputContentType?: string;
  errorSummary?: string;
  sentryEventId?: string;
}

interface ConvexAuditDoc {
  eventType: string;
  payloadHash: string;
  prevEntryHash: string;
  entryHash: string;
  timestamp: number;
}

interface ConvexReadSnapshotDoc {
  connector: string;
  resourceType: string;
  resourceId: string;
  watchedFields: string[];
  watchedValuesJson: string;
  fieldHash: string;
  etagOrUpdatedAt?: string;
  capturedAt: number;
}

interface ConvexApprovalDoc {
  orgId?: string;
  changeSetId?: string;
  revision: number;
  planHash: string;
  actorId: string;
  actorRole: string;
  decision: "APPROVE" | "REJECT" | "EDIT";
  channel?: string;
  signature?: string;
  jti?: string;
  issuedAt?: number;
  expiresAt?: number;
  createdAt?: number;
}

interface ConvexBundleDoc {
  changeSet: ConvexChangeSetDoc;
  steps: ConvexStepDoc[];
  auditEntries: ConvexAuditDoc[];
  readSnapshots?: ConvexReadSnapshotDoc[];
  approvals?: ConvexApprovalDoc[];
}

type ListArgs = {
  sessionId: string;
  orgId?: string;
  demoSessionId?: string;
};

type BundleArgs = {
  changeSetId: string;
  orgId?: string;
  demoSessionId?: string;
};

const listBySessionRef = makeFunctionReference<
  "query",
  ListArgs,
  ConvexChangeSetDoc[]
>("changeSets:listBySession");

const getBundleRef = makeFunctionReference<
  "query",
  BundleArgs,
  ConvexBundleDoc | null
>("changeSets:getBundle");

const editStepInlineRef = makeFunctionReference<
  "mutation",
  {
    changeSetId: string;
    stepKey: string;
    argsJson?: string;
    semanticDiffJson?: string;
    channel?: "web_ui";
    demoSessionId?: string;
  },
  StepRevision
>("changeSets:editStepInline");

const toggleOmitStepRef = makeFunctionReference<
  "mutation",
  {
    changeSetId: string;
    stepKey: string;
    omitted?: boolean;
    channel?: "web_ui";
    demoSessionId?: string;
  },
  StepRevision
>("changeSets:toggleOmitStep");

const toggleSimulatedDriftRef = makeFunctionReference<
  "mutation",
  { changeSetId: string; simulatedDrift?: boolean; demoSessionId?: string },
  unknown
>("changeSets:toggleSimulatedDrift");

const setSimulatedFailureStepRef = makeFunctionReference<
  "mutation",
  { changeSetId: string; stepKey?: string | null; demoSessionId?: string },
  unknown
>("changeSets:setSimulatedFailureStep");

const approveAndLockRef = makeFunctionReference<
  "mutation",
  {
    changeSetId: string;
    expectedPlanHash: string;
    channel?: "web_ui";
    demoSessionId?: string;
  },
  unknown
>("commitDagState:approveAndLock");

const seedScenarioRef = makeFunctionReference<
  "mutation",
  { demoSessionId: string; scenario: "double-billing" },
  { changeSetId: string }
>("sandbox:seedScenario");

const resolveConflictRef = makeFunctionReference<
  "mutation",
  {
    changeSetId: string;
    resolution: "DROP_STEP" | "RERUN_AGENT";
    stepKey?: string;
    demoSessionId?: string;
  },
  unknown
>("changeSets:resolveConflict");

const reconcileStepRef = makeFunctionReference<
  "mutation",
  {
    changeSetId: string;
    stepKey: string;
    action:
      | "RUN_RECONCILE_CHECK"
      | "CONFIRM_ALREADY_APPLIED"
      | "CONFIRM_NOT_APPLIED_RETRY"
      | "SKIP_STEP";
    demoSessionId?: string;
  },
  unknown
>("recovery:reconcileStep");

const synthesizeRevertPrRef = makeFunctionReference<
  "mutation",
  { changeSetId: string; demoSessionId?: string },
  { revertChangeSetId: string }
>("recovery:synthesizeRevertPr");

/** UI decision to `recovery:reconcileStep` action. */
const RECONCILE_ACTION = {
  RECONCILE_CHECK: "RUN_RECONCILE_CHECK",
  CONFIRM_ALREADY_APPLIED: "CONFIRM_ALREADY_APPLIED",
  CONFIRM_NOT_APPLIED: "CONFIRM_NOT_APPLIED_RETRY",
  SKIP_STEP: "SKIP_STEP",
} as const satisfies Record<ReconcileDecision, string>;

function parseJson<T>(text: string | undefined, fallback: T): T {
  if (!text) return fallback;
  try {
    return JSON.parse(text) as T;
  } catch {
    return fallback;
  }
}

function toInboxItem(
  doc: ConvexChangeSetDoc,
  stepCount?: number,
): PrInboxItem {
  return {
    changeSetId: doc._id,
    title: doc.title,
    kind: doc.kind,
    status: doc.status,
    revision: doc.revision,
    planHash: doc.planHash,
    targetEnvironment: doc.targetEnvironment,
    agentId: doc.agentId,
    highestTier: doc.highestTier,
    ...(doc.estimatedCostUsd !== undefined
      ? { estimatedCostUsd: doc.estimatedCostUsd }
      : {}),
    createdAt: doc.createdAt,
    ...(stepCount !== undefined ? { stepCount } : {}),
    ...(doc.parentChangeSetId
      ? { parentChangeSetId: doc.parentChangeSetId }
      : {}),
  };
}

function toDagStep(step: ConvexStepDoc): DagStep {
  const diff = readStepDiff(step);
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
    args: parseJson<Record<string, unknown>>(step.argsJson, {}),
    diff,
    omitted: step.omitted,
  };
}

/**
 * Convex stores a step's diff as field entries or, for steps without them
 * (Revert PRs), as `{ summary }`.
 */
function readStepDiff(step: ConvexStepDoc): SemanticDiffEntry[] {
  const stored = parseJson<SemanticDiffEntry[] | { summary?: unknown } | null>(
    step.semanticDiffJson,
    null,
  );
  if (Array.isArray(stored)) return stored;
  return typeof stored?.summary === "string"
    ? [{ path: "summary", after: stored.summary }]
    : [];
}

function toDiff(step: ConvexStepDoc): SemanticDiffEntry[] {
  return readStepDiff(step).map(
    (entry) => ({ ...entry, path: `${step.stepKey}.${entry.path}` }),
  );
}

/**
 * Recompute a step's stored diff after an inline edit. Convex stores the diff
 * alongside the step, so an edit that only updates `argsJson` would leave the
 * semantic diff viewer showing the pre-edit values.
 */
function withEditedArgsInDiff(
  semanticDiffJson: string,
  args: Record<string, unknown>,
): string | undefined {
  const stored = parseJson<SemanticDiffEntry[] | { summary?: unknown } | null>(
    semanticDiffJson,
    null,
  );
  if (!Array.isArray(stored)) return undefined;
  let changed = false;
  const entries = stored.map((entry) => {
    if (!Object.prototype.hasOwnProperty.call(args, entry.path)) return entry;
    changed = true;
    return { ...entry, after: args[entry.path] };
  });
  return changed ? JSON.stringify(entries) : undefined;
}

function toConflictRows(doc: ConvexChangeSetDoc): ConflictRow[] {
  const parsed = parseJson<{
    entries?: Array<{
      stepKey?: string | null;
      field: string;
      snapshotValue?: unknown;
      productionValue?: unknown;
      plannedValue?: unknown;
    }>;
  }>(doc.conflictJson, {});
  return (parsed.entries ?? []).map((entry) => ({
    ...(entry.stepKey ? { stepKey: entry.stepKey } : {}),
    field: entry.field,
    snapshotAgentValue: String(entry.snapshotValue ?? "∅"),
    productionValue: String(entry.productionValue ?? "∅"),
    agentPlanValue: String(entry.plannedValue ?? "∅"),
    drifted: true,
  }));
}

function toReadSnapshot(snapshot: ConvexReadSnapshotDoc): ReadSnapshot {
  return {
    connector: snapshot.connector,
    resourceType: snapshot.resourceType,
    resourceId: snapshot.resourceId,
    watchedFields: [...snapshot.watchedFields],
    watchedValuesJson: snapshot.watchedValuesJson,
    fieldHash: snapshot.fieldHash,
    ...(snapshot.etagOrUpdatedAt !== undefined
      ? { etagOrUpdatedAt: snapshot.etagOrUpdatedAt }
      : {}),
    capturedAt: snapshot.capturedAt,
  };
}

function toApprovalEvent(approval: ConvexApprovalDoc): ApprovalEvent {
  return {
    ...(approval.orgId !== undefined ? { orgId: approval.orgId } : {}),
    ...(approval.changeSetId !== undefined
      ? { changeSetId: approval.changeSetId }
      : {}),
    revision: approval.revision,
    planHash: approval.planHash,
    actorId: approval.actorId,
    actorRole: approval.actorRole,
    decision: approval.decision,
    ...(approval.channel !== undefined ? { channel: approval.channel } : {}),
    ...(approval.signature !== undefined
      ? { signature: approval.signature }
      : {}),
    ...(approval.jti !== undefined ? { jti: approval.jti } : {}),
    ...(approval.issuedAt !== undefined ? { issuedAt: approval.issuedAt } : {}),
    ...(approval.expiresAt !== undefined
      ? { expiresAt: approval.expiresAt }
      : {}),
    ...(approval.createdAt !== undefined
      ? { createdAt: approval.createdAt }
      : {}),
  };
}

function toBundle(bundle: ConvexBundleDoc): ChangeSetBundle {
  return {
    changeSet: {
      ...toInboxItem(bundle.changeSet),
      stepCount: bundle.steps.length,
    },
    steps: bundle.steps.map(toDagStep),
    diff: bundle.steps.flatMap(toDiff),
    audit: bundle.auditEntries.map(
      (entry): AuditLedgerEntry => ({
        eventType: entry.eventType,
        payloadHash: entry.payloadHash,
        prevEntryHash: entry.prevEntryHash,
        entryHash: entry.entryHash,
        timestamp: entry.timestamp,
      }),
    ),
    conflicts: toConflictRows(bundle.changeSet),
    // F3: snapshots and approvals must reach the screen, not be dropped here.
    readSnapshots: (bundle.readSnapshots ?? []).map(toReadSnapshot),
    approvals: (bundle.approvals ?? []).map(toApprovalEvent),
  };
}

function toSandboxStep(step: ConvexStepDoc): SandboxStep {
  return {
    ...toDagStep(step),
    args: parseJson<Record<string, unknown>>(step.argsJson, {}),
    before: {},
    after: {},
    diff: readStepDiff(step),
    manifestVersion: step.manifestVersion,
    omitted: step.omitted,
  };
}

/**
 * Mirror a Convex bundle into the deterministic sandbox shape. Only used when
 * the deployment has no commit engine; see `ConvexTransport.approveAndLock`.
 */
function toSandboxRecord(bundle: ConvexBundleDoc): SandboxChangeSet {
  const changeSet = bundle.changeSet;
  return {
    changeSetId: changeSet._id,
    orgId: changeSet.orgId,
    kind: changeSet.kind,
    title: changeSet.title,
    status: changeSet.status,
    revision: changeSet.revision,
    planHash: changeSet.planHash,
    targetEnvironment: changeSet.targetEnvironment,
    agentId: changeSet.agentId,
    sessionId: changeSet.sessionId,
    highestTier: changeSet.highestTier,
    ...(changeSet.estimatedCostUsd !== undefined
      ? { estimatedCostUsd: changeSet.estimatedCostUsd }
      : {}),
    createdAt: changeSet.createdAt,
    updatedAt: changeSet.createdAt,
    ...(changeSet.parentChangeSetId
      ? { parentChangeSetId: changeSet.parentChangeSetId }
      : {}),
    simulatedDrift: changeSet.simulatedDrift ?? false,
    simulatedFailureStepKey: changeSet.simulatedFailureStepKey ?? null,
    steps: bundle.steps.map(toSandboxStep),
    conflicts: toConflictRows(changeSet),
    audit: bundle.auditEntries.map((entry) => ({ ...entry })),
    sentEmails: [],
    duplicateEmails: 0,
  };
}

export interface ConvexTransportRuntime {
  list: ConvexChangeSetDoc[] | undefined;
  bundle: ConvexBundleDoc | null | undefined;
  /** Step counts resolved for listed change sets (selected bundle wins). */
  stepCounts?: Record<string, number>;
  fetchStepCount?: (changeSetId: string) => Promise<number | undefined>;
  invokeQuery?: <Args extends Record<string, unknown>>(
    ref: Parameters<ReturnType<typeof useConvex>["query"]>[0],
    args: Args,
  ) => Promise<unknown>;
  invokeMutation: <Args extends Record<string, unknown>>(
    ref: Parameters<ReturnType<typeof useConvex>["mutation"]>[0],
    args: Args,
  ) => Promise<unknown>;
}

/**
 * Pure transport class over the reactive Convex snapshots. The hook below
 * constructs one per render, so components always see the latest `useQuery`
 * result while actions still go through Convex mutations.
 */
export class ConvexTransport implements SiktoTransport {
  constructor(
    private readonly runtime: ConvexTransportRuntime,
    private readonly listArgs: ListArgs,
  ) {}

  async listChangeSets(filter: ChangeSetFilter = {}): Promise<PrInboxItem[]> {
    const docs = (this.runtime.list ?? []).filter(
      (doc) =>
        (!filter.status || filter.status.includes(doc.status)) &&
        (!filter.kind || filter.kind.includes(doc.kind)) &&
        (!filter.sessionId || filter.sessionId === doc.sessionId),
    );
    const counts = { ...(this.runtime.stepCounts ?? {}) };
    if (this.runtime.bundle) {
      counts[this.runtime.bundle.changeSet._id] = this.runtime.bundle.steps.length;
    }
    const fetcher = this.runtime.fetchStepCount;
    if (fetcher) {
      await Promise.all(
        docs.map(async (doc) => {
          if (counts[doc._id] !== undefined) return;
          try {
            const count = await fetcher(doc._id);
            if (count !== undefined) counts[doc._id] = count;
          } catch {
            // ponytail: a missing bundle must not blank the whole inbox.
          }
        }),
      );
    }
    return docs.map((doc) => toInboxItem(doc, counts[doc._id]));
  }

  /**
   * Seed this visitor's sandbox session with a scenario and return the new
   * change set id. `sandbox:seedScenario` is the public Sandbox Mode entry
   * point; every later edit/approve/commit goes through Convex mutations too.
   */
  async seedScenario(
    demoSessionId: string,
    scenario: "double-billing" | "hedra-campaign" = "double-billing",
  ): Promise<string> {
    const result = await this.runtime.invokeMutation(seedScenarioRef, {
      demoSessionId,
      scenario,
    });
    return (result as { changeSetId: string }).changeSetId;
  }

  async getChangeSet(changeSetId: string): Promise<ChangeSetBundle> {
    const bundle = this.runtime.bundle;
    if (!bundle || bundle.changeSet._id !== changeSetId) {
      throw new Error(
        `Change set "${changeSetId}" is not loaded by the Convex subscription yet.`,
      );
    }
    return toBundle(bundle);
  }

  async updateStepArgs(
    changeSetId: string,
    stepKey: string,
    patch: StepArgsPatch,
  ): Promise<StepRevision> {
    if (sandboxStore.has(changeSetId)) {
      return sandboxTransport.updateStepArgs(changeSetId, stepKey, patch);
    }
    if (patch.omitted !== undefined) {
      // F4: Convex refuses to leave out a step that other steps wait for.
      // Omit the waiting steps first (leaves first), then the chosen step.
      if (patch.omitted) {
        const order = omitStepOrder(this.runtime.bundle?.steps ?? [], stepKey);
        for (const candidate of order) {
          if (candidate === stepKey) continue;
          const waiting = this.runtime.bundle?.steps.find(
            (entry) => entry.stepKey === candidate,
          );
          if (waiting?.omitted) continue;
          await this.runtime.invokeMutation(toggleOmitStepRef, {
            changeSetId,
            stepKey: candidate,
            omitted: true,
            channel: "web_ui",
            demoSessionId: this.listArgs.demoSessionId,
          });
        }
      }
      const result = await this.runtime.invokeMutation(toggleOmitStepRef, {
        changeSetId,
        stepKey,
        omitted: patch.omitted,
        channel: "web_ui",
        demoSessionId: this.listArgs.demoSessionId,
      });
      return result as StepRevision;
    }
    const step = this.runtime.bundle?.steps.find(
      (candidate) => candidate.stepKey === stepKey,
    );
    const args = {
      ...(step ? parseJson<Record<string, unknown>>(step.argsJson, {}) : {}),
      ...(patch.args ?? {}),
    };
    const semanticDiffJson = step
      ? withEditedArgsInDiff(step.semanticDiffJson, args)
      : undefined;
    const result = await this.runtime.invokeMutation(editStepInlineRef, {
      changeSetId,
      stepKey,
      argsJson: JSON.stringify(args),
      ...(semanticDiffJson ? { semanticDiffJson } : {}),
      channel: "web_ui",
      demoSessionId: this.listArgs.demoSessionId,
    });
    return result as StepRevision;
  }

  /**
   * Ensure the sandbox store knows this Convex change set before a fallback
   * action runs. Without the mirror the sandbox would reject the Convex `_id`.
   */
  private ensureMirror(changeSetId: string): void {
    if (sandboxStore.has(changeSetId)) return;
    const bundle = this.runtime.bundle;
    if (bundle && bundle.changeSet._id === changeSetId) {
      sandboxStore.adopt(toSandboxRecord(bundle));
    }
  }

  async resolveConflict(
    changeSetId: string,
    stepKey: string,
    resolution: ConflictResolution,
  ): Promise<void> {
    if (sandboxStore.has(changeSetId)) {
      await sandboxTransport.resolveConflict(changeSetId, stepKey, resolution);
      return;
    }
    if (resolution === "FORCE_APPLY") {
      throw new Error("Force Apply is not available in Sandbox Mode.");
    }
    await this.runtime.invokeMutation(resolveConflictRef, {
      changeSetId,
      resolution,
      ...(resolution === "DROP_STEP" ? { stepKey } : {}),
      demoSessionId: this.listArgs.demoSessionId,
    });
  }

  async reconcileStep(
    changeSetId: string,
    stepKey: string,
    decision: ReconcileDecision,
  ): Promise<void> {
    if (sandboxStore.has(changeSetId)) {
      await sandboxTransport.reconcileStep(changeSetId, stepKey, decision);
      return;
    }
    await this.runtime.invokeMutation(reconcileStepRef, {
      changeSetId,
      stepKey,
      action: RECONCILE_ACTION[decision],
      demoSessionId: this.listArgs.demoSessionId,
    });
  }

  async approveAndLock(
    changeSetId: string,
    expectedPlanHash: string,
    options: { sentryEventId?: string } = {},
  ): Promise<void> {
    try {
      await this.runtime.invokeMutation(approveAndLockRef, {
        changeSetId,
        expectedPlanHash,
        channel: "web_ui",
        demoSessionId: this.listArgs.demoSessionId,
      });
    } catch (error) {
      // A deployment without the commit engine: run the deterministic commit
      // locally so the inbox still shows the conflict/failure/revert flows.
      const message = error instanceof Error ? error.message : String(error);
      if (/not found|Could not find public function/i.test(message)) {
        this.ensureMirror(changeSetId);
        await sandboxTransport.approveAndLock(
          changeSetId,
          expectedPlanHash,
          options,
        );
        return;
      }
      throw error;
    }
  }

  async toggleDrift(changeSetId: string, simulatedDrift: boolean): Promise<void> {
    if (sandboxStore.has(changeSetId)) {
      sandboxStore.toggleDrift(changeSetId, simulatedDrift);
      return;
    }
    await this.runtime.invokeMutation(toggleSimulatedDriftRef, {
      changeSetId,
      simulatedDrift,
      demoSessionId: this.listArgs.demoSessionId,
    });
  }

  async toggleFailure(changeSetId: string, stepKey: string | null): Promise<void> {
    if (sandboxStore.has(changeSetId)) {
      sandboxStore.toggleFailure(changeSetId, stepKey);
      return;
    }
    await this.runtime.invokeMutation(setSimulatedFailureStepRef, {
      changeSetId,
      stepKey,
      demoSessionId: this.listArgs.demoSessionId,
    });
  }

  /** Stage a Revert PR and return its change set id. */
  async createRevertPr(changeSetId: string): Promise<string> {
    if (sandboxStore.has(changeSetId)) {
      return this.materializeRevert(changeSetId).changeSet.changeSetId;
    }
    const result = await this.runtime.invokeMutation(synthesizeRevertPrRef, {
      changeSetId,
      demoSessionId: this.listArgs.demoSessionId,
    });
    return (result as { revertChangeSetId: string }).revertChangeSetId;
  }

  materializeRevert(changeSetId: string): ChangeSetBundle {
    this.ensureMirror(changeSetId);
    return sandboxTransport.materializeRevert(changeSetId);
  }

  subscribe(listener: (event: SiktoRealtimeEvent) => void): () => void {
    // Convex `useQuery` is already reactive; mirror updates still need to
    // re-render the fallback commit/recovery/revert state.
    return sandboxStore.subscribe(listener);
  }
}

export interface RelatedPrs {
  recovery?: {
    changeSetId: string;
    title: string;
    failedStepKey: string;
    /** Empty when no Sentry event was captured. */
    sentryEventId: string;
  };
  revert?: { changeSetId: string; title: string; planHash: string };
}

/** The Recovery and Revert PRs Convex opened for `bundle`, newest first. */
export function findRelatedPrs(
  items: readonly PrInboxItem[],
  bundle: ChangeSetBundle | undefined,
): RelatedPrs {
  if (!bundle) return {};
  const child = (kind: PrInboxItem["kind"]) =>
    items.find(
      (item) =>
        item.kind === kind &&
        item.status !== "REJECTED" &&
        item.parentChangeSetId === bundle.changeSet.changeSetId,
    );
  const recovery = child("RECOVERY");
  const revert = child("REVERT");
  const failed = bundle.steps.find(
    (step) => step.status === "FAILED" || step.status === "AMBIGUOUS",
  );
  return {
    ...(recovery && failed
      ? {
          recovery: {
            changeSetId: recovery.changeSetId,
            title: recovery.title,
            failedStepKey: failed.stepKey,
            sentryEventId: failed.sentryEventId ?? "",
          },
        }
      : {}),
    ...(revert
      ? {
          revert: {
            changeSetId: revert.changeSetId,
            title: revert.title,
            planHash: revert.planHash,
          },
        }
      : {}),
  };
}

export interface ConvexSiktoData {
  transport: ConvexTransport;
  items: PrInboxItem[];
  bundle: ChangeSetBundle | undefined;
  /** Convex parent of the selected Recovery PR: it holds the failed steps. */
  parentBundle: ChangeSetBundle | undefined;
  related: RelatedPrs;
  record: SandboxChangeSet | undefined;
  editorSteps: Array<{
    stepKey: string;
    args: Record<string, unknown>;
    omitted: boolean;
    revision: number;
    planHash: string;
  }>;
  simulatedDrift: boolean;
  simulatedFailureStepKey: string | null;
  loading: boolean;
  error: string | undefined;
}

const subscribeSandbox = (listener: () => void): (() => void) =>
  sandboxStore.subscribe(() => listener());
const getSandboxVersion = (): number => sandboxTransport.getVersion();
const getServerSandboxVersion = (): number => 0;

export interface ResolvedConvexSelection {
  /** Change set id to fetch through `changeSets:getBundle`. */
  bundleChangeSetId: string | undefined;
  /** Change set id rendered from `sandboxStore` (wins over the Convex bundle). */
  mirrorChangeSetId: string | undefined;
}

/**
 * Pick the change set to show for a visitor.
 *
 * A selection that lives in `sandboxStore` (a fallback Revert/Recovery PR, or
 * a mirrored Convex PR) must win even when it is not part of the Convex inbox
 * list: those ids only exist locally. Otherwise the selection falls back to
 * the first item of the visitor's Convex session. Mirror-only ids are never
 * sent to `changeSets:getBundle`.
 */
export function resolveConvexSelection(
  selectedChangeSetId: string | undefined,
  convexChangeSetIds: readonly string[],
): ResolvedConvexSelection {
  if (selectedChangeSetId && sandboxStore.has(selectedChangeSetId)) {
    return {
      bundleChangeSetId: convexChangeSetIds.includes(selectedChangeSetId)
        ? selectedChangeSetId
        : undefined,
      mirrorChangeSetId: selectedChangeSetId,
    };
  }
  const changeSetId =
    selectedChangeSetId && convexChangeSetIds.includes(selectedChangeSetId)
      ? selectedChangeSetId
      : convexChangeSetIds[0];
  return {
    bundleChangeSetId: changeSetId,
    mirrorChangeSetId:
      changeSetId && sandboxStore.has(changeSetId) ? changeSetId : undefined,
  };
}

/**
 * Reactive Convex data + transport for one selected Business PR.
 *
 * Both queries are `useQuery` subscriptions, so the returned items/bundle
 * change as the commit DAG executes. `selectedChangeSetId` may be empty while
 * the inbox is loading; the first change set of the visitor's session is then
 * selected automatically. Both queries are skipped until the visitor's
 * `demoSessionId` is known, so no request can ever leave the browser without
 * the session that scopes it. Once a fallback commit/recovery/revert mirrors
 * the change set into `sandboxStore`, that mirror wins so the local state
 * renders.
 */
export function useConvexSiktoData(
  selectedChangeSetId: string | undefined,
  sessionId: string | undefined,
): ConvexSiktoData {
  const client = useConvex();
  const activeSessionId =
    typeof sessionId === "string" && sessionId.trim().length > 0
      ? sessionId
      : undefined;
  const listArgs = useMemo<ListArgs>(
    () => ({
      sessionId: activeSessionId ?? "",
      orgId: DEMO_ORG_ID,
      ...(activeSessionId ? { demoSessionId: activeSessionId } : {}),
    }),
    [activeSessionId],
  );
  const list = useQuery(listBySessionRef, activeSessionId ? listArgs : "skip") as
    | ConvexChangeSetDoc[]
    | undefined;
  // ponytail: listBySession returns docs without steps, so stepCount for the
  // inbox is resolved by one getBundle query per listed id (memoized in
  // state). Upgrade path: carry a stepCount field on the list query result.
  const [stepCounts, setStepCounts] = useState<Record<string, number>>({});
  const stepCountsRef = useRef(stepCounts);
  stepCountsRef.current = stepCounts;
  const fetchStepCount = useMemo(
    () => async (changeSetId: string) => {
      const cached = stepCountsRef.current[changeSetId];
      if (cached !== undefined) return cached;
      if (!activeSessionId) return undefined;
      const bundleDoc = (await client.query(getBundleRef, {
        changeSetId,
        orgId: DEMO_ORG_ID,
        demoSessionId: activeSessionId,
      })) as ConvexBundleDoc | null;
      if (!bundleDoc) return undefined;
      const count = bundleDoc.steps.length;
      setStepCounts((prev) =>
        prev[changeSetId] === count ? prev : { ...prev, [changeSetId]: count },
      );
      return count;
    },
    [activeSessionId, client],
  );
  const listIdsKey = (list ?? []).map((doc) => doc._id).join(",");
  useEffect(() => {
    if (!list?.length || !activeSessionId) return;
    for (const doc of list) {
      void fetchStepCount(doc._id).catch(() => {
        // Inbox renders without a count until the bundle resolves.
      });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [listIdsKey, activeSessionId, fetchStepCount]);
  const inboxItems = useMemo(
    () => (list ?? []).map((doc) => toInboxItem(doc, stepCounts[doc._id])),
    [list, stepCounts],
  );
  const inboxIds = useMemo(
    () => inboxItems.map((item) => item.changeSetId),
    [inboxItems],
  );
  const sandboxVersion = useSyncExternalStore(
    subscribeSandbox,
    getSandboxVersion,
    getServerSandboxVersion,
  );
  const { bundleChangeSetId, mirrorChangeSetId } = useMemo(
    () => resolveConvexSelection(selectedChangeSetId, inboxIds),
    // `sandboxVersion` changes whenever the mirror store gains an entry.
    [inboxIds, sandboxVersion, selectedChangeSetId],
  );
  const bundle = useQuery(
    getBundleRef,
    activeSessionId && bundleChangeSetId
      ? {
          changeSetId: bundleChangeSetId,
          orgId: DEMO_ORG_ID,
          demoSessionId: activeSessionId,
        }
      : "skip",
  ) as ConvexBundleDoc | null | undefined;

  const parentChangeSetId =
    bundle?.changeSet.kind === "RECOVERY"
      ? bundle.changeSet.parentChangeSetId
      : undefined;
  const parent = useQuery(
    getBundleRef,
    activeSessionId && parentChangeSetId
      ? {
          changeSetId: parentChangeSetId,
          orgId: DEMO_ORG_ID,
          demoSessionId: activeSessionId,
        }
      : "skip",
  ) as ConvexBundleDoc | null | undefined;
  const parentBundle = useMemo(
    () => (parent ? toBundle(parent) : undefined),
    [parent],
  );

  const transport = useMemo(
    () =>
      new ConvexTransport(
        {
          list,
          bundle,
          stepCounts,
          fetchStepCount,
          invokeQuery: (ref, args) =>
            client.query(
              ref as Parameters<typeof client.query>[0],
              args as never,
            ),
          invokeMutation: (ref, args) =>
            client.mutation(
              ref as Parameters<typeof client.mutation>[0],
              args as never,
            ),
        },
        listArgs,
      ),
    [bundle, client, fetchStepCount, list, listArgs, stepCounts],
  );

  const mirrorRecord = mirrorChangeSetId
    ? sandboxTransport.getRecord(mirrorChangeSetId)
    : undefined;

  const items = useMemo(() => {
    if (!mirrorRecord) return inboxItems;
    const known = new Set(inboxItems.map((item) => item.changeSetId));
    const relatedIds = new Set<string>([
      mirrorRecord.changeSetId,
      `${mirrorRecord.changeSetId}_recovery`,
    ]);
    if (mirrorRecord.revertPr) relatedIds.add(mirrorRecord.revertPr.changeSetId);
    const extras = sandboxTransport
      .listSync()
      .filter(
        (item) => relatedIds.has(item.changeSetId) && !known.has(item.changeSetId),
      );
    return extras.length ? [...inboxItems, ...extras] : inboxItems;
  }, [inboxItems, mirrorRecord, sandboxVersion]);

  const mappedBundle = useMemo(() => {
    if (!bundle) return undefined;
    const base = toBundle(bundle);
    const count = stepCounts[bundle.changeSet._id] ?? bundle.steps.length;
    return {
      ...base,
      changeSet: { ...base.changeSet, stepCount: count },
    };
  }, [bundle, stepCounts]);
  const resolvedBundle = mirrorRecord
    ? sandboxTransport.getSync(mirrorRecord.changeSetId)
    : mappedBundle;

  const related = useMemo(
    () => (mirrorRecord ? {} : findRelatedPrs(inboxItems, mappedBundle)),
    [inboxItems, mappedBundle, mirrorRecord],
  );

  const editorSteps = useMemo(() => {
    if (mirrorRecord) {
      return mirrorRecord.steps.map((step) => ({
        stepKey: step.stepKey,
        args: step.args,
        omitted: step.omitted,
        revision: mirrorRecord.revision,
        planHash: mirrorRecord.planHash,
      }));
    }
    return (bundle?.steps ?? []).map((step) => ({
      stepKey: step.stepKey,
      args: parseJson<Record<string, unknown>>(step.argsJson, {}),
      omitted: step.omitted,
      revision: bundle?.changeSet.revision ?? 1,
      planHash: bundle?.changeSet.planHash ?? "",
    }));
  }, [bundle, mirrorRecord, sandboxVersion]);

  return {
    transport,
    items,
    bundle: resolvedBundle,
    parentBundle: mirrorRecord ? undefined : parentBundle,
    related,
    record: mirrorRecord,
    editorSteps,
    simulatedDrift:
      mirrorRecord?.simulatedDrift ?? bundle?.changeSet.simulatedDrift ?? false,
    simulatedFailureStepKey:
      mirrorRecord?.simulatedFailureStepKey ??
      bundle?.changeSet.simulatedFailureStepKey ??
      null,
    loading: list === undefined && !mirrorRecord,
    error: undefined,
  };
}
