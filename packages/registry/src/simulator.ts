/**
 * Deterministic simulator for the ``Double-Billing Incident`` showcase
 * scenario (Dokumentasi Bagian 3.3).
 *
 * Four steps:
 *   step_1  stripe.subscriptions.update  Pro $99 -> Starter $29, proration none  Tier 1
 *   step_2  linear.issues.update         SUP-412 In Progress -> Done             Tier 1
 *   step_3  stripe.refunds.create        -$99.00 -> staged://stripe/refund/...   Tier 3
 *   step_4  resend.emails.send           to maya@acme.co, references step_3      Tier 3
 *
 * Toggles:
 *   - `simulatedDrift` injects production drift on `charge.amount_refunded`
 *     ($0.00 snapshot vs $99.00 production) and blocks the merge with a
 *     three-way conflict, executing nothing.
 *   - `simulatedFailureStepKey` fails that step; dependent steps are skipped
 *     (so `step_4` never fires: zero duplicate emails) and a Recovery PR is
 *     emitted with a Sentry issue link.
 *
 * Normal merge resolves `staged://stripe/refund/...` to `re_live_9918` in the
 * email body and synthesizes a Revert PR with compensating Tier 1 actions in
 * reverse topological order.
 */

import {
  computePlanHash,
  createStagedHandle,
  orderCommitDag,
  readWatchedField,
  type ReversibilityTier,
  type StepStatus,
} from "@sikto/core";

import { emailManifest } from "./connectors/email.js";
import { githubManifest } from "./connectors/github.js";
import {
  createHedraManifest,
  hedraManifest,
  HEDRA_DEFAULT_MODELS,
  HEDRA_FIXTURE_PRICE_SOURCE,
  type HedraPricingSource,
  type HedraPriceSource,
} from "./connectors/hedra.js";
import { linearManifest } from "./connectors/linear.js";
import { stripeManifest } from "./connectors/stripe.js";
import {
  evaluateAction,
  readManifestField,
  resolveActionCapability,
} from "./resolver.js";
import type {
  ConnectorManifest,
  IdempotencyStrategy,
  InverseAction,
  SemanticDiffEntry,
} from "./types.js";
import type { BlastRadiusEstimate } from "./types.js";

export const DOUBLE_BILLING_SCENARIO_ID = "double-billing-incident";
export const DOUBLE_BILLING_CHANGE_SET_ID = "cs_double_billing_demo";
/**
 * Tenant id shared by every deterministic scenario. It mirrors
 * `DEMO_ORG_ID` in `convex/lib/auth.ts`; the registry package cannot import
 * from the Convex app layer, so this is the registry's single definition.
 */
export const DEMO_ORG_ID = "demo-org";
export const DOUBLE_BILLING_ORG_ID = DEMO_ORG_ID;
export const DOUBLE_BILLING_TITLE =
  "Downgrade Pro → Starter after double billing";
export const DOUBLE_BILLING_REFUND_ULID = "01J9Z4M2Q3R5T7W9Y1B3D5F7H9";
export const DOUBLE_BILLING_REFUND_LIVE_ID = "re_live_9918";
export const DOUBLE_BILLING_SENTRY_ISSUE_URL =
  "https://sentry.io/organizations/sikto/issues/412/";

export const DOUBLE_BILLING_REFUND_HANDLE: string = createStagedHandle(
  "stripe",
  "refund",
  DOUBLE_BILLING_REFUND_ULID,
).raw;

export type ScenarioEnvironment = "sandbox" | "staging" | "production";

export interface ScenarioOptions {
  simulatedDrift?: boolean;
  simulatedFailureStepKey?: string | null;
  revision?: number;
  orgId?: string;
  changeSetId?: string;
  targetEnvironment?: ScenarioEnvironment;
}

export interface ScenarioStep {
  stepKey: string;
  connector: string;
  manifestVersion: string;
  action: string;
  dependsOnStepKeys: string[];
  reversibilityTier: ReversibilityTier;
  idempotencyStrategy: IdempotencyStrategy;
  args: Record<string, unknown>;
  before: unknown;
  after: unknown;
  diff: SemanticDiffEntry[];
  blastRadius: BlastRadiusEstimate;
  lossyWarning?: string;
  editableFields?: string[];
  symbolicHandle?: string;
  inverse?: InverseAction;
  referencesStepKeys: string[];
}

