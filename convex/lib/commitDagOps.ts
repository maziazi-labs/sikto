/**
 * Pure helpers of the atomic commit executor.
 *
 * Everything here is V8-isolate safe: the `approveAndLock` mutation signs and
 * schedules with it, and the `"use node"` commit DAG action re-verifies and
 * executes with the exact same logic.
 */

import {
  computeWatchedFieldHash,
  orderCommitDag,
  type ApprovalPayload,
  type DagOrder,
  type ReversibilityTier,
  type StepStatus,
} from "@sikto/core";
import { evaluateAction, hedraManifest } from "@sikto/registry";

import type {
  PlanStepRecord,
  PreconditionSnapshotRecord,
} from "./changeSetOps.js";

/** Delay of the stuck-commit watchdog scheduled by `approveAndLock`. */
export const STUCK_COMMIT_WATCHDOG_MS = 90_000;

/** Simulated Hedra API wallet row in `sandboxProduction`. */
export const HEDRA_WALLET_CONNECTOR = "hedra";
export const HEDRA_WALLET_RESOURCE_TYPE = "wallet";
export const HEDRA_WALLET_RESOURCE_ID = "hedra_wallet";
export const HEDRA_WALLET_FIELD = "wallet.balanceUsd";
/** Covers the default Hedra campaign (5 fast videos + 1 voice-over = $3.02). */
export const HEDRA_WALLET_STARTING_BALANCE_USD = 20;
/** What a teammate leaves in the wallet: less than any demo campaign costs. */
export const HEDRA_WALLET_SPENT_BALANCE_USD = 1.5;

export function isSimulatedHedraWallet(
  connector: string,
  resourceType: string,
): boolean {
  return (
    connector === HEDRA_WALLET_CONNECTOR &&
    resourceType === HEDRA_WALLET_RESOURCE_TYPE
  );
}

/** Nested record shape used by read-set snapshots of the Hedra wallet. */
export function hedraWalletSnapshotRecord(balanceUsd: number): {
  wallet: { balanceUsd: number };
} {
  return { wallet: { balanceUsd } };
}

/**
 * Canonical idempotency key:
 * `sikto_<changeSetId>_<stepKey>_v<revision>_a<attemptNonce>`.
 */
export function buildIdempotencyKey(
  changeSetId: string,
  stepKey: string,
  revision: number,
  attemptNonce: number,
): string {
  return `sikto_${changeSetId}_${stepKey}_v${revision}_a${attemptNonce}`;
}

export function readSigningKey(
  env: Record<string, string | undefined> = process.env,
): string {
  const key = env.SIKTO_SIGNING_KEY?.trim();
  if (!key) {
    throw new Error("SIKTO_SIGNING_KEY is not configured.");
  }
  return key;
}

export function approvalPayloadFromRecord(record: {
  readonly orgId: string;
  readonly changeSetId: string;
  readonly revision: number;
  readonly planHash: string;
  readonly actorId: string;
  readonly actorRole: string;
  readonly decision: "APPROVE" | "REJECT" | "EDIT";
  readonly issuedAt: number;
  readonly expiresAt: number;
  readonly jti: string;
}): ApprovalPayload {
  return {
    orgId: record.orgId,
    changeSetId: record.changeSetId,
    revision: record.revision,
    planHash: record.planHash,
    actorId: record.actorId,
    actorRole: record.actorRole as ApprovalPayload["actorRole"],
    decision: record.decision,
    issuedAt: record.issuedAt,
    expiresAt: record.expiresAt,
    jti: record.jti,
  };
}

export interface PlanCapableStep {
  readonly stepKey: string;
  readonly connector: string;
  readonly manifestVersion: string;
  readonly action: string;
  readonly reversibilityTier: ReversibilityTier;
  readonly argsJson: string;
  readonly dependsOnStepKeys: readonly string[];
  readonly omitted: boolean;
}

export interface PlanCapableSnapshot {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly watchedFields: readonly string[];
  readonly watchedValuesJson: string;
  readonly fieldHash: string;
}

