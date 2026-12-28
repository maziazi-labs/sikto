/**
 * Plain-language presenter for commit-DAG steps.
 *
 * One place turns a step's connector action, field-level diff and arguments
 * into the words a reviewer reads: a plain title, the system it touches, the
 * cost of a paid step, and old/new values. Unknown actions and unknown fields
 * fall back to their raw name/path and value — nothing is hidden.
 */

import type { ReadSnapshot, SemanticDiffEntry } from "../models";
import type { StepStatus } from "../types";
import { formatUsd } from "./format";

/* -------------------------------------------------------------------------- */
/* Step title and system                                                    */
/* -------------------------------------------------------------------------- */

const SYSTEM_LABELS: Record<string, string> = {
  stripe: "Stripe",
  linear: "Linear",
  email: "Email",
  resend: "Email",
  gmail: "Email",
  github: "GitHub",
  hedra: "Hedra",
};

const STEP_TITLES: Record<string, string> = {
  "stripe.subscriptions.update": "Change the subscription plan",
  "stripe.subscriptions.cancel": "Cancel the subscription",
  "stripe.refunds.create": "Refund the duplicate charge",
  "stripe.invoices.create": "Create a draft invoice",
  "stripe.invoices.retrieve": "Read the invoice",
  "stripe.charges.retrieve": "Read the charge",
  "linear.issues.update": "Close the tracking issue",
  "linear.issues.create": "Open the tracking issue",
  "email.resend.emails.send": "Send the refund email",
  "email.gmail.messages.send": "Send the email with Gmail",
  "email.drafts.create": "Save the email draft",
  "resend.emails.send": "Send the refund email",
  "gmail.messages.send": "Send the email with Gmail",
  "github.issues.create": "Open the GitHub issue",
  "github.issues.update": "Update the GitHub issue",
  "github.issues.createComment": "Comment on the GitHub issue",
  "github.pulls.create": "Open the GitHub pull request",
  "hedra.hedra.video.generate": "Generate the promo video",
  "hedra.hedra.audio.generate": "Generate the voice-over",
  "hedra.hedra.image.generate": "Generate the promo image",
  "hedra.video.generate": "Generate the promo video",
  "hedra.audio.generate": "Generate the voice-over",
  "hedra.image.generate": "Generate the promo image",
  "hedra.hedra.models.estimate": "Estimate the Hedra job",
  "hedra.models.estimate": "Estimate the Hedra job",
};

/** Plain name of the system a connector touches. Unknown connectors stay raw. */
export function describeStepSystem(connector: string): string {
  return SYSTEM_LABELS[connector] ?? connector;
}

const STRIPE_REFUND_WARNING =
  "Stripe processing fee (2.9% + $0.30) is not returned on refunds.";
const EMAIL_SEND_WARNING =
  "Sending an email is irreversible once dispatched.";
const HEDRA_GENERATE_WARNING =
  "Hedra generation jobs charge your API wallet and cannot be undone once submitted.";

/** Lossy warning of a step; unknown actions have none. */
export function describeStepWarning(step: {
  connector: string;
  action: string;
}): string | undefined {
  if (step.connector === "stripe" && step.action === "refunds.create") {
    return STRIPE_REFUND_WARNING;
  }
  if (isEmailStep(step) && step.action.includes("send")) {
    return EMAIL_SEND_WARNING;
  }
  if (isHedraStep(step) && step.action.includes("generate")) {
    return HEDRA_GENERATE_WARNING;
  }
  return undefined;
}

/**
 * Plain title of a step. Known connector actions get a sentence; unknown
 * actions return the raw `connector.action` name.
 */
export function describeStepTitle(step: { connector: string; action: string }): string {
  const key = `${step.connector}.${step.action}`;
  return STEP_TITLES[key] ?? STEP_TITLES[step.action] ?? key;
}

/** Digits of a step key, so `step_3` (and a recovery of it) is step 3. */
export function stepNumber(stepKey: string): number | undefined {
  const match = /(\d+)(?!.*\d)/.exec(stepKey);
  return match ? Number(match[1]) : undefined;
}

/* -------------------------------------------------------------------------- */
/* Values                                                                     */
/* -------------------------------------------------------------------------- */

