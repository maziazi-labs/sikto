/**
 * Zero-native-dependency local storage driver (in-memory + optional JSON
 * file) implementing the Week 1 StorageDriver contract (Dokumentasi 2.4).
 *
 * Only Node built-ins are used (`node:fs/promises`, `node:path`); there is no
 * SQLite, node-gyp, or native addon anywhere in `packages/cli`.
 */

import { promises as fs } from "node:fs";
import path from "node:path";

import {
  AUDIT_GENESIS_HASH,
  buildAuditEntry,
  computeAuditEntryHash,
  computePlanHash,
  orderCommitDag,
} from "@sikto/core";
import {
  diffJson,
  emailManifest,
  evaluateAction,
  githubManifest,
  linearManifest,
  stripeManifest,
  type BlastRadiusEstimate,
  type ConnectorManifest,
  type InverseAction,
  type SemanticDiffEntry,
} from "@sikto/registry";

export type ChangeSetKind = "NORMAL" | "REVERT" | "RECOVERY";
export type ChangeSetStatus =
  | "DRAFTING"
  | "OPEN"
  | "CONFLICT"
  | "APPROVED"
  | "COMMITTING"
  | "MERGED"
  | "PARTIAL_FAILED"
  | "REJECTED";
export type TargetEnvironment = "sandbox" | "staging" | "production";
export type ReversibilityTier =
  | "REVERSIBLE"
  | "NATIVE_DRAFT"
  | "IRREVERSIBLE_OUTBOX";
export type StepStatus =
  | "DRAFTING"
  | "STAGED"
  | "POLICY_CHECKED"
  | "APPROVED"
  | "PRECONDITION_VERIFIED"
  | "DISPATCHING"
  | "SUCCEEDED"
  | "AMBIGUOUS"
  | "FAILED"
  | "SKIPPED";
export type ApprovalDecision = "APPROVE" | "REJECT" | "EDIT";
export type ApprovalChannel =
  | "web_ui"
  | "desktop_local"
  | "desktop_keychain"
  | "slack"
  | "photon_deeplink";

export interface ConflictRowRecord {
  stepKey: string;
  field: string;
  snapshotAgentValue: string;
  productionValue: string;
  agentPlanValue: string;
}

export interface SentEmailRecord {
  to: string;
  subject: string;
  body: string;
}

export interface RevertStepRecord {
  stepKey: string;
  revertsStepKey: string;
  connector: string;
  manifestVersion: string;
  action: string;
  args: Record<string, unknown>;
  reversibilityTier: ReversibilityTier;
  idempotencyStrategy: string;
  dependsOnStepKeys: string[];
  postCommitCasPreconditions: Array<{ field: string; expected: unknown }>;
}

export interface RevertPrRecord {
  kind: "REVERT";
  parentChangeSetId: string;
  changeSetId: string;
  planHash: string;
  title: string;
  steps: RevertStepRecord[];
}

export interface RecoveryPrRecord {
  kind: "RECOVERY";
  parentChangeSetId: string;
  title: string;
  failedStepKey: string;
  sentryIssueUrl: string;
  sentryEventId: string;
}

export interface NewChangeSet {
  orgId: string;
  changeSetId?: string;
  kind?: ChangeSetKind;
  targetEnvironment: TargetEnvironment;
  title: string;
  agentId?: string;
  sessionId?: string;
  status?: ChangeSetStatus;
  revision?: number;
  planHash?: string;
  estimatedCostUsd?: number;
  highestTier?: ReversibilityTier;
  simulatedDrift?: boolean;
  simulatedFailureStepKey?: string | null;
  parentChangeSetId?: string;
  inheritedBindingsJson?: string;
  createdAt?: number;
  conflicts?: ConflictRowRecord[];
}

export interface ChangeSetRecord {
  changeSetId: string;
  orgId: string;
  kind: ChangeSetKind;
  targetEnvironment: TargetEnvironment;
  title: string;
  agentId: string;
  sessionId: string;
  status: ChangeSetStatus;
  revision: number;
  planHash: string;
  executionRunId?: string;
  estimatedCostUsd?: number;
  highestTier: ReversibilityTier;
  simulatedDrift: boolean;
  simulatedFailureStepKey?: string;
  parentChangeSetId?: string;
  inheritedBindingsJson?: string;
  createdAt: number;
  updatedAt: number;
  stepCount: number;
  conflicts?: ConflictRowRecord[];
  revertPr?: RevertPrRecord;
  recoveryPr?: RecoveryPrRecord;
  resolvedHandles?: Record<string, string>;
  sentEmails?: SentEmailRecord[];
  duplicateEmails?: number;
}

export interface StagedStepInput {
  stepKey: string;
  orderIndex?: number;
  connector: string;
  manifestVersion?: string;
  action: string;
  reversibilityTier: ReversibilityTier;
  symbolicHandle?: string;
  argsJson: string;
  beforeSnapshotJson?: string;
  afterSnapshotJson?: string;
  semanticDiffJson?: string;
  dependsOnStepKeys?: string[];
  omitted?: boolean;
  idempotencyKey?: string;
  attemptNonce?: number;
  status?: StepStatus;
  reconciliationStatus?: string;
  dispatchedAt?: number;
  productionResourceId?: string;
  productionOutputJson?: string;
  errorSummary?: string;
  sentryEventId?: string;
  editableFields?: string[];
  lossyWarning?: string;
  blastRadius?: BlastRadiusEstimate;
  inverse?: InverseAction;
  referencesStepKeys?: string[];
  failSafe?: boolean;
  postCommitCasPreconditions?: Array<{ field: string; expected: unknown }>;
}