export function toPlanStepRecords(
  steps: readonly PlanCapableStep[],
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

export function toPreconditionRecords(
  snapshots: readonly PlanCapableSnapshot[],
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

/** Order the active steps of a change set with the 3-tier Kahn DAG. */
export function orderSteps(steps: readonly PlanCapableStep[]): DagOrder {
  return orderCommitDag(
    steps.map((step) => ({
      stepKey: step.stepKey,
      dependsOnStepKeys: step.dependsOnStepKeys,
      reversibilityTier: step.reversibilityTier,
      omitted: step.omitted,
    })),
  );
}

export interface StepBinding {
  /** `staged://...` symbolic handle → live production resource id. */
  readonly handles: Readonly<Record<string, string>>;
  /** Step key → live production resource id (`{{step_3.id}}` tokens). */
  readonly stepIds: Readonly<Record<string, string>>;
}

function substituteString(
  value: string,
  replacements: readonly (readonly [string, string])[],
): string {
  let output = value;
  for (const [token, replacement] of replacements) {
    if (output.includes(token)) {
      output = output.split(token).join(replacement);
    }
  }
  return output;
}

/**
 * Recursively substitute registered `staged://...` handles and
 * `{{stepKey.id}}` tokens in staged step args.
 *
 * Only handles bound by steps of the same change set are replaced, so a
 * forged `staged://` string coming from external text is left untouched.
 */
export function substituteStagedValues(
  value: unknown,
  binding: StepBinding,
): unknown {
  const replacements: Array<[string, string]> = [];
  for (const [handle, liveId] of Object.entries(binding.handles)) {
    replacements.push([handle, liveId]);
  }
  for (const [stepKey, liveId] of Object.entries(binding.stepIds)) {
    replacements.push([`{{${stepKey}.id}}`, liveId]);
  }
  const walk = (current: unknown): unknown => {
    if (typeof current === "string") {
      return substituteString(current, replacements);
    }
    if (Array.isArray(current)) {
      return current.map(walk);
    }
    if (current !== null && typeof current === "object") {
      const output: Record<string, unknown> = {};
      for (const [key, item] of Object.entries(current)) {
        output[key] = walk(item);
      }
      return output;
    }
    return current;
  };
  return walk(value);
}

export interface ConflictEntry {
  readonly stepKey: string | null;
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly field: string;
  readonly snapshotValue: unknown;
  readonly productionValue: unknown;
  readonly plannedValue: unknown;
  readonly status: "CONFLICT";
  readonly resolution: "RE_RUN_AGENT";
}

export interface CasPreflightResult {
  readonly drifted: boolean;
  readonly entries: readonly ConflictEntry[];
  readonly conflictJson: string;
}

export interface ProductionRecordLike {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  /** Current flat `field.path -> value` pairs from `sandboxProduction`. */
  readonly fieldsJson: string;
  /** Values at seeding; changing any of them is real cross-tab drift. */
  readonly baselineJson?: string;
}

export interface CasPreflightInput {
  readonly snapshots: readonly PlanCapableSnapshot[];
  readonly steps: readonly (PlanCapableStep & { readonly stepKey: string })[];
  /** Simulated drift is kept only as a deterministic test hook. */
  readonly simulatedDrift?: boolean;
  readonly productionRecords?: readonly ProductionRecordLike[];
}

function parseJsonObject(json: string): Record<string, unknown> | undefined {
  try {
    const parsed: unknown = JSON.parse(json);
    if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
      return parsed as Record<string, unknown>;
    }
  } catch {
    // fall through
  }
  return undefined;
}

function unflattenWatchedValues(
  values: Readonly<Record<string, unknown>>,
): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(values)) {
    const segments = path
      .replace(/\[(\d+)\]/g, ".$1")
      .split(".")
      .filter((segment) => segment.length > 0);
    if (segments.length === 0) continue;
    let current = root;
    for (let index = 0; index < segments.length - 1; index += 1) {
      const segment = segments[index] as string;
      const next = current[segment];
      if (next === null || typeof next !== "object" || Array.isArray(next)) {
        current[segment] = {};
      }
      current = current[segment] as Record<string, unknown>;
    }
    current[segments[segments.length - 1] as string] = value;
  }
  return root;
}