const HIDDEN_PATHS = new Set(["updatedAt"]);

/** Shown when a step has no old value, for example an email not sent yet. */
export const NO_OLD_VALUE = "∅";

/**
 * `id` and `status: "staged"` that the staging overlay adds to a new record.
 * They are not part of what the agent asked for; Plan details has the handle.
 */
function isOverlayField(
  path: string,
  after: unknown,
  args: Record<string, unknown> | undefined,
): boolean {
  if (args && Object.prototype.hasOwnProperty.call(args, path)) return false;
  if (path === "status") return after === "staged";
  return path === "id" && args !== undefined;
}

type ValueFormatter = (value: unknown) => string;

const PRICE_NAMES: Record<string, string> = {
  price_pro: "Pro plan",
  price_starter: "Starter plan",
  price_enterprise: "Enterprise plan",
};

const PLAN_NAMES: Record<string, string> = {
  pro: "Pro plan",
  starter: "Starter plan",
  enterprise: "Enterprise plan",
};

const CHARGE_STATUS: Record<string, string> = {
  succeeded: "Paid",
  refunded: "Refunded",
  pending: "Pending",
  failed: "Failed",
};

const ISSUE_STATE: Record<string, string> = {
  state_in_progress: "In progress",
  state_done: "Done",
  state_canceled: "Canceled",
  state_cancelled: "Canceled",
};

function rawValueText(value: unknown): string {
  if (value === undefined) return NO_OLD_VALUE;
  if (value === null) return "null";
  if (typeof value === "string") return value;
  if (typeof value === "number" || typeof value === "boolean") {
    return String(value);
  }
  try {
    return JSON.stringify(value);
  } catch {
    return String(value);
  }
}

function formatCents(value: unknown): string {
  const cents = typeof value === "string" ? Number(value) : value;
  if (typeof cents === "number" && Number.isFinite(cents)) {
    return formatUsd(cents / 100);
  }
  return rawValueText(value);
}

function formatDollars(value: unknown): string {
  const dollars = typeof value === "string" ? Number(value) : value;
  if (typeof dollars === "number" && Number.isFinite(dollars)) {
    return formatUsd(dollars);
  }
  return rawValueText(value);
}

function formatLookup(table: Record<string, string>): ValueFormatter {
  return (value) =>
    typeof value === "string" && table[value] !== undefined
      ? table[value]!
      : rawValueText(value);
}

function formatTitleWord(value: unknown): string {
  if (typeof value !== "string" || value.length === 0) return rawValueText(value);
  return value.charAt(0).toUpperCase() + value.slice(1);
}

function formatDuration(value: unknown): string {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    return rawValueText(value);
  }
  if (value >= 1000 && value % 1000 === 0) {
    const seconds = value / 1000;
    return `${seconds} ${seconds === 1 ? "second" : "seconds"}`;
  }
  return `${value} ms`;
}

/** Readable form of a snake_case value: `requested_by_customer`. */
function formatWords(value: unknown): string {
  if (typeof value !== "string") return rawValueText(value);
  return formatTitleWord(value.replace(/_/g, " "));
}

/** The new price of each subscription item. */
function formatItems(value: unknown): string {
  if (!Array.isArray(value)) return rawValueText(value);
  const prices = value.map((item) =>
    typeof item === "object" && item !== null
      ? (item as { price?: unknown }).price
      : undefined,
  );
  return prices.length > 0 &&
    prices.every((price) => typeof price === "string")
    ? prices.map(formatLookup(PRICE_NAMES)).join(", ")
    : rawValueText(value);
}

/** A staged handle has no real id until the step it points to has run. */
function formatReference(value: unknown): string {
  return typeof value === "string" && value.startsWith("staged://")
    ? "Added when the refund runs"
    : rawValueText(value);
}

interface KnownField {
  label: string;
  format?: ValueFormatter;
}