export interface ScenarioConflictRow {
  stepKey: string;
  field: string;
  snapshotAgentValue: string;
  productionValue: string;
  agentPlanValue: string;
}

export interface StepExecution {
  stepKey: string;
  status: StepStatus;
  resolvedHandle?: string;
  resolvedArgs?: Record<string, unknown>;
  error?: {
    message: string;
    sentryEventId: string;
  };
}

export interface SentEmail {
  to: string;
  subject: string;
  body: string;
}

export interface DoubleBillingRecoveryPr {
  kind: "RECOVERY";
  parentChangeSetId: string;
  title: string;
  failedStepKey: string;
  sentryIssueUrl: string;
  sentryEventId: string;
}

export interface RevertStep {
  stepKey: string;
  revertsStepKey: string;
  connector: string;
  manifestVersion: string;
  action: string;
  args: Record<string, unknown>;
  reversibilityTier: ReversibilityTier;
  idempotencyStrategy: IdempotencyStrategy;
  dependsOnStepKeys: string[];
  postCommitCasPreconditions: Array<{ field: string; expected: unknown }>;
}

export interface DoubleBillingRevertPr {
  kind: "REVERT";
  parentChangeSetId: string;
  changeSetId: string;
  planHash: string;
  title: string;
  steps: RevertStep[];
}

export type DoubleBillingStatus =
  | "OPEN"
  | "CONFLICT"
  | "MERGED"
  | "PARTIAL_FAILED";

export interface DoubleBillingSimulation {
  scenarioId: string;
  changeSetId: string;
  title: string;
  kind: "NORMAL";
  orgId: string;
  targetEnvironment: ScenarioEnvironment;
  revision: number;
  planHash: string;
  highestTier: ReversibilityTier;
  estimatedCostUsd: number;
  status: DoubleBillingStatus;
  options: {
    simulatedDrift: boolean;
    simulatedFailureStepKey: string | null;
  };
  steps: ScenarioStep[];
  conflicts: ScenarioConflictRow[];
  execution: StepExecution[];
  resolvedHandles: Record<string, string>;
  sentEmails: SentEmail[];
  duplicateEmails: number;
  recoveryPr?: DoubleBillingRecoveryPr;
  revertPr?: DoubleBillingRevertPr;
}

type ConnectorName = "stripe" | "linear" | "github" | "email" | "hedra";

const MANIFESTS: Record<ConnectorName, ConnectorManifest> = {
  stripe: stripeManifest,
  linear: linearManifest,
  github: githubManifest,
  email: emailManifest,
  hedra: hedraManifest,
};

interface StepDefinition {
  stepKey: string;
  connector: ConnectorName;
  action: string;
  dependsOnStepKeys: string[];
  args: Record<string, unknown>;
  before: unknown;
  after: unknown;
  symbolicHandle?: string;
  referencesStepKeys?: string[];
}