/** Recompute the watched-field hash from flat `field.path -> value` pairs. */
export function hashWatchedValues(
  values: Readonly<Record<string, unknown>>,
  watchedFields: readonly string[],
): string {
  return computeWatchedFieldHash(
    unflattenWatchedValues(values),
    watchedFields,
  );
}

/** Estimated total cost of the Hedra steps that are not left out. */
export function estimatedActivePlanCostUsd(
  steps: readonly PlanCapableStep[],
): number {
  let total = 0;
  for (const step of steps) {
    if (step.omitted || step.connector !== HEDRA_WALLET_CONNECTOR) continue;
    if (!Object.prototype.hasOwnProperty.call(hedraManifest.actions, step.action)) {
      continue;
    }
    const args = parseJsonObject(step.argsJson) ?? {};
    const evaluation = evaluateAction({
      manifest: hedraManifest,
      action: step.action,
      args,
    });
    total += evaluation.blastRadius.estimatedCostUsd ?? 0;
  }
  return Math.round(total * 100) / 100;
}

function findStepForSnapshot(
  snapshot: PlanCapableSnapshot,
  steps: readonly PlanCapableStep[],
): PlanCapableStep | undefined {
  const sameConnector = steps.filter(
    (step) => step.connector === snapshot.connector && !step.omitted,
  );
  return (
    sameConnector.find((step) => step.argsJson.includes(snapshot.resourceId)) ??
    sameConnector[0]
  );
}

/** True when `value` is, or contains as a whole value, the string `id`. */
function containsId(value: unknown, id: string): boolean {
  if (typeof value === "object" && value !== null) {
    return Object.values(value).some((item) => containsId(item, id));
  }
  return value === id;
}

/** True when every step that names the snapshot's resource was omitted. */
function belongsToOmittedSteps(
  snapshot: PlanCapableSnapshot,
  steps: readonly PlanCapableStep[],
): boolean {
  const users = steps.filter(
    (step) =>
      step.connector === snapshot.connector &&
      containsId(parseJsonObject(step.argsJson), snapshot.resourceId),
  );
  return users.length > 0 && users.every((step) => step.omitted);
}

function plannedValueForField(
  field: string,
  stepArgs: Record<string, unknown> | undefined,
): unknown {
  if (!stepArgs) return undefined;
  if (Object.prototype.hasOwnProperty.call(stepArgs, field)) {
    return stepArgs[field];
  }
  const leaf = field.split(".").pop() ?? field;
  if (Object.prototype.hasOwnProperty.call(stepArgs, leaf)) {
    return stepArgs[leaf];
  }
  if (field.includes("amount_refunded") && typeof stepArgs.amount === "number") {
    return stepArgs.amount;
  }
  return undefined;
}

/**
 * Deterministic production drift used by the Sandbox simulator: production
 * was changed by someone else while the agent run was waiting for approval.
 */
function driftedProductionValue(
  field: string,
  value: unknown,
  stepArgs: Record<string, unknown> | undefined,
): unknown {
  if (typeof value === "number") {
    // Money leaves the wallet; it never grows on its own.
    if (field === HEDRA_WALLET_FIELD) {
      return Math.min(value, HEDRA_WALLET_SPENT_BALANCE_USD);
    }
    if (
      field.includes("amount_refunded") &&
      typeof stepArgs?.amount === "number"
    ) {
      return stepArgs.amount;
    }
    return value + 1;
  }
  if (typeof value === "string") return `${value}_drifted`;
  if (typeof value === "boolean") return !value;
  return "drifted";
}

/**
 * CAS pre-flight check executed *before* any connector mutation.
 *
 * Sandbox Mode compares read-set snapshots against the visitor's live
 * `sandboxProduction` records (edited in a second tab), and also reports any
 * production field changed from its baseline. `simulatedDrift` remains a
 * deterministic test hook. In Workspace Mode a live connector read would
 * produce the same `fieldHash` comparison, aborting to a 3-way conflict.
 */