const KNOWN_FIELDS: Record<string, KnownField> = {
  "items.data[0].price.unit_amount": {
    label: "Monthly price",
    format: formatCents,
  },
  "items.data[0].price.id": {
    label: "Price",
    format: formatLookup(PRICE_NAMES),
  },
  "items.data[0].id": { label: "Subscription item" },
  "subscription.plan": { label: "Plan", format: formatLookup(PLAN_NAMES) },
  "charge.amount_refunded": { label: "Amount refunded", format: formatCents },
  "charge.amount": { label: "Charge amount", format: formatCents },
  "charge.status": { label: "Charge status", format: formatLookup(CHARGE_STATUS) },
  "invoice.amount_paid": { label: "Amount paid", format: formatCents },
  "invoice.state": { label: "Invoice status" },
  items: { label: "New plan", format: formatItems },
  proration_behavior: { label: "Proration", format: formatWords },
  subscription: { label: "Subscription" },
  charge: { label: "Payment" },
  reason: { label: "Reason", format: formatWords },
  refund_reference: { label: "Refund reference", format: formatReference },
  id: { label: "Record" },
  stateId: { label: "Issue status", format: formatLookup(ISSUE_STATE) },
  to: { label: "To" },
  subject: { label: "Subject" },
  body: { label: "Message" },
  model: { label: "Model" },
  quality: { label: "Quality", format: formatTitleWord },
  duration: { label: "Duration", format: formatDuration },
  count: { label: "Count" },
  prompt: { label: "Prompt" },
  amount: { label: "Amount", format: formatCents },
  "wallet.balanceUsd": { label: "Wallet balance", format: formatDollars },
};

export interface StepReferenceSource {
  stepKey: string;
  status?: StepStatus;
  productionResourceId?: string;
  symbolicHandle?: string;
}

/**
 * Replace `{{step_3.id}}` references (and a resolved symbolic handle) with the
 * production id stored on the step result after a merge (F5).
 */
export function resolveStepReferences<T>(
  value: T,
  steps: readonly StepReferenceSource[],
): T {
  if (typeof value === "string") {
    const source: string = value;
    let text: string = source;
    for (const step of steps) {
      if (!step.productionResourceId) continue;
      text = text
        .split(`{{${step.stepKey}.id}}`)
        .join(step.productionResourceId);
      if (step.symbolicHandle) {
        text = text.split(step.symbolicHandle).join(step.productionResourceId);
      }
    }
    return text as unknown as T;
  }
  if (Array.isArray(value)) {
    return value.map((item) =>
      resolveStepReferences(item, steps),
    ) as T;
  }
  if (value !== null && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return Object.fromEntries(
      Object.entries(record).map(([key, item]) => [
        key,
        resolveStepReferences(item, steps),
      ]),
    ) as T;
  }
  return value;
}

function snapshotValueMap(
  connector: string,
  snapshots: readonly ReadSnapshot[] | undefined,
): Map<string, unknown> {
  const map = new Map<string, unknown>();
  for (const snapshot of snapshots ?? []) {
    if (snapshot.connector && snapshot.connector !== connector) continue;
    try {
      const parsed: unknown = JSON.parse(snapshot.watchedValuesJson);
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        for (const [path, value] of Object.entries(
          parsed as Record<string, unknown>,
        )) {
          map.set(path, value);
        }
      }
    } catch {
      // An unreadable snapshot falls back to the step's own `before`.
    }
  }
  return map;
}

export interface StepCopyStep extends StepReferenceSource {
  connector: string;
  action: string;
  args?: Record<string, unknown>;
  diff?: readonly SemanticDiffEntry[];
}

export interface StepValueLine {
  /** Raw diff path, kept for unknown fields. */
  path: string;
  /** Plain label, or the raw path for an unknown field. */
  label: string;
  /** Old value: what the agent saw when it looked. */
  before: string;
  /** New value: what the agent wants, or the step result after a merge. */
  after: string;
  /** True when the field has a known label; false when shown raw. */
  known: boolean;
}

export interface PresentStepValuesInput extends StepCopyStep {
  /** Read snapshots of the PR: the old value comes from `watchedValuesJson`. */
  readSnapshots?: readonly ReadSnapshot[];
  /** Every step of the plan, used to resolve `{{step_3.id}}` after a merge. */
  steps?: readonly StepReferenceSource[];
}