export interface ChangeSetStepRecord {
  changeSetId: string;
  stepKey: string;
  orderIndex: number;
  connector: string;
  manifestVersion: string;
  action: string;
  reversibilityTier: ReversibilityTier;
  symbolicHandle: string;
  argsJson: string;
  beforeSnapshotJson?: string;
  afterSnapshotJson?: string;
  semanticDiffJson: string;
  dependsOnStepKeys: string[];
  omitted: boolean;
  idempotencyKey: string;
  attemptNonce: number;
  status: StepStatus;
  reconciliationStatus?: string;
  dispatchedAt?: number;
  productionResourceId?: string;
  productionOutputJson?: string;
  errorSummary?: string;
  sentryEventId?: string;
  editableFields?: string[];
  lossyWarning?: string;
  blastRadius?: BlastRadiusEstimate;
  inverse?: InverseAction;
  referencesStepKeys?: string[];
  failSafe?: boolean;
  postCommitCasPreconditions?: Array<{ field: string; expected: unknown }>;
}

export interface ReadSetSnapshotInput {
  connector: string;
  resourceType: string;
  resourceId: string;
  watchedFields: string[];
  watchedValuesJson: string;
  fieldHash: string;
  etagOrUpdatedAt?: string;
  capturedAt?: number;
}

export interface ReadSetSnapshotRecord extends ReadSetSnapshotInput {
  changeSetId: string;
  capturedAt: number;
}

export interface StepStatusUpdate {
  status: StepStatus;
  reconciliationStatus?: string;
  dispatchedAt?: number;
  productionResourceId?: string;
  productionOutputJson?: string;
  errorSummary?: string;
  sentryEventId?: string;
}

export interface ApprovalEvent {
  orgId: string;
  changeSetId: string;
  revision: number;
  planHash: string;
  actorId: string;
  actorRole: string;
  decision: ApprovalDecision;
  channel: ApprovalChannel;
  signature: string;
  jti: string;
  issuedAt: number;
  expiresAt: number;
}

export interface ApprovalEventRecord extends ApprovalEvent {
  createdAt: number;
}

export interface AuditLedgerInput {
  orgId: string;
  changeSetId: string;
  eventType: string;
  payloadHash: string;
  prevEntryHash?: string;
  entryHash?: string;
  timestamp?: number;
}

export interface AuditLedgerRecord {
  orgId: string;
  changeSetId: string;
  eventType: string;
  payloadHash: string;
  prevEntryHash: string;
  entryHash: string;
  timestamp: number;
}

export interface SiktoRealtimeEvent {
  changeSetId: string;
  stepKey?: string;
  type:
    | "STEP_STATUS"
    | "CHANGESET_STATUS"
    | "HANDLE_RESOLVED"
    | "CONFLICT"
    | "AUDIT_APPENDED";
  payload?: Record<string, unknown>;
}

export interface ChangeSetDiffEntry extends SemanticDiffEntry {
  stepKey: string;
}

export interface ChangeSetBundle {
  changeSet: ChangeSetRecord;
  steps: ChangeSetStepRecord[];
  readSetSnapshots: ReadSetSnapshotRecord[];
  approvals: ApprovalEventRecord[];
  audit: AuditLedgerRecord[];
  conflicts: ConflictRowRecord[];
  diff: ChangeSetDiffEntry[];
}

export interface StorageDriver {
  createChangeSet(input: NewChangeSet): Promise<ChangeSetRecord>;
  listChangeSets(filter: {
    orgId: string;
    sessionId?: string;
    status?: ChangeSetStatus;
  }): Promise<ChangeSetRecord[]>;
  getChangeSet(changeSetId: string): Promise<ChangeSetBundle>;
  saveReadSnapshot(
    changeSetId: string,
    snap: ReadSetSnapshotInput,
  ): Promise<void>;
  appendStep(changeSetId: string, step: StagedStepInput): Promise<void>;
  updateStepArgs(
    changeSetId: string,
    stepKey: string,
    patch: { argsJson?: string; omitted?: boolean; actorId: string },
  ): Promise<{ revision: number; planHash: string }>;
  transitionChangeSetStatus(
    changeSetId: string,
    expectedPlanHash: string,
    nextStatus: ChangeSetStatus,
    lockRunId?: string,
  ): Promise<boolean>;
  transitionStepStatus(
    changeSetId: string,
    stepKey: string,
    update: StepStatusUpdate,
  ): Promise<void>;
  recordApproval(event: ApprovalEvent): Promise<void>;
  appendAuditEntry(entry: AuditLedgerInput): Promise<void>;
  subscribe(
    orgId: string,
    onEvent: (ev: SiktoRealtimeEvent) => void,
  ): () => void;
}