export function checkCasPreflight(
  input: CasPreflightInput,
): CasPreflightResult {
  const entries: ConflictEntry[] = [];
  const reportedFields = new Set<string>();
  const activePlanCostUsd = estimatedActivePlanCostUsd(input.steps);
  const resourceKey = (connector: string, resourceType: string, resourceId: string) =>
    `${connector}\u0000${resourceType}\u0000${resourceId}`;
  const productionByResource = new Map(
    (input.productionRecords ?? []).map((record) => [
      resourceKey(record.connector, record.resourceType, record.resourceId),
      record,
    ]),
  );
  // Drift on a resource only omitted steps use cannot break this commit.
  const snapshots = input.snapshots.filter(
    (snapshot) => !belongsToOmittedSteps(snapshot, input.steps),
  );

  for (const snapshot of snapshots) {
    const snapshotValues = parseJsonObject(snapshot.watchedValuesJson) ?? {};
    const matchingStep = findStepForSnapshot(snapshot, input.steps);
    const stepArgs = matchingStep
      ? parseJsonObject(matchingStep.argsJson)
      : undefined;
    const walletSnapshot = isSimulatedHedraWallet(
      snapshot.connector,
      snapshot.resourceType,
    );
    const production = productionByResource.get(
      resourceKey(
        snapshot.connector,
        snapshot.resourceType,
        snapshot.resourceId,
      ),
    );
    const liveFields = production
      ? parseJsonObject(production.fieldsJson)
      : undefined;

    const productionValues: Record<string, unknown> = { ...snapshotValues };
    if (input.simulatedDrift) {
      for (const field of snapshot.watchedFields) {
        productionValues[field] = driftedProductionValue(
          field,
          snapshotValues[field],
          stepArgs,
        );
      }
    }
    if (liveFields) {
      for (const field of snapshot.watchedFields) {
        if (Object.prototype.hasOwnProperty.call(liveFields, field)) {
          productionValues[field] = liveFields[field];
        }
      }
    }

    const currentFieldHash = hashWatchedValues(
      productionValues,
      snapshot.watchedFields,
    );
    const expectedHash =
      snapshot.fieldHash ||
      hashWatchedValues(snapshotValues, snapshot.watchedFields);
    const drifted =
      input.simulatedDrift === true ||
      currentFieldHash !== expectedHash ||
      Boolean(
        production &&
          // The wallet snapshot is the source of truth for the wallet: its
          // value is rebased when a wallet conflict is resolved, while the
          // production baseline stays at seeding for the production page.
          !walletSnapshot &&
          JSON.stringify(production.fieldsJson) !==
            JSON.stringify(production.baselineJson ?? production.fieldsJson),
      );
    if (!drifted) continue;

    const entryFor = (
      field: string,
      before: unknown,
      after: unknown,
    ): ConflictEntry => ({
      stepKey: matchingStep?.stepKey ?? null,
      connector: snapshot.connector,
      resourceType: snapshot.resourceType,
      resourceId: snapshot.resourceId,
      field,
      snapshotValue: before,
      productionValue: after,
      plannedValue:
        snapshot.connector === HEDRA_WALLET_CONNECTOR &&
        field === HEDRA_WALLET_FIELD
          ? activePlanCostUsd
          : plannedValueForField(field, stepArgs),
      status: "CONFLICT",
      resolution: "RE_RUN_AGENT",
    });

    let pushed = false;
    for (const field of snapshot.watchedFields) {
      const before = snapshotValues[field];
      const after = productionValues[field];
      if (JSON.stringify(before) === JSON.stringify(after)) continue;
      pushed = true;
      reportedFields.add(
        `${resourceKey(snapshot.connector, snapshot.resourceType, snapshot.resourceId)}\u0000${field}`,
      );
      entries.push(entryFor(field, before, after));
    }
    if (!pushed) {
      for (const field of snapshot.watchedFields) {
        entries.push(entryFor(field, snapshotValues[field], "(hash mismatch)"));
      }
    }
  }

  // A production record may change fields that are not in a read-set snapshot
  // (e.g. subscription plan or invoice state); report those too so any edit in
  // the production tab turns the PR into a 3-way conflict.
  for (const production of input.productionRecords ?? []) {
    // The simulated Hedra wallet is checked only against the wallet read-set
    // snapshot captured by a keyless Hedra pull request. A run with the
    // visitor's own key has no wallet snapshot, and another scenario's wallet
    // edit must never block it.
    if (isSimulatedHedraWallet(production.connector, production.resourceType)) {
      continue;
    }
    const baseline =
      parseJsonObject(production.baselineJson ?? production.fieldsJson) ?? {};
    const fields = parseJsonObject(production.fieldsJson) ?? {};
    const key = resourceKey(
      production.connector,
      production.resourceType,
      production.resourceId,
    );
    // Drift on a resource only used by omitted steps cannot block this commit.
    const users = input.steps.filter(
      (step) =>
        step.connector === production.connector &&
        containsId(parseJsonObject(step.argsJson), production.resourceId),
    );
    if (users.length > 0 && users.every((step) => step.omitted)) continue;
    const snapshot = snapshots.find(
      (candidate) =>
        resourceKey(
          candidate.connector,
          candidate.resourceType,
          candidate.resourceId,
        ) === key,
    );
    const matchingStep = snapshot
      ? findStepForSnapshot(snapshot, input.steps)
      : users.find((step) => !step.omitted);
    if (!matchingStep) continue;
    const stepArgs = parseJsonObject(matchingStep.argsJson);

    for (const [field, value] of Object.entries(fields)) {
      if (reportedFields.has(`${key}\u0000${field}`)) continue;
      if (JSON.stringify(baseline[field]) === JSON.stringify(value)) continue;
      entries.push({
        stepKey: matchingStep?.stepKey ?? null,
        connector: production.connector,
        resourceType: production.resourceType,
        resourceId: production.resourceId,
        field,
        snapshotValue: baseline[field],
        productionValue: value,
        plannedValue: plannedValueForField(field, stepArgs),
        status: "CONFLICT",
        resolution: "RE_RUN_AGENT",
      });
    }
  }

  return {
    drifted:
      entries.length > 0 ||
      (input.simulatedDrift === true && input.snapshots.length === 0),
    entries,
    conflictJson: JSON.stringify({ entries }),
  };
}