/**
 * Present a step's old and new values.
 *
 * Known fields become plain labels and formatted values; unknown fields keep
 * their raw path and raw value. The old value prefers the read snapshot
 * captured when the agent looked (F3); after a merge, references in the new
 * value come from the step result instead of the `sandboxProduction` table (F5).
 */
export function presentStepValues(input: PresentStepValuesInput): StepValueLine[] {
  const snapshots = snapshotValueMap(input.connector, input.readSnapshots);
  const resultSources = input.steps ?? [input];

  const entries: SemanticDiffEntry[] =
    input.diff && input.diff.length > 0
      ? [...input.diff]
      : input.args
        ? Object.entries(input.args).map(([path, value]) => ({
            path,
            before: undefined,
            after: value,
          }))
        : [];

  const lines: StepValueLine[] = [];
  for (const entry of entries) {
    if (HIDDEN_PATHS.has(entry.path)) continue;
    if (isOverlayField(entry.path, entry.after, input.args)) continue;
    const known = KNOWN_FIELDS[entry.path];
    const beforeSource = snapshots.has(entry.path)
      ? snapshots.get(entry.path)
      : entry.before;
    const afterSource =
      entry.after !== undefined ? entry.after : input.args?.[entry.path];
    const before = resolveStepReferences(beforeSource, resultSources);
    const after = resolveStepReferences(afterSource, resultSources);
    lines.push({
      path: entry.path,
      label: known?.label ?? entry.path,
      before: known?.format ? known.format(before) : rawValueText(before),
      after: known?.format ? known.format(after) : rawValueText(after),
      known: known !== undefined,
    });
  }
  return lines;
}

/* -------------------------------------------------------------------------- */
/* Inline editing                                                           */
/* -------------------------------------------------------------------------- */

const HEDRA_EDITABLE_FIELDS = ["quality", "count", "prompt"] as const;
const EMAIL_EDITABLE_FIELDS = ["to", "subject", "body"] as const;

export function isHedraStep(step: { connector: string; action: string }): boolean {
  return (
    step.connector === "hedra" ||
    step.action.startsWith("hedra.") ||
    step.action.includes("hedra")
  );
}

export function isEmailStep(step: { connector: string; action: string }): boolean {
  return (
    step.connector === "email" ||
    step.connector === "resend" ||
    step.connector === "gmail" ||
    step.action.includes("emails.send") ||
    step.action.includes("messages.send")
  );
}

/**
 * Fields a reviewer may edit in place: quality, count and prompt on a Hedra
 * step; to, subject and body on an email step. Only fields present in the
 * step's arguments are offered.
 */
export function editableFieldsForStep(step: {
  connector: string;
  action: string;
  args?: Record<string, unknown>;
}): string[] {
  if (!step.args) return [];
  const candidates = isHedraStep(step)
    ? HEDRA_EDITABLE_FIELDS
    : isEmailStep(step)
      ? EMAIL_EDITABLE_FIELDS
      : [];
  return candidates.filter((field) =>
    Object.prototype.hasOwnProperty.call(step.args, field),
  );
}

/* -------------------------------------------------------------------------- */
/* Cost                                                                       */
/* -------------------------------------------------------------------------- */

export type StepPriceLabel = "Simulated" | "Hedra estimate";

export interface StepCostEstimate {
  costUsd: number;
  label: StepPriceLabel;
}

export type HedraMedia = "video" | "image" | "audio";

export interface HedraStepPriceInput {
  action: string;
  media: HedraMedia;
  model: string;
  quality?: string;
  durationMs?: number;
  count: number;
}

export type HedraStepPriceEstimator = (
  input: HedraStepPriceInput,
) => StepCostEstimate;

/** Structural subset of `@sikto/registry`'s `HedraPriceSource`. */
export interface HedraPriceSourceLike {
  source: "simulated" | "live";
  estimate(request: {
    action: string;
    media: HedraMedia;
    model: string;
    quality?: string;
    durationMs?: number;
    count?: number;
  }): { totalCostUsd: number };
}

const HEDRA_DEFAULT_MODELS: Record<HedraMedia, string> = {
  video: "veo-3",
  image: "gpt-image-2",
  audio: "elevenlabs-v3",
};