function buildStepDefinitions(): StepDefinition[] {
  const subscriptionBefore = {
    id: "sub_acme_pro",
    status: "active",
    items: {
      data: [
        {
          id: "si_pro",
          price: { id: "price_pro", unit_amount: 9900 },
        },
      ],
    },
  };
  const subscriptionAfter = {
    id: "sub_acme_pro",
    status: "active",
    items: {
      data: [
        {
          id: "si_pro",
          price: { id: "price_starter", unit_amount: 2900 },
        },
      ],
    },
  };

  const issueBefore = {
    id: "SUP-412",
    identifier: "SUP-412",
    title: "Double charged after downgrade",
    stateId: "state_in_progress",
    assigneeId: "user_maya",
    priority: 2,
    updatedAt: "2026-12-15T09:00:00.000Z",
  };

  const emailBefore = {
    to: "maya@acme.co",
    subject: "Refund confirmation — $99.00",
    body: "Your refund is on the way.",
  };

  return [
    {
      stepKey: "step_1",
      connector: "stripe",
      action: "subscriptions.update",
      dependsOnStepKeys: [],
      args: {
        subscription: "sub_acme_pro",
        items: [{ id: "si_pro", price: "price_starter" }],
        proration_behavior: "none",
      },
      before: subscriptionBefore,
      after: subscriptionAfter,
    },
    {
      stepKey: "step_2",
      connector: "linear",
      action: "issues.update",
      dependsOnStepKeys: ["step_1"],
      args: { id: "SUP-412", stateId: "state_done" },
      before: issueBefore,
      after: {
        ...issueBefore,
        stateId: "state_done",
        updatedAt: "2026-12-15T09:05:00.000Z",
      },
    },
    {
      stepKey: "step_3",
      connector: "stripe",
      action: "refunds.create",
      dependsOnStepKeys: ["step_1"],
      args: {
        charge: "ch_456",
        amount: 9900,
        reason: "requested_by_customer",
        metadata: {
          change_set_id: DOUBLE_BILLING_CHANGE_SET_ID,
          step_key: "step_3",
        },
      },
      before: {
        charge: {
          id: "ch_456",
          status: "succeeded",
          amount: 9900,
          amount_refunded: 0,
          currency: "usd",
        },
      },
      after: {
        charge: {
          id: "ch_456",
          status: "refunded",
          amount: 9900,
          amount_refunded: 9900,
          currency: "usd",
        },
      },
      symbolicHandle: DOUBLE_BILLING_REFUND_HANDLE,
    },
    {
      stepKey: "step_4",
      connector: "email",
      action: "resend.emails.send",
      dependsOnStepKeys: ["step_3"],
      args: {
        to: "maya@acme.co",
        subject: "Refund confirmation — $99.00",
        body: "Your refund of {{step_3.id}} is on the way.",
      },
      before: emailBefore,
      after: {
        ...emailBefore,
        body: "Your refund of {{step_3.id}} is on the way.",
      },
      referencesStepKeys: ["step_3"],
    },
  ];
}

function buildScenarioSteps(
  definitions: readonly StepDefinition[] = buildStepDefinitions(),
  manifests: Record<ConnectorName, ConnectorManifest> = MANIFESTS,
): ScenarioStep[] {
  return definitions.map((definition) => {
    const manifest = manifests[definition.connector];
    const evaluation = evaluateAction({
      manifest,
      action: definition.action,
      before: definition.before,
      args: definition.args,
      after: definition.after,
    });
    const step: ScenarioStep = {
      stepKey: definition.stepKey,
      connector: definition.connector,
      manifestVersion: manifest.version,
      action: definition.action,
      dependsOnStepKeys: [...definition.dependsOnStepKeys],
      reversibilityTier: evaluation.reversibilityTier,
      idempotencyStrategy: evaluation.idempotencyStrategy,
      args: definition.args,
      before: definition.before,
      after: definition.after,
      diff: evaluation.diff,
      blastRadius: evaluation.blastRadius,
      referencesStepKeys: [...(definition.referencesStepKeys ?? [])],
    };
    if (evaluation.lossyWarning !== undefined) {
      step.lossyWarning = evaluation.lossyWarning;
    }
    if (evaluation.editableFields !== undefined) {
      step.editableFields = evaluation.editableFields;
    }
    if (definition.symbolicHandle !== undefined) {
      step.symbolicHandle = definition.symbolicHandle;
    }
    if (evaluation.inverse !== undefined) {
      step.inverse = evaluation.inverse;
    }
    return step;
  });
}

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function substituteValue(
  value: unknown,
  token: string,
  replacement: string,
): unknown {
  if (typeof value === "string") return value.split(token).join(replacement);
  if (Array.isArray(value)) {
    return value.map((item) => substituteValue(item, token, replacement));
  }
  if (typeof value === "object" && value !== null) {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      output[key] = substituteValue(item, token, replacement);
    }
    return output;
  }
  return value;
}

function resolveReferences(
  args: Record<string, unknown>,
  references: readonly string[],
  liveIds: Readonly<Record<string, string>>,
  handlesByStepKey: Readonly<Record<string, string>>,
): Record<string, unknown> {
  let resolved: unknown = args;
  for (const reference of references) {
    const liveId = liveIds[reference];
    if (liveId === undefined) continue;
    resolved = substituteValue(resolved, `{{${reference}.id}}`, liveId);
    const handle = handlesByStepKey[reference];
    if (handle !== undefined) {
      resolved = substituteValue(resolved, handle, liveId);
    }
  }
  return resolved as Record<string, unknown>;
}