export class ChangeSetNotFoundError extends Error {
  constructor(changeSetId: string) {
    super(`Change set "${changeSetId}" was not found.`);
    this.name = "ChangeSetNotFoundError";
  }
}

export class ChangeSetExistsError extends Error {
  constructor(changeSetId: string) {
    super(`Change set "${changeSetId}" already exists.`);
    this.name = "ChangeSetExistsError";
  }
}

export class StepNotFoundError extends Error {
  constructor(changeSetId: string, stepKey: string) {
    super(`Step "${stepKey}" was not found in change set "${changeSetId}".`);
    this.name = "StepNotFoundError";
  }
}

export class StepOmissionError extends Error {
  constructor(stepKey: string, dependents: string[]) {
    super(
      `Step "${stepKey}" cannot be omitted while dependent steps remain active: ${dependents.join(", ")}.`,
    );
    this.name = "StepOmissionError";
  }
}

export class InvalidStepArgsError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidStepArgsError";
  }
}

export interface LocalStorageDriverOptions {
  /** JSON file used for durable persistence; omit for in-memory only. */
  filePath?: string;
  /** Injected clock for deterministic tests. */
  now?: () => number;
}

interface PersistedState {
  formatVersion: 1;
  changeSets: ChangeSetRecord[];
  steps: ChangeSetStepRecord[];
  readSetSnapshots: ReadSetSnapshotRecord[];
  approvalEvents: ApprovalEventRecord[];
  auditLedger: AuditLedgerRecord[];
}

const MANIFESTS_BY_CONNECTOR: Record<string, ConnectorManifest> = {
  stripe: stripeManifest,
  linear: linearManifest,
  github: githubManifest,
  email: emailManifest,
};

function clone<T>(value: T): T {
  return JSON.parse(JSON.stringify(value)) as T;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function parseJsonObject(text: string, label: string): Record<string, unknown> {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new InvalidStepArgsError(`${label} is not valid JSON.`);
  }
  if (!isRecord(parsed)) {
    throw new InvalidStepArgsError(`${label} must be a JSON object.`);
  }
  return parsed;
}

function projectAfter(before: unknown, args: Record<string, unknown>): unknown {
  if (isRecord(before)) return { ...before, ...args };
  return args;
}

function computeSemanticDiff(
  step: Pick<
    ChangeSetStepRecord,
    "connector" | "action" | "beforeSnapshotJson" | "argsJson"
  >
): SemanticDiffEntry[] {
  const args = parseJsonObject(step.argsJson, "argsJson");
  const before =
    step.beforeSnapshotJson === undefined
      ? undefined
      : (JSON.parse(step.beforeSnapshotJson) as unknown);
  const manifest = MANIFESTS_BY_CONNECTOR[step.connector];
  if (!manifest) {
    return diffJson(before, projectAfter(before, args));
  }
  const after = projectAfter(before, args);
  return evaluateAction({
    manifest,
    action: step.action,
    before,
    args,
    after,
  }).diff;
}

function sortSteps(steps: ChangeSetStepRecord[]): ChangeSetStepRecord[] {
  return [...steps].sort(
    (a, b) =>
      a.orderIndex - b.orderIndex || a.stepKey.localeCompare(b.stepKey),
  );
}

function computeChangeSetPlanHash(
  record: Pick<
    ChangeSetRecord,
    "orgId" | "changeSetId" | "revision" | "targetEnvironment"
  >,
  steps: readonly ChangeSetStepRecord[],
  snapshots: readonly ReadSetSnapshotRecord[],
): string {
  const order = orderCommitDag(
    steps.map((step) => ({
      stepKey: step.stepKey,
      dependsOnStepKeys: step.dependsOnStepKeys,
      reversibilityTier: step.reversibilityTier,
      omitted: step.omitted,
    })),
  );
  const byKey = new Map(steps.map((step) => [step.stepKey, step]));
  const activeSteps = order.order.map((stepKey) => byKey.get(stepKey) as ChangeSetStepRecord);
  return computePlanHash({
    orgId: record.orgId,
    changeSetId: record.changeSetId,
    revision: record.revision,
    targetEnvironment: record.targetEnvironment,
    steps: activeSteps.map((step) => ({
      stepKey: step.stepKey,
      connector: step.connector,
      manifestVersion: step.manifestVersion,
      action: step.action,
      args: parseJsonObject(step.argsJson, "argsJson"),
      dependsOnStepKeys: step.dependsOnStepKeys,
      reversibilityTier: step.reversibilityTier,
    })),
    preconditions: snapshots.map((snapshot) => ({
      connector: snapshot.connector,
      resourceType: snapshot.resourceType,
      resourceId: snapshot.resourceId,
      fieldHash: snapshot.fieldHash,
    })),
  });
}

export class LocalStorageDriver implements StorageDriver {
  private readonly filePath?: string;
  private readonly now: () => number;
  private initialized = false;
  private writeChain: Promise<void> = Promise.resolve();
  private writeCounter = 0;