const HEDRA_DEFAULT_QUALITY: Record<HedraMedia, string> = {
  video: "standard",
  image: "medium",
  audio: "standard",
};

const HEDRA_DEFAULT_DURATION_MS = 4000;

interface FixturePriceModel {
  unit: "second" | "job";
  prices: Record<string, number>;
}

/**
 * Fallback fixture prices, identical to the `@sikto/registry` Hedra table, so
 * `@sikto/ui` stays free of a registry import. Web passes a registry-backed
 * estimator through `createStepPriceEstimator` instead.
 */
const HEDRA_FIXTURE_PRICING: Record<HedraMedia, Record<string, FixturePriceModel>> = {
  video: {
    "veo-3": { unit: "second", prices: { fast: 0.15, standard: 0.4 } },
    "seedance-20": {
      unit: "second",
      prices: { fast: 0.1714, standard: 0.2143 },
    },
  },
  image: {
    "gpt-image-2": {
      unit: "job",
      prices: { low: 0.006, medium: 0.0528, high: 0.2108 },
    },
  },
  audio: {
    "elevenlabs-v3": {
      unit: "second",
      prices: { standard: 0.0015, high: 0.0015 },
    },
  },
};

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100;
}

export function hedraMediaFor(
  action: string,
  args: Record<string, unknown>,
): HedraMedia {
  if (args.media === "video" || args.media === "image" || args.media === "audio") {
    return args.media;
  }
  if (typeof args.model === "string") {
    for (const media of ["video", "image", "audio"] as const) {
      if (
        Object.prototype.hasOwnProperty.call(
          HEDRA_FIXTURE_PRICING[media],
          args.model,
        )
      ) {
        return media;
      }
    }
  }
  if (/audio|voice/i.test(action)) return "audio";
  if (/image/i.test(action)) return "image";
  if (/video/i.test(action)) return "video";
  return "video";
}

/** Normalise a step's arguments into the request a Hedra price source takes. */
export function hedraStepPriceInput(step: {
  action: string;
  args: Record<string, unknown>;
}): HedraStepPriceInput {
  const media = hedraMediaFor(step.action, step.args);
  const model =
    typeof step.args.model === "string" && step.args.model.trim().length > 0
      ? step.args.model
      : HEDRA_DEFAULT_MODELS[media];
  const quality =
    typeof step.args.quality === "string" ? step.args.quality : undefined;
  const durationMs =
    typeof step.args.duration === "number" &&
    Number.isFinite(step.args.duration) &&
    step.args.duration > 0
      ? step.args.duration
      : undefined;
  const count =
    typeof step.args.count === "number" &&
    Number.isFinite(step.args.count) &&
    step.args.count >= 1
      ? Math.floor(step.args.count)
      : 1;
  return {
    action: step.action,
    media,
    model,
    ...(quality !== undefined ? { quality } : {}),
    ...(durationMs !== undefined ? { durationMs } : {}),
    count,
  };
}

/** Fixture-backed estimator, labelled `Simulated`. */
export const simulatedHedraStepPriceEstimator: HedraStepPriceEstimator = (
  input,
) => {
  const models = HEDRA_FIXTURE_PRICING[input.media];
  const model = models[input.model] ?? Object.values(models)[0]!;
  const quality = input.quality ?? HEDRA_DEFAULT_QUALITY[input.media];
  const rate =
    model.prices[quality] ?? Math.max(...Object.values(model.prices));
  const durationMs =
    input.durationMs !== undefined && input.durationMs > 0
      ? input.durationMs
      : HEDRA_DEFAULT_DURATION_MS;
  const units = model.unit === "second" ? durationMs / 1000 : 1;
  const unitCostUsd = roundUsd(rate * units);
  return {
    costUsd: roundUsd(unitCostUsd * input.count),
    label: "Simulated",
  };
};

/**
 * Adapt a registry-like Hedra price source (`HEDRA_FIXTURE_PRICE_SOURCE` or a
 * live Estimate API client) into a step estimator. A live source is labelled
 * `Hedra estimate`; a simulated one is labelled `Simulated`.
 */