interface ExecutionResult {
  execution: StepExecution[];
  resolvedHandles: Record<string, string>;
  sentEmails: SentEmail[];
}

function executeSteps(
  orderedSteps: readonly ScenarioStep[],
  failureStepKey: string | null,
): ExecutionResult {
  const statusByKey = new Map<string, StepStatus>();
  const liveIds: Record<string, string> = {};
  const handlesByStepKey: Record<string, string> = {};
  const resolvedHandles: Record<string, string> = {};
  const sentEmails: SentEmail[] = [];
  const execution: StepExecution[] = [];

  for (const step of orderedSteps) {
    if (step.symbolicHandle !== undefined) {
      handlesByStepKey[step.stepKey] = step.symbolicHandle;
    }
  }

  for (const step of orderedSteps) {
    const dependenciesSucceeded = step.dependsOnStepKeys.every(
      (dependency) => statusByKey.get(dependency) === "SUCCEEDED",
    );

    if (failureStepKey === step.stepKey) {
      statusByKey.set(step.stepKey, "FAILED");
      execution.push({
        stepKey: step.stepKey,
        status: "FAILED",
        error: {
          message: `Simulated failure at ${step.stepKey} (${step.connector}.${step.action})`,
          sentryEventId: `sentry-event-${step.stepKey}`,
        },
      });
      continue;
    }

    if (!dependenciesSucceeded) {
      statusByKey.set(step.stepKey, "SKIPPED");
      execution.push({ stepKey: step.stepKey, status: "SKIPPED" });
      continue;
    }

    statusByKey.set(step.stepKey, "SUCCEEDED");
    const entry: StepExecution = { stepKey: step.stepKey, status: "SUCCEEDED" };
    const resolvedArgs = resolveReferences(
      step.args,
      step.referencesStepKeys,
      liveIds,
      handlesByStepKey,
    );

    if (step.symbolicHandle !== undefined) {
      const liveId = DOUBLE_BILLING_REFUND_LIVE_ID;
      liveIds[step.stepKey] = liveId;
      resolvedHandles[step.symbolicHandle] = liveId;
      entry.resolvedHandle = liveId;
    }

    if (step.referencesStepKeys.length > 0 || step.symbolicHandle !== undefined) {
      entry.resolvedArgs = resolvedArgs;
    }

    if (step.connector === "email" && step.action === "resend.emails.send") {
      sentEmails.push({
        to: String(resolvedArgs.to ?? ""),
        subject: String(resolvedArgs.subject ?? ""),
        body: String(resolvedArgs.body ?? ""),
      });
    }

    execution.push(entry);
  }

  return { execution, resolvedHandles, sentEmails };
}