  private readonly changeSets = new Map<string, ChangeSetRecord>();
  private readonly steps: ChangeSetStepRecord[] = [];
  private readonly readSetSnapshots: ReadSetSnapshotRecord[] = [];
  private readonly approvalEvents: ApprovalEventRecord[] = [];
  private readonly auditLedger: AuditLedgerRecord[] = [];
  private readonly listeners = new Set<{
    orgId: string;
    onEvent: (ev: SiktoRealtimeEvent) => void;
  }>();

  constructor(options: LocalStorageDriverOptions = {}) {
    this.filePath = options.filePath;
    this.now = options.now ?? (() => Date.now());
  }

  /** Open a driver and load its JSON file if present. */
  static async open(
    options: LocalStorageDriverOptions = {},
  ): Promise<LocalStorageDriver> {
    const driver = new LocalStorageDriver(options);
    await driver.init();
    return driver;
  }

  async init(): Promise<this> {
    await this.ensureLoaded();
    return this;
  }

  private async ensureLoaded(): Promise<void> {
    if (this.initialized) return;
    this.initialized = true;
    if (!this.filePath) return;
    let raw: string;
    try {
      raw = await fs.readFile(this.filePath, "utf8");
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") return;
      throw error;
    }
    if (raw.trim().length === 0) return;
    let parsed: unknown;
    try {
      parsed = JSON.parse(raw);
    } catch {
      throw new Error(`Local storage file "${this.filePath}" is not valid JSON.`);
    }
    if (!isRecord(parsed)) {
      throw new Error(`Local storage file "${this.filePath}" has an invalid shape.`);
    }
    const state = parsed as unknown as Partial<PersistedState>;
    if (
      !Array.isArray(state.changeSets) ||
      !Array.isArray(state.steps) ||
      !Array.isArray(state.readSetSnapshots) ||
      !Array.isArray(state.approvalEvents) ||
      !Array.isArray(state.auditLedger)
    ) {
      throw new Error(`Local storage file "${this.filePath}" is missing collections.`);
    }
    for (const record of state.changeSets) {
      this.changeSets.set(record.changeSetId, record);
    }
    this.steps.push(...state.steps);
    this.readSetSnapshots.push(...state.readSetSnapshots);
    this.approvalEvents.push(...state.approvalEvents);
    this.auditLedger.push(...state.auditLedger);
  }

  private serialize(): PersistedState {
    return {
      formatVersion: 1,
      changeSets: [...this.changeSets.values()],
      steps: this.steps,
      readSetSnapshots: this.readSetSnapshots,
      approvalEvents: this.approvalEvents,
      auditLedger: this.auditLedger,
    };
  }

  private async persist(): Promise<void> {
    if (!this.filePath) return;
    const contents = JSON.stringify(this.serialize(), null, 2);
    const target = this.filePath;
    const write = this.writeChain.then(async () => {
      await fs.mkdir(path.dirname(target), { recursive: true });
      this.writeCounter += 1;
      const tmp = `${target}.${process.pid}.${this.writeCounter}.tmp`;
      await fs.writeFile(tmp, contents, "utf8");
      await fs.rename(tmp, target);
    });
    this.writeChain = write.catch(() => undefined);
    await write;
  }

  private requireChangeSet(changeSetId: string): ChangeSetRecord {
    const record = this.changeSets.get(changeSetId);
    if (!record) throw new ChangeSetNotFoundError(changeSetId);
    return record;
  }

  private requireStep(changeSetId: string, stepKey: string): ChangeSetStepRecord {
    const step = this.steps.find(
      (candidate) =>
        candidate.changeSetId === changeSetId && candidate.stepKey === stepKey,
    );
    if (!step) throw new StepNotFoundError(changeSetId, stepKey);
    return step;
  }

  private emit(
    changeSetId: string,
    type: SiktoRealtimeEvent["type"],
    payload?: Record<string, unknown>,
    stepKey?: string,
  ): void {
    const orgId = this.changeSets.get(changeSetId)?.orgId;
    if (orgId === undefined) return;
    const event: SiktoRealtimeEvent = {
      changeSetId,
      ...(stepKey !== undefined ? { stepKey } : {}),
      type,
      ...(payload !== undefined ? { payload } : {}),
    };
    for (const listener of [...this.listeners]) {
      if (listener.orgId !== "*" && listener.orgId !== orgId) continue;
      try {
        listener.onEvent(event);
      } catch {
        // A failing subscriber must never break a storage mutation.
      }
    }
  }

  private appendSystemAudit(
    changeSet: ChangeSetRecord,
    eventType: string,
    payload: unknown,
  ): AuditLedgerRecord {
    const previous = [...this.auditLedger]
      .reverse()
      .find((entry) => entry.changeSetId === changeSet.changeSetId);
    const entry = buildAuditEntry({
      ...(previous ? { prevEntryHash: previous.entryHash } : {}),
      eventType,
      payload,
      timestamp: this.now(),
    });
    const record: AuditLedgerRecord = {
      orgId: changeSet.orgId,
      changeSetId: changeSet.changeSetId,
      ...entry,
    };
    this.auditLedger.push(record);
    this.emit(
      changeSet.changeSetId,
      "AUDIT_APPENDED",
      { eventType, entryHash: record.entryHash },
    );
    return record;
  }