export function createStepPriceEstimator(
  source: HedraPriceSourceLike,
): HedraStepPriceEstimator {
  return (input) => {
    const quote = source.estimate({
      action: input.action,
      media: input.media,
      model: input.model,
      ...(input.quality !== undefined ? { quality: input.quality } : {}),
      ...(input.durationMs !== undefined
        ? { durationMs: input.durationMs }
        : {}),
      count: input.count,
    });
    return {
      costUsd: roundUsd(quote.totalCostUsd),
      label: source.source === "live" ? "Hedra estimate" : "Simulated",
    };
  };
}

export interface CostableStep {
  stepKey: string;
  connector: string;
  action: string;
  args?: Record<string, unknown>;
  omitted?: boolean;
  dependsOnStepKeys?: readonly string[];
  estimatedCostUsd?: number;
  priceLabel?: StepPriceLabel;
}

/**
 * Estimated cost of one step in USD.
 *
 * Hedra steps are priced from their current arguments, so editing quality,
 * duration or count changes the cost immediately. Other steps use the stored
 * estimate, or the Stripe refund fee when only the amount is known.
 */
export function estimateStepCost(
  step: CostableStep,
  estimateHedra?: HedraStepPriceEstimator,
): StepCostEstimate | undefined {
  if (isHedraStep(step)) {
    const args = step.args;
    if (!args) {
      return typeof step.estimatedCostUsd === "number"
        ? {
            costUsd: roundUsd(step.estimatedCostUsd),
            label: step.priceLabel ?? "Simulated",
          }
        : undefined;
    }
    const estimate = (estimateHedra ?? simulatedHedraStepPriceEstimator)(
      hedraStepPriceInput({ action: step.action, args }),
    );
    return {
      costUsd: roundUsd(estimate.costUsd),
      label: estimate.label,
    };
  }
  if (typeof step.estimatedCostUsd === "number") {
    return {
      costUsd: roundUsd(step.estimatedCostUsd),
      label: step.priceLabel ?? "Simulated",
    };
  }
  if (
    step.connector === "stripe" &&
    step.action === "refunds.create" &&
    typeof step.args?.amount === "number" &&
    Number.isFinite(step.args.amount)
  ) {
    return {
      costUsd: roundUsd((step.args.amount / 100) * 0.029 + 0.3),
      label: "Simulated",
    };
  }
  return undefined;
}

/** What the plan cost is: Hedra jobs are bought, a refund only loses a fee. */
export function planCostName(
  steps: readonly { connector: string; action: string }[],
): "Total" | "Stripe fee" {
  return steps.some(isHedraStep) ? "Total" : "Stripe fee";
}

export interface PlanCostSummary {
  totalUsd: number;
  label: StepPriceLabel;
}

/**
 * Total cost of the steps that are not left out, and the label for it. A
 * step that waits for a left-out step is skipped by the merge, so it is not
 * paid for and not counted. The label is `Hedra estimate` only when every
 * priced step came from Hedra estimates; a mixed or fixture plan stays
 * `Simulated`.
 */
export function summarizePlanCost(
  steps: readonly CostableStep[],
  estimateHedra?: HedraStepPriceEstimator,
): PlanCostSummary {
  const blocked = blockedStepKeys(steps);
  let total = 0;
  const labels: StepPriceLabel[] = [];
  for (const step of steps) {
    if (blocked.has(step.stepKey)) continue;
    const cost = estimateStepCost(step, estimateHedra);
    if (!cost) continue;
    total += cost.costUsd;
    labels.push(cost.label);
  }
  const label: StepPriceLabel =
    labels.length > 0 && labels.every((entry) => entry === "Hedra estimate")
      ? "Hedra estimate"
      : "Simulated";
  return { totalUsd: roundUsd(total), label };
}

/* -------------------------------------------------------------------------- */
/* Dependencies (F4)                                                        */
/* -------------------------------------------------------------------------- */

export interface DependentStep {
  stepKey: string;
  orderIndex?: number;
  dependsOnStepKeys?: readonly string[];
  omitted?: boolean;
}

/**
 * Steps that wait for `stepKey`, directly or transitively, ordered leaves
 * first (highest `orderIndex` first). Leaving a step out must omit these
 * before it, because Convex refuses to leave out a step that others depend on.
 */
