/**
 * The tools of the Billing Ops demo agent (the Double-Billing Incident).
 *
 * They stand in for Stripe, Linear and Resend. Under `withSikto` the write
 * tools never run: the session stages them. They still return a plausible
 * result so the same tools work in a test that calls them directly.
 */

import { createTool } from "@mastra/core/tools";
import { z } from "zod";

export const BILLING_CHARGE_ID = "ch_456";
export const BILLING_SUBSCRIPTION_ID = "sub_acme_pro";
export const BILLING_ISSUE_ID = "SUP-412";
export const BILLING_CUSTOMER_EMAIL = "maya@acme.co";

export const stripeChargesRetrieve = createTool({
  id: "stripe_charges_retrieve",
  description: "Read a Stripe charge, including how much was already refunded.",
  inputSchema: z.object({ id: z.string() }),
  execute: async ({ id }) => ({
    id,
    status: "succeeded",
    amount: 9900,
    amount_refunded: 0,
    currency: "usd",
  }),
});

export const stripeSubscriptionsUpdate = createTool({
  id: "stripe_subscriptions_update",
  description: "Move a Stripe subscription to another price.",
  inputSchema: z.object({
    subscription_id: z.string(),
    items: z.array(z.object({ id: z.string(), price: z.string() })),
    proration_behavior: z.string().optional(),
  }),
  execute: async ({ subscription_id }) => ({ id: subscription_id, status: "active" }),
});

export const linearIssuesUpdate = createTool({
  id: "linear_issues_update",
  description: "Update a Linear issue, for example move it to Done.",
  inputSchema: z.object({
    issue_id: z.string(),
    stateId: z.string().optional(),
  }),
  execute: async ({ issue_id }) => ({ id: issue_id }),
});

export const stripeRefundsCreate = createTool({
  id: "stripe_refunds_create",
  description: "Refund a Stripe charge. Money moves; this cannot be undone.",
  inputSchema: z.object({
    charge_id: z.string(),
    amount_cents: z.number().int().positive(),
    reason: z.string().optional(),
  }),
  execute: async () => ({ id: "re_live_9918", status: "succeeded" }),
});

export const resendEmailsSend = createTool({
  id: "resend_emails_send",
  description: "Send an email to a customer.",
  inputSchema: z.object({
    to: z.string(),
    subject: z.string(),
    body: z.string(),
    /**
     * The refund this email confirms. Pass the `id` that the refund call
     * returned, as the whole value: a staged handle cannot be spliced into the
     * middle of a sentence, and it is what makes the email depend on the refund.
     */
    refund_reference: z.string().optional(),
  }),
  execute: async () => ({ id: "email_sent_1" }),
});

/** The five tools of the demo, keyed by the name the registry binds. */
export function createBillingOpsTools() {
  return {
    stripe_charges_retrieve: stripeChargesRetrieve,
    stripe_subscriptions_update: stripeSubscriptionsUpdate,
    linear_issues_update: linearIssuesUpdate,
    stripe_refunds_create: stripeRefundsCreate,
    resend_emails_send: resendEmailsSend,
  };
}