  private stepsFor(changeSetId: string): ChangeSetStepRecord[] {
    return sortSteps(
      this.steps.filter((step) => step.changeSetId === changeSetId),
    );
  }

  private snapshotsFor(changeSetId: string): ReadSetSnapshotRecord[] {
    return this.readSetSnapshots.filter(
      (snapshot) => snapshot.changeSetId === changeSetId,
    );
  }

  async createChangeSet(input: NewChangeSet): Promise<ChangeSetRecord> {
    await this.ensureLoaded();
    const changeSetId = input.changeSetId ?? `cs_${this.now().toString(36)}_${this.changeSets.size + 1}`;
    if (this.changeSets.has(changeSetId)) {
      throw new ChangeSetExistsError(changeSetId);
    }
    const now = this.now();
    const record: ChangeSetRecord = {
      changeSetId,
      orgId: input.orgId,
      kind: input.kind ?? "NORMAL",
      targetEnvironment: input.targetEnvironment,
      title: input.title,
      agentId: input.agentId ?? "agent_local",
      sessionId: input.sessionId ?? "local-session",
      status: input.status ?? "DRAFTING",
      revision: input.revision ?? 1,
      planHash: input.planHash ?? "",
      ...(input.estimatedCostUsd !== undefined
        ? { estimatedCostUsd: input.estimatedCostUsd }
        : {}),
      highestTier: input.highestTier ?? "REVERSIBLE",
      simulatedDrift: input.simulatedDrift ?? false,
      ...(input.simulatedFailureStepKey !== undefined &&
      input.simulatedFailureStepKey !== null
        ? { simulatedFailureStepKey: input.simulatedFailureStepKey }
        : {}),
      ...(input.parentChangeSetId !== undefined
        ? { parentChangeSetId: input.parentChangeSetId }
        : {}),
      ...(input.inheritedBindingsJson !== undefined
        ? { inheritedBindingsJson: input.inheritedBindingsJson }
        : {}),
      createdAt: input.createdAt ?? now,
      updatedAt: now,
      stepCount: 0,
      ...(input.conflicts !== undefined ? { conflicts: input.conflicts } : {}),
    };
    if (record.planHash === "") {
      record.planHash = computeChangeSetPlanHash(record, [], []);
    }
    this.changeSets.set(changeSetId, record);
    this.appendSystemAudit(record, "CHANGESET_CREATED", {
      kind: record.kind,
      title: record.title,
      targetEnvironment: record.targetEnvironment,
    });
    this.emit(changeSetId, "CHANGESET_STATUS", {
      status: record.status,
      revision: record.revision,
      planHash: record.planHash,
    });
    await this.persist();
    return clone(record);
  }

  async listChangeSets(filter: {
    orgId: string;
    sessionId?: string;
    status?: ChangeSetStatus;
  }): Promise<ChangeSetRecord[]> {
    await this.ensureLoaded();
    return [...this.changeSets.values()]
      .filter(
        (record) =>
          record.orgId === filter.orgId &&
          (filter.sessionId === undefined ||
            record.sessionId === filter.sessionId) &&
          (filter.status === undefined || record.status === filter.status),
      )
      .sort(
        (a, b) =>
          a.createdAt - b.createdAt ||
          a.changeSetId.localeCompare(b.changeSetId),
      )
      .map((record) => clone(record));
  }

  async getChangeSet(changeSetId: string): Promise<ChangeSetBundle> {
    await this.ensureLoaded();
    const record = this.requireChangeSet(changeSetId);
    const steps = this.stepsFor(changeSetId);
    const diff: ChangeSetDiffEntry[] = [];
    for (const step of steps) {
      if (step.omitted) continue;
      try {
        const entries = JSON.parse(step.semanticDiffJson) as SemanticDiffEntry[];
        if (Array.isArray(entries)) {
          diff.push(
            ...entries.map((entry) => ({
              ...entry,
              path: entry.path,
              stepKey: step.stepKey,
            })),
          );
        }
      } catch {
        // Ignore malformed cached diff entries; the step remains visible.
      }
    }
    return {
      changeSet: clone(record),
      steps: clone(steps),
      readSetSnapshots: clone(this.snapshotsFor(changeSetId)),
      approvals: clone(
        this.approvalEvents.filter(
          (event) => event.changeSetId === changeSetId,
        ),
      ),
      audit: clone(
        this.auditLedger.filter((entry) => entry.changeSetId === changeSetId),
      ),
      conflicts: clone(record.conflicts ?? []),
      diff,
    };
  }

  async saveReadSnapshot(
    changeSetId: string,
    snap: ReadSetSnapshotInput,
  ): Promise<void> {
    await this.ensureLoaded();
    this.requireChangeSet(changeSetId);
    const record: ReadSetSnapshotRecord = {
      changeSetId,
      connector: snap.connector,
      resourceType: snap.resourceType,
      resourceId: snap.resourceId,
      watchedFields: [...snap.watchedFields],
      watchedValuesJson: snap.watchedValuesJson,
      fieldHash: snap.fieldHash,
      ...(snap.etagOrUpdatedAt !== undefined
        ? { etagOrUpdatedAt: snap.etagOrUpdatedAt }
        : {}),
      capturedAt: snap.capturedAt ?? this.now(),
    };
    const index = this.readSetSnapshots.findIndex(
      (existing) =>
        existing.changeSetId === changeSetId &&
        existing.connector === record.connector &&
        existing.resourceType === record.resourceType &&
        existing.resourceId === record.resourceId,
    );
    if (index === -1) this.readSetSnapshots.push(record);
    else this.readSetSnapshots[index] = record;
    await this.persist();
  }