export function dependentStepKeys(
  steps: readonly DependentStep[],
  stepKey: string,
): string[] {
  const descendants = new Set<string>();
  let grew = true;
  while (grew) {
    grew = false;
    for (const step of steps) {
      if (step.stepKey === stepKey || descendants.has(step.stepKey)) continue;
      const dependsOn = step.dependsOnStepKeys ?? [];
      if (
        dependsOn.some(
          (key) => key === stepKey || descendants.has(key),
        )
      ) {
        descendants.add(step.stepKey);
        grew = true;
      }
    }
  }
  return steps
    .filter((step) => descendants.has(step.stepKey))
    .sort((a, b) => (b.orderIndex ?? 0) - (a.orderIndex ?? 0))
    .map((step) => step.stepKey);
}

/** Order to omit steps in: leaves first, the chosen step last. */
export function omitStepOrder(
  steps: readonly DependentStep[],
  stepKey: string,
): string[] {
  return [...dependentStepKeys(steps, stepKey), stepKey];
}

/**
 * Steps that will not run: every left-out step and every step that waits for
 * one, directly or transitively. A merge skips these, so they are not paid
 * for.
 */
export function blockedStepKeys(steps: readonly DependentStep[]): Set<string> {
  const blocked = new Set<string>();
  for (const step of steps) {
    if (step.omitted) blocked.add(step.stepKey);
  }
  let grew = true;
  while (grew) {
    grew = false;
    for (const step of steps) {
      if (blocked.has(step.stepKey)) continue;
      if (
        (step.dependsOnStepKeys ?? []).some((key) => blocked.has(key))
      ) {
        blocked.add(step.stepKey);
        grew = true;
      }
    }
  }
  return blocked;
}

/**
 * Left-out dependencies (direct or transitive) of a step, the deepest
 * left-out ancestor first. Empty when the step can run or be put back.
 */
export function blockedDependencies(
  steps: readonly DependentStep[],
  stepKey: string,
): string[] {
  const target = steps.find((step) => step.stepKey === stepKey);
  if (!target) return [];
  const visit = (key: string, trail: Set<string>): string[] => {
    if (trail.has(key)) return [];
    const dependency = steps.find((step) => step.stepKey === key);
    if (!dependency) return [];
    const nextTrail = new Set(trail);
    nextTrail.add(key);
    const ancestors = (dependency.dependsOnStepKeys ?? []).flatMap((parent) =>
      visit(parent, nextTrail),
    );
    return dependency.omitted ? [...ancestors, key] : ancestors;
  };
  const found = (target.dependsOnStepKeys ?? []).flatMap((dependency) =>
    visit(dependency, new Set()),
  );
  return [...new Set(found)];
}

/* -------------------------------------------------------------------------- */
/* Recovery                                                                   */
/* -------------------------------------------------------------------------- */

function joinNumbers(numbers: readonly number[]): string {
  if (numbers.length <= 1) return numbers.map(String).join("");
  return `${numbers.slice(0, -1).join(", ")} and ${numbers[numbers.length - 1]}`;
}

/**
 * Sentence naming the steps that already finished before a recovery PR, so a
 * reviewer knows they are not paid for again. `null` when none finished.
 */
export function describeRecoveryFinished(
  steps: readonly { stepKey: string; status?: StepStatus }[],
): string | null {
  const numbers = steps
    .filter((step) => step.status === "SUCCEEDED")
    .map((step) => stepNumber(step.stepKey))
    .filter((value): value is number => value !== undefined)
    .sort((a, b) => a - b);
  if (numbers.length === 0) return null;
  return numbers.length === 1
    ? `Step ${numbers[0]} is finished and will not be paid for again.`
    : `Steps ${joinNumbers(numbers)} are finished and will not be paid for again.`;
}

/* -------------------------------------------------------------------------- */
/* Output                                                                     */
/* -------------------------------------------------------------------------- */

/** A run without a key has a placeholder link that opens nothing. */
export function isSimulatedOutput(url: string | undefined): boolean {
  return (url ?? "").startsWith("https://simulated.hedra.invalid/");
}
