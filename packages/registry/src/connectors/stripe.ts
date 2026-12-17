/**
 * Stripe connector manifest (`@sikto/registry/stripe`).
 *
 * Key semantics:
 *   - `subscriptions.update` is conditional: `proration_behavior: "none"` is
 *     Tier 1 (`REVERSIBLE`), any proration is Tier 3 (`IRREVERSIBLE_OUTBOX`).
 *   - `invoices.create` creates a native draft (Tier 2).
 *   - `refunds.create` is Tier 3 and explicitly warns that the processing fee
 *     (2.9% + $0.30) is not returned.
 *   - Watched CAS fields come from expanded Charge/PaymentIntent fields, never
 *     from `Invoice.updated`.
 */

import { readWatchedField } from "@sikto/core";

import type { ActionCapabilitySpec, ConnectorManifest } from "../types.js";

export const STRIPE_MANIFEST_VERSION = "1.0.0";
export const STRIPE_FEE_WARNING =
  "Stripe processing fee (2.9% + $0.30) is not returned on refunds.";

/** Processing fee lost on a refund, in USD, from an amount in cents. */
export function stripeRefundFeeUsd(amountCents: number): number {
  return Math.round(((amountCents / 100) * 0.029 + 0.3) * 100) / 100;
}

function formatUsd(cents: number): string {
  return `$${(cents / 100).toFixed(2)}`;
}

function renameArg(
  raw: Record<string, unknown>,
  from: string,
  to: string,
): Record<string, unknown> {
  const { [from]: value, ...rest } = raw;
  if (value !== undefined && rest[to] === undefined) {
    return { ...rest, [to]: value };
  }
  return { ...rest };
}

const subscriptionsUpdate: ActionCapabilitySpec = {
  action: "subscriptions.update",
  mode: "WRITE",
  reversibilityTier: (args) =>
    args.proration_behavior === "none"
      ? "REVERSIBLE"
      : "IRREVERSIBLE_OUTBOX",
  idempotencyStrategy: "HEADER_KEY",
  watchedCasFields: ["items.data[0].price.id"],
  inverseTemplate: {
    action: "subscriptions.update",
    mapArgsFromBefore: (before) => {
      const itemId = readWatchedField(before, "items.data[0].id");
      const priceId = readWatchedField(before, "items.data[0].price.id");
      const subscription = readWatchedField(before, "id");
      const item: Record<string, unknown> = {};
      if (itemId !== undefined) item.id = itemId;
      if (priceId !== undefined) item.price = priceId;
      const args: Record<string, unknown> = {
        items: [item],
        proration_behavior: "none",
      };
      if (typeof subscription === "string") args.subscription = subscription;
      return args;
    },
  },
  estimateBlastRadius: (before, args) => {
    const subscription =
      typeof args.subscription === "string"
        ? args.subscription
        : readWatchedField(before, "id");
    const price = readWatchedField(args, "items[0].price");
    const proration =
      typeof args.proration_behavior === "string"
        ? args.proration_behavior
        : "default";
    return {
      affectedRecords: 1,
      summary: `Update Stripe subscription ${typeof subscription === "string" ? subscription : "(unknown)"} to price ${typeof price === "string" ? price : "unchanged"} (proration_behavior: ${proration}).`,
    };
  },
};

const invoicesRetrieve: ActionCapabilitySpec = {
  action: "invoices.retrieve",
  mode: "READ",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "HEADER_KEY",
  watchedCasFields: ["charge.status", "charge.amount_refunded"],
  estimateBlastRadius: (_before, args) => ({
    affectedRecords: 1,
    summary: `Read Stripe invoice ${typeof args.invoice === "string" ? args.invoice : "(unknown)"}.`,
  }),
};

const chargesRetrieve: ActionCapabilitySpec = {
  action: "charges.retrieve",
  mode: "READ",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "HEADER_KEY",
  watchedCasFields: ["charge.status", "charge.amount_refunded"],
  estimateBlastRadius: (_before, args) => ({
    affectedRecords: 1,
    summary: `Read Stripe charge ${typeof args.charge === "string" ? args.charge : "(unknown)"}.`,
  }),
};

const invoicesCreate: ActionCapabilitySpec = {
  action: "invoices.create",
  mode: "WRITE",
  reversibilityTier: "NATIVE_DRAFT",
  idempotencyStrategy: "HEADER_KEY",
  watchedCasFields: ["charge.status", "charge.amount_refunded"],
  estimateBlastRadius: (_before, args) => ({
    affectedRecords: 1,
    summary: `Create draft Stripe invoice for customer ${typeof args.customer === "string" ? args.customer : "(unknown)"}.`,
  }),
};

const refundsCreate: ActionCapabilitySpec = {
  action: "refunds.create",
  mode: "WRITE",
  reversibilityTier: "IRREVERSIBLE_OUTBOX",
  idempotencyStrategy: "HEADER_KEY",
  watchedCasFields: ["charge.status", "charge.amount_refunded"],
  commitBarrier: true,
  lossyWarning: STRIPE_FEE_WARNING,
  estimateBlastRadius: (before, args) => {
    const amount = typeof args.amount === "number" ? args.amount : undefined;
    const charge =
      typeof args.charge === "string"
        ? args.charge
        : readWatchedField(before, "charge.id");
    const usd = amount !== undefined ? formatUsd(amount) : "(amount not set)";
    const estimate: {
      affectedRecords: number;
      estimatedCostUsd?: number;
      summary: string;
    } = {
      affectedRecords: 1,
      summary: `Refund ${usd} on Stripe charge ${typeof charge === "string" ? charge : "(unknown)"}; Stripe fee (2.9% + $0.30) is not returned.`,
    };
    if (amount !== undefined) estimate.estimatedCostUsd = stripeRefundFeeUsd(amount);
    return estimate;
  },
};

export const stripeManifest: ConnectorManifest = {
  connector: "stripe",
  version: STRIPE_MANIFEST_VERSION,
  mcpToolBindings: {
    stripe_subscriptions_update: {
      canonicalAction: "subscriptions.update",
      mapArgs: (raw) => renameArg(raw, "subscription_id", "subscription"),
    },
    stripe_invoices_retrieve: { canonicalAction: "invoices.retrieve" },
    stripe_charges_retrieve: { canonicalAction: "charges.retrieve" },
    stripe_invoices_create: {
      canonicalAction: "invoices.create",
      mapArgs: (raw) => renameArg(raw, "customer_id", "customer"),
    },
    stripe_refunds_create: {
      canonicalAction: "refunds.create",
      mapArgs: (raw) =>
        renameArg(renameArg(raw, "charge_id", "charge"), "amount_cents", "amount"),
    },
  },
  actions: {
    "subscriptions.update": subscriptionsUpdate,
    "invoices.retrieve": invoicesRetrieve,
    "charges.retrieve": chargesRetrieve,
    "invoices.create": invoicesCreate,
    "refunds.create": refundsCreate,
  },
};

export default stripeManifest;