  async appendStep(changeSetId: string, input: StagedStepInput): Promise<void> {
    await this.ensureLoaded();
    const record = this.requireChangeSet(changeSetId);
    if (
      this.steps.some(
        (step) =>
          step.changeSetId === changeSetId && step.stepKey === input.stepKey,
      )
    ) {
      throw new Error(
        `Step "${input.stepKey}" already exists in change set "${changeSetId}".`,
      );
    }
    parseJsonObject(input.argsJson, "argsJson");
    const existingSteps = this.stepsFor(changeSetId);
    const orderIndex =
      input.orderIndex ??
      (existingSteps.length === 0
        ? 1
        : Math.max(...existingSteps.map((step) => step.orderIndex)) + 1);
    const step: ChangeSetStepRecord = {
      changeSetId,
      stepKey: input.stepKey,
      orderIndex,
      connector: input.connector,
      manifestVersion: input.manifestVersion ?? "0.0.0",
      action: input.action,
      reversibilityTier: input.reversibilityTier,
      symbolicHandle: input.symbolicHandle ?? "",
      argsJson: input.argsJson,
      ...(input.beforeSnapshotJson !== undefined
        ? { beforeSnapshotJson: input.beforeSnapshotJson }
        : {}),
      ...(input.afterSnapshotJson !== undefined
        ? { afterSnapshotJson: input.afterSnapshotJson }
        : {}),
      semanticDiffJson:
        input.semanticDiffJson ??
        JSON.stringify(
          computeSemanticDiff({
            connector: input.connector,
            action: input.action,
            beforeSnapshotJson: input.beforeSnapshotJson,
            argsJson: input.argsJson,
          }),
        ),
      dependsOnStepKeys: [...(input.dependsOnStepKeys ?? [])],
      omitted: input.omitted ?? false,
      idempotencyKey:
        input.idempotencyKey ??
        `sikto_${changeSetId}_${input.stepKey}_v${record.revision}_a1`,
      attemptNonce: input.attemptNonce ?? 1,
      status: input.status ?? "STAGED",
      ...(input.reconciliationStatus !== undefined
        ? { reconciliationStatus: input.reconciliationStatus }
        : {}),
      ...(input.dispatchedAt !== undefined
        ? { dispatchedAt: input.dispatchedAt }
        : {}),
      ...(input.productionResourceId !== undefined
        ? { productionResourceId: input.productionResourceId }
        : {}),
      ...(input.productionOutputJson !== undefined
        ? { productionOutputJson: input.productionOutputJson }
        : {}),
      ...(input.errorSummary !== undefined
        ? { errorSummary: input.errorSummary }
        : {}),
      ...(input.sentryEventId !== undefined
        ? { sentryEventId: input.sentryEventId }
        : {}),
      ...(input.editableFields !== undefined
        ? { editableFields: [...input.editableFields] }
        : {}),
      ...(input.lossyWarning !== undefined
        ? { lossyWarning: input.lossyWarning }
        : {}),
      ...(input.blastRadius !== undefined
        ? { blastRadius: clone(input.blastRadius) }
        : {}),
      ...(input.inverse !== undefined ? { inverse: clone(input.inverse) } : {}),
      ...(input.referencesStepKeys !== undefined
        ? { referencesStepKeys: [...input.referencesStepKeys] }
        : {}),
      ...(input.failSafe !== undefined ? { failSafe: input.failSafe } : {}),
      ...(input.postCommitCasPreconditions !== undefined
        ? {
            postCommitCasPreconditions: clone(
              input.postCommitCasPreconditions,
            ),
          }
        : {}),
    };
    this.steps.push(step);
    record.stepCount = existingSteps.length + 1;
    const tierRank = (tier: ReversibilityTier): number =>
      tier === "REVERSIBLE" ? 0 : tier === "NATIVE_DRAFT" ? 1 : 2;
    if (tierRank(step.reversibilityTier) > tierRank(record.highestTier)) {
      record.highestTier = step.reversibilityTier;
    }
    record.estimatedCostUsd =
      Math.round(
        ((record.estimatedCostUsd ?? 0) +
          (step.blastRadius?.estimatedCostUsd ?? 0)) *
          100,
      ) / 100;
    record.updatedAt = this.now();
    record.planHash = computeChangeSetPlanHash(
      record,
      this.stepsFor(changeSetId),
      this.snapshotsFor(changeSetId),
    );
    this.appendSystemAudit(record, "STEP_STAGED", {
      stepKey: step.stepKey,
      action: step.action,
      connector: step.connector,
    });
    this.emit(
      changeSetId,
      "STEP_STATUS",
      { status: step.status, action: step.action, connector: step.connector },
      step.stepKey,
    );
    await this.persist();
  }