export interface DispatchStepInput {
  readonly stepKey: string;
  readonly connector: string;
  readonly action: string;
  readonly symbolicHandle: string;
  readonly idempotencyKey: string;
  readonly resolvedArgs: unknown;
}

export interface DispatchOutcome {
  readonly productionResourceId: string;
  readonly productionOutputJson: string;
}

function fnv1aHex(input: string): string {
  let hash = 0x811c9dc5;
  for (let index = 0; index < input.length; index += 1) {
    hash ^= input.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(16).padStart(8, "0");
}

function liveIdPrefix(connector: string, action: string): string {
  if (connector === "stripe" && action === "refunds.create") return "re_live";
  if (connector === "linear" && action === "issues.create") return "lin_live";
  if (connector === "github" && action === "pulls.create") return "pr_live";
  if (connector === "email" && action.endsWith("send")) return "msg_live";
  return `${connector.slice(0, 2)}_live`;
}

/**
 * Deterministic Sandbox dispatch.
 *
 * Week 1 runs against the simulator: no live external SaaS call is made.
 * The production id is derived from the idempotency key, so retrying with
 * the same `attemptNonce` returns the same resource and cannot double-apply.
 */
export function simulateStepDispatch(
  input: DispatchStepInput,
): DispatchOutcome {
  const productionResourceId = `${liveIdPrefix(
    input.connector,
    input.action,
  )}_${fnv1aHex(input.idempotencyKey)}`;
  return {
    productionResourceId,
    productionOutputJson: JSON.stringify({
      ok: true,
      connector: input.connector,
      action: input.action,
      stepKey: input.stepKey,
      idempotencyKey: input.idempotencyKey,
      productionResourceId,
      resolvedArgs: input.resolvedArgs,
    }),
  };
}