function computeScenarioPlanHash(
  steps: readonly ScenarioStep[],
  input: {
    orgId: string;
    changeSetId: string;
    revision: number;
    targetEnvironment: ScenarioEnvironment;
  },
): string {
  return computePlanHash({
    orgId: input.orgId,
    changeSetId: input.changeSetId,
    revision: input.revision,
    targetEnvironment: input.targetEnvironment,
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
}

function synthesizeRevertPr(
  orderedSteps: readonly ScenarioStep[],
  input: {
    parentChangeSetId: string;
    title: string;
    orgId: string;
    targetEnvironment: ScenarioEnvironment;
  },
): DoubleBillingRevertPr | undefined {
  const reversible = [...orderedSteps]
    .reverse()
    .filter(
      (step) =>
        step.reversibilityTier === "REVERSIBLE" && step.inverse !== undefined,
    );
  if (reversible.length === 0) return undefined;

  const steps: RevertStep[] = reversible.map((step, index) => {
    const inverse = step.inverse as InverseAction;
    const manifest = MANIFESTS[step.connector as ConnectorName];
    const capability = resolveActionCapability(
      manifest,
      inverse.action,
      inverse.args,
    );
    const dependsOnStepKeys =
      index === 0 ? [] : [`revert_${reversible[index - 1]!.stepKey}`];
    const postCommitCasPreconditions = capability.spec.watchedCasFields.map(
      (field) => ({
        field,
        expected: readManifestField(step.after, field),
      }),
    );
    return {
      stepKey: `revert_${step.stepKey}`,
      revertsStepKey: step.stepKey,
      connector: step.connector,
      manifestVersion: manifest.version,
      action: inverse.action,
      args: inverse.args,
      reversibilityTier: capability.reversibilityTier,
      idempotencyStrategy: capability.idempotencyStrategy,
      dependsOnStepKeys,
      postCommitCasPreconditions,
    };
  });

  const changeSetId = `${input.parentChangeSetId}_revert`;
  const planHash = computePlanHash({
    orgId: input.orgId,
    changeSetId,
    revision: 1,
    targetEnvironment: input.targetEnvironment,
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
    parentChangeSetId: input.parentChangeSetId,
    changeSetId,
    planHash,
    title: `Revert: ${input.title}`,
    steps,
  };
}

/**
 * Build and run the Double-Billing Incident scenario deterministically.
 * Every call returns fresh objects; no wall clock or randomness is used.
 */
export function createDoubleBillingScenario(
  options: ScenarioOptions = {},
): DoubleBillingSimulation {
  const simulatedDrift = options.simulatedDrift === true;
  const simulatedFailureStepKey = options.simulatedFailureStepKey ?? null;
  const revision = options.revision ?? 1;
  const orgId = options.orgId ?? DOUBLE_BILLING_ORG_ID;
  const changeSetId = options.changeSetId ?? DOUBLE_BILLING_CHANGE_SET_ID;
  const targetEnvironment = options.targetEnvironment ?? "production";
  const title = DOUBLE_BILLING_TITLE;

  const steps = buildScenarioSteps();
  if (
    simulatedFailureStepKey !== null &&
    !steps.some((step) => step.stepKey === simulatedFailureStepKey)
  ) {
    throw new Error(
      `Unknown simulatedFailureStepKey "${simulatedFailureStepKey}": expected one of ${steps.map((step) => step.stepKey).join(", ")}.`,
    );
  }
  const order = orderCommitDag(
    steps.map((step) => ({
      stepKey: step.stepKey,
      reversibilityTier: step.reversibilityTier,
      dependsOnStepKeys: step.dependsOnStepKeys,
    })),
  );
  const stepByKey = new Map(steps.map((step) => [step.stepKey, step]));
  const orderedSteps = order.order.map((stepKey) => stepByKey.get(stepKey)!);

  const estimatedCostUsd =
    Math.round(
      steps.reduce(
        (total, step) => total + (step.blastRadius.estimatedCostUsd ?? 0),
        0,
      ) * 100,
    ) / 100;
  const planHash = computeScenarioPlanHash(steps, {
    orgId,
    changeSetId,
    revision,
    targetEnvironment,
  });

  const base = {
    scenarioId: DOUBLE_BILLING_SCENARIO_ID,
    changeSetId,
    title,
    kind: "NORMAL" as const,
    orgId,
    targetEnvironment,
    revision,
    planHash,
    highestTier: order.highestTier,
    estimatedCostUsd,
    options: { simulatedDrift, simulatedFailureStepKey },
    steps,
  };

  if (simulatedDrift) {
    const refundStep = stepByKey.get("step_3")!;
    const snapshotCents = Number(
      readWatchedField(refundStep.before, "charge.amount_refunded") ?? 0,
    );
    const productionCents = Number(
      readWatchedField(refundStep.after, "charge.amount_refunded") ?? 0,
    );
    const conflicts: ScenarioConflictRow[] = [
      {
        stepKey: "step_3",
        field: "charge.amount_refunded",
        snapshotAgentValue: formatUsd(snapshotCents),
        productionValue: formatUsd(productionCents),
        agentPlanValue: `Refund ${formatUsd(productionCents)}`,
      },
    ];
    return {
      ...base,
      status: "CONFLICT",
      conflicts,
      execution: orderedSteps.map((step) => ({
        stepKey: step.stepKey,
        status: "STAGED",
      })),
      resolvedHandles: {},
      sentEmails: [],
      duplicateEmails: 0,
    };
  }

  const { execution, resolvedHandles, sentEmails } = executeSteps(
    orderedSteps,
    simulatedFailureStepKey,
  );
  const failedExecution = execution.find((entry) => entry.status === "FAILED");

  if (failedExecution !== undefined) {
    const recoveryPr: DoubleBillingRecoveryPr = {
      kind: "RECOVERY",
      parentChangeSetId: changeSetId,
      title: `Recovery: ${failedExecution.stepKey} failed while committing "${title}"`,
      failedStepKey: failedExecution.stepKey,
      sentryIssueUrl: DOUBLE_BILLING_SENTRY_ISSUE_URL,
      sentryEventId:
        failedExecution.error?.sentryEventId ??
        `sentry-event-${failedExecution.stepKey}`,
    };
    return {
      ...base,
      status: "PARTIAL_FAILED",
      conflicts: [],
      execution,
      resolvedHandles,
      sentEmails,
      duplicateEmails: 0,
      recoveryPr,
    };
  }

  const revertPr = synthesizeRevertPr(orderedSteps, {
    parentChangeSetId: changeSetId,
    title,
    orgId,
    targetEnvironment,
  });

  const simulation: DoubleBillingSimulation = {
    ...base,
    status: "MERGED",
    conflicts: [],
    execution,
    resolvedHandles,
    sentEmails,
    duplicateEmails: 0,
  };
  if (revertPr !== undefined) simulation.revertPr = revertPr;
  return simulation;
}

/** Alias for callers that think of the simulator as an execution "run". */
export const runDoubleBillingSimulation = createDoubleBillingScenario;

export const HEDRA_CAMPAIGN_SCENARIO_ID = "hedra-campaign";
export const HEDRA_CAMPAIGN_CHANGE_SET_ID = "cs_hedra_campaign_demo";
export const HEDRA_CAMPAIGN_TITLE = "Hedra campaign: promo videos + voice-over";
export const HEDRA_CAMPAIGN_ORG_ID = DEMO_ORG_ID;
export const HEDRA_CAMPAIGN_DEFAULT_VIDEO_COUNT = 5;
export const HEDRA_CAMPAIGN_DEFAULT_VIDEO_QUALITY = "fast";
export const HEDRA_CAMPAIGN_DEFAULT_VIDEO_DURATION_MS = 4000;
export const HEDRA_CAMPAIGN_DEFAULT_AUDIO_COUNT = 1;
export const HEDRA_CAMPAIGN_DEFAULT_AUDIO_QUALITY = "standard";
export const HEDRA_CAMPAIGN_DEFAULT_AUDIO_DURATION_MS = 15000;

export interface HedraCampaignOptions {
  revision?: number;
  orgId?: string;
  changeSetId?: string;
  targetEnvironment?: ScenarioEnvironment;
  /** Number of promo video jobs; editing it recomputes the total cost. */
  videoCount?: number;
  /** Video model quality tier; editing it recomputes the total cost. */
  videoQuality?: string;
  videoDurationMs?: number;
  videoModel?: string;
  audioCount?: number;
  audioQuality?: string;
  audioDurationMs?: number;
  audioModel?: string;
  /** Injected price source; defaults to the labelled fixture table. */
  priceSource?: HedraPriceSource;
}

export interface HedraCampaignSimulation {
  scenarioId: string;
  changeSetId: string;
  title: string;
  kind: "NORMAL";
  orgId: string;
  targetEnvironment: ScenarioEnvironment;
  revision: number;
  planHash: string;
  highestTier: ReversibilityTier;
  estimatedCostUsd: number;
  pricingSource: HedraPricingSource;
  priceLabel: HedraPricingSource;
  options: {
    videoCount: number;
    videoQuality: string;
    videoDurationMs: number;
    audioCount: number;
    audioQuality: string;
    audioDurationMs: number;
  };
  steps: ScenarioStep[];
}

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100;
}

function positiveCount(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value >= 1
    ? Math.floor(value)
    : fallback;
}

function positiveDurationMs(value: number | undefined, fallback: number): number {
  return value !== undefined && Number.isFinite(value) && value > 0
    ? value
    : fallback;
}

function buildHedraCampaignStepDefinitions(input: {
  videoModel: string;
  videoQuality: string;
  videoDurationMs: number;
  videoCount: number;
  audioModel: string;
  audioQuality: string;
  audioDurationMs: number;
  audioCount: number;
}): StepDefinition[] {
  const videoArgs = {
    model: input.videoModel,
    quality: input.videoQuality,
    duration: input.videoDurationMs,
    count: input.videoCount,
    prompt:
      "Promo video for the Sikto launch: an agent stages a risky checkout change, a reviewer edits the plan, and the commit lands behind the barrier.",
  };
  const audioArgs = {
    model: input.audioModel,
    quality: input.audioQuality,
    duration: input.audioDurationMs,
    count: input.audioCount,
    prompt:
      "Voice-over for the Sikto launch promo: \"You see the price before you approve. You see the diff before it runs. That is Sikto.\"",
  };
  return [
    {
      stepKey: "step_1",
      connector: "hedra",
      action: "hedra.video.generate",
      dependsOnStepKeys: [],
      args: videoArgs,
      before: {},
      after: videoArgs,
    },
    {
      stepKey: "step_2",
      connector: "hedra",
      action: "hedra.audio.generate",
      dependsOnStepKeys: ["step_1"],
      args: audioArgs,
      before: {},
      after: audioArgs,
    },
  ];
}

/**
 * Build and run the Hedra campaign scenario deterministically: an agent stages
 * 5 promo video jobs plus 1 voice-over, and editing `videoCount` or
 * `videoQuality` recomputes the total cost from the injected price source.
 */
export function createHedraCampaignScenario(
  options: HedraCampaignOptions = {},
): HedraCampaignSimulation {
  const revision = options.revision ?? 1;
  const orgId = options.orgId ?? HEDRA_CAMPAIGN_ORG_ID;
  const changeSetId = options.changeSetId ?? HEDRA_CAMPAIGN_CHANGE_SET_ID;
  const targetEnvironment = options.targetEnvironment ?? "production";
  const videoCount = positiveCount(
    options.videoCount,
    HEDRA_CAMPAIGN_DEFAULT_VIDEO_COUNT,
  );
  const videoQuality =
    options.videoQuality ?? HEDRA_CAMPAIGN_DEFAULT_VIDEO_QUALITY;
  const videoDurationMs = positiveDurationMs(
    options.videoDurationMs,
    HEDRA_CAMPAIGN_DEFAULT_VIDEO_DURATION_MS,
  );
  const audioCount = positiveCount(
    options.audioCount,
    HEDRA_CAMPAIGN_DEFAULT_AUDIO_COUNT,
  );
  const audioQuality =
    options.audioQuality ?? HEDRA_CAMPAIGN_DEFAULT_AUDIO_QUALITY;
  const audioDurationMs = positiveDurationMs(
    options.audioDurationMs,
    HEDRA_CAMPAIGN_DEFAULT_AUDIO_DURATION_MS,
  );
  const priceSource = options.priceSource ?? HEDRA_FIXTURE_PRICE_SOURCE;
  const manifests: Record<ConnectorName, ConnectorManifest> =
    options.priceSource !== undefined
      ? { ...MANIFESTS, hedra: createHedraManifest({ priceSource }) }
      : MANIFESTS;

  const steps = buildScenarioSteps(
    buildHedraCampaignStepDefinitions({
      videoModel: options.videoModel ?? HEDRA_DEFAULT_MODELS.video,
      videoQuality,
      videoDurationMs,
      videoCount,
      audioModel: options.audioModel ?? HEDRA_DEFAULT_MODELS.audio,
      audioQuality,
      audioDurationMs,
      audioCount,
    }),
    manifests,
  );
  const order = orderCommitDag(
    steps.map((step) => ({
      stepKey: step.stepKey,
      reversibilityTier: step.reversibilityTier,
      dependsOnStepKeys: step.dependsOnStepKeys,
    })),
  );
  const estimatedCostUsd = roundUsd(
    steps.reduce(
      (total, step) => total + (step.blastRadius.estimatedCostUsd ?? 0),
      0,
    ),
  );
  const planHash = computeScenarioPlanHash(steps, {
    orgId,
    changeSetId,
    revision,
    targetEnvironment,
  });

  return {
    scenarioId: HEDRA_CAMPAIGN_SCENARIO_ID,
    changeSetId,
    title: HEDRA_CAMPAIGN_TITLE,
    kind: "NORMAL",
    orgId,
    targetEnvironment,
    revision,
    planHash,
    highestTier: order.highestTier,
    estimatedCostUsd,
    pricingSource: priceSource.source,
    priceLabel: priceSource.source,
    options: {
      videoCount,
      videoQuality,
      videoDurationMs,
      audioCount,
      audioQuality,
      audioDurationMs,
    },
    steps,
  };
}