  async updateStepArgs(
    changeSetId: string,
    stepKey: string,
    patch: { argsJson?: string; omitted?: boolean; actorId: string },
  ): Promise<{ revision: number; planHash: string }> {
    await this.ensureLoaded();
    const record = this.requireChangeSet(changeSetId);
    const step = this.requireStep(changeSetId, stepKey);
    if (typeof patch.actorId !== "string" || patch.actorId.trim() === "") {
      throw new InvalidStepArgsError("actorId is required for a step edit.");
    }
    const nextOmitted = patch.omitted ?? step.omitted;
    const argsChanged =
      patch.argsJson !== undefined && patch.argsJson !== step.argsJson;
    const omittedChanged = nextOmitted !== step.omitted;

    if (!argsChanged && !omittedChanged) {
      return { revision: record.revision, planHash: record.planHash };
    }

    if (nextOmitted && !step.omitted) {
      const dependents = this.stepsFor(changeSetId)
        .filter(
          (candidate) =>
            candidate.stepKey !== stepKey &&
            !candidate.omitted &&
            candidate.dependsOnStepKeys.includes(stepKey),
        )
        .map((candidate) => candidate.stepKey);
      if (dependents.length > 0) {
        throw new StepOmissionError(stepKey, dependents);
      }
    }

    if (patch.argsJson !== undefined) {
      const parsed = parseJsonObject(patch.argsJson, "argsJson");
      if (typeof parsed.amount === "number" && !Number.isInteger(parsed.amount)) {
        throw new InvalidStepArgsError(
          'Monetary amount "amount" must be integer cents.',
        );
      }
      step.argsJson = patch.argsJson;
      step.semanticDiffJson = JSON.stringify(computeSemanticDiff(step));
      const projectedAfter = projectAfter(
        step.beforeSnapshotJson === undefined
          ? undefined
          : (JSON.parse(step.beforeSnapshotJson) as unknown),
        parsed,
      );
      step.afterSnapshotJson = JSON.stringify(projectedAfter);
    }
    step.omitted = nextOmitted;

    record.revision += 1;
    record.updatedAt = this.now();
    record.planHash = computeChangeSetPlanHash(
      record,
      this.stepsFor(changeSetId),
      this.snapshotsFor(changeSetId),
    );

    const event: ApprovalEventRecord = {
      orgId: record.orgId,
      changeSetId,
      revision: record.revision,
      planHash: record.planHash,
      actorId: patch.actorId,
      actorRole: "sandbox_approver",
      decision: "EDIT",
      channel: "web_ui",
      signature: "",
      jti: `edit_${changeSetId}_${record.revision}`,
      issuedAt: record.updatedAt,
      expiresAt: record.updatedAt,
      createdAt: record.updatedAt,
    };
    this.approvalEvents.push(event);
    this.appendSystemAudit(record, "STEP_EDITED", {
      stepKey,
      actorId: patch.actorId,
      revision: record.revision,
      planHash: record.planHash,
      omitted: step.omitted,
    });
    this.emit(
      changeSetId,
      "STEP_STATUS",
      {
        action: "UPDATED",
        status: step.status,
        revision: record.revision,
        planHash: record.planHash,
      },
      stepKey,
    );
    await this.persist();
    return { revision: record.revision, planHash: record.planHash };
  }

  async transitionChangeSetStatus(
    changeSetId: string,
    expectedPlanHash: string,
    nextStatus: ChangeSetStatus,
    lockRunId?: string,
  ): Promise<boolean> {
    await this.ensureLoaded();
    const record = this.requireChangeSet(changeSetId);
    if (record.planHash !== expectedPlanHash) return false;
    record.status = nextStatus;
    record.updatedAt = this.now();
    if (lockRunId !== undefined) record.executionRunId = lockRunId;
    this.appendSystemAudit(record, "CHANGESET_STATUS", {
      status: nextStatus,
      planHash: record.planHash,
      ...(lockRunId !== undefined ? { executionRunId: lockRunId } : {}),
    });
    this.emit(changeSetId, "CHANGESET_STATUS", {
      status: nextStatus,
      revision: record.revision,
      planHash: record.planHash,
      ...(lockRunId !== undefined ? { executionRunId: lockRunId } : {}),
    });
    await this.persist();
    return true;
  }

  async transitionStepStatus(
    changeSetId: string,
    stepKey: string,
    update: StepStatusUpdate,
  ): Promise<void> {
    await this.ensureLoaded();
    this.requireChangeSet(changeSetId);
    const step = this.requireStep(changeSetId, stepKey);
    step.status = update.status;
    if (update.reconciliationStatus !== undefined) {
      step.reconciliationStatus = update.reconciliationStatus;
    }
    if (update.dispatchedAt !== undefined) step.dispatchedAt = update.dispatchedAt;
    if (update.productionResourceId !== undefined) {
      step.productionResourceId = update.productionResourceId;
    }
    if (update.productionOutputJson !== undefined) {
      step.productionOutputJson = update.productionOutputJson;
    }
    if (update.errorSummary !== undefined) step.errorSummary = update.errorSummary;
    if (update.sentryEventId !== undefined) step.sentryEventId = update.sentryEventId;
    this.emit(
      changeSetId,
      "STEP_STATUS",
      {
        status: step.status,
        ...(update.errorSummary !== undefined
          ? { errorSummary: update.errorSummary }
          : {}),
      },
      stepKey,
    );
    if (
      update.productionResourceId !== undefined &&
      step.symbolicHandle.length > 0
    ) {
      this.emit(
        changeSetId,
        "HANDLE_RESOLVED",
        { from: step.symbolicHandle, to: update.productionResourceId },
        stepKey,
      );
    }
    await this.persist();
  }

  async recordApproval(event: ApprovalEvent): Promise<void> {
    await this.ensureLoaded();
    const record = this.requireChangeSet(event.changeSetId);
    const stored: ApprovalEventRecord = {
      ...event,
      createdAt: this.now(),
    };
    this.approvalEvents.push(stored);
    this.appendSystemAudit(record, "APPROVAL_RECORDED", {
      actorId: event.actorId,
      actorRole: event.actorRole,
      decision: event.decision,
      revision: event.revision,
      planHash: event.planHash,
      jti: event.jti,
    });
    await this.persist();
  }

  async appendAuditEntry(entry: AuditLedgerInput): Promise<void> {
    await this.ensureLoaded();
    this.requireChangeSet(entry.changeSetId);
    const previous = [...this.auditLedger]
      .reverse()
      .find((candidate) => candidate.changeSetId === entry.changeSetId);
    const prevEntryHash =
      entry.prevEntryHash ?? previous?.entryHash ?? AUDIT_GENESIS_HASH;
    const timestamp = entry.timestamp ?? this.now();
    const entryHash =
      entry.entryHash ??
      computeAuditEntryHash(
        prevEntryHash,
        entry.eventType,
        entry.payloadHash,
        timestamp,
      );
    this.auditLedger.push({
      orgId: entry.orgId,
      changeSetId: entry.changeSetId,
      eventType: entry.eventType,
      payloadHash: entry.payloadHash,
      prevEntryHash,
      entryHash,
      timestamp,
    });
    this.emit(entry.changeSetId, "AUDIT_APPENDED", {
      eventType: entry.eventType,
      entryHash,
    });
    await this.persist();
  }

  subscribe(
    orgId: string,
    onEvent: (ev: SiktoRealtimeEvent) => void,
  ): () => void {
    const listener = { orgId, onEvent };
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  // ── Extra local helpers used by the local HTTP server ──────────────────

  async updateChangeSet(
    changeSetId: string,
    patch: Partial<
      Pick<
        ChangeSetRecord,
        | "status"
        | "revision"
        | "planHash"
        | "simulatedDrift"
        | "simulatedFailureStepKey"
        | "revertPr"
        | "recoveryPr"
        | "resolvedHandles"
        | "sentEmails"
        | "duplicateEmails"
        | "estimatedCostUsd"
        | "highestTier"
        | "title"
        | "conflicts"
      >
    >,
  ): Promise<ChangeSetRecord> {
    await this.ensureLoaded();
    const record = this.requireChangeSet(changeSetId);
    if (patch.simulatedFailureStepKey === undefined && "simulatedFailureStepKey" in patch) {
      delete record.simulatedFailureStepKey;
    }
    for (const [key, value] of Object.entries(patch)) {
      if (key === "simulatedFailureStepKey" && value === undefined) continue;
      if (value === undefined) {
        delete (record as unknown as Record<string, unknown>)[key];
      } else {
        (record as unknown as Record<string, unknown>)[key] = value;
      }
    }
    record.updatedAt = this.now();
    this.emit(changeSetId, "CHANGESET_STATUS", {
      status: record.status,
      revision: record.revision,
      planHash: record.planHash,
      simulatedDrift: record.simulatedDrift,
    });
    await this.persist();
    return clone(record);
  }

  async resetExecution(changeSetId: string): Promise<void> {
    await this.ensureLoaded();
    const record = this.requireChangeSet(changeSetId);
    for (const step of this.stepsFor(changeSetId)) {
      step.status = "STAGED";
      delete step.productionResourceId;
      delete step.productionOutputJson;
      delete step.errorSummary;
      delete step.sentryEventId;
      delete step.dispatchedAt;
      delete step.reconciliationStatus;
    }
    delete record.revertPr;
    delete record.recoveryPr;
    delete record.resolvedHandles;
    delete record.sentEmails;
    record.duplicateEmails = 0;
    record.conflicts = [];
    record.updatedAt = this.now();
    this.emit(changeSetId, "CHANGESET_STATUS", {
      status: record.status,
      revision: record.revision,
      planHash: record.planHash,
    });
    await this.persist();
  }

  async setConflicts(
    changeSetId: string,
    conflicts: ConflictRowRecord[],
  ): Promise<void> {
    await this.ensureLoaded();
    const record = this.requireChangeSet(changeSetId);
    record.conflicts = clone(conflicts);
    record.updatedAt = this.now();
    if (conflicts.length > 0) {
      this.emit(changeSetId, "CONFLICT", {
        conflicts: clone(conflicts),
      });
    }
    await this.persist();
  }
}
