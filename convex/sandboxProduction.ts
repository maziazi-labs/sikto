/**
 * Simulated production state for Sandbox Mode.
 *
 * A visitor's second browser tab acts as "production": editing a record here
 * mutates the live read-set that the CAS pre-flight compares against the
 * agent's snapshots. Records are strictly scoped to `demoSessionId`; there is
 * no Workspace Mode access.
 */

import { v } from "convex/values";

import { mutation, query, type MutationCtx } from "./_generated/server";
import { DEMO_ORG_ID, resolveActorContext } from "./lib/auth";

export const PRODUCTION_FIELD_VALUE = v.union(
  v.string(),
  v.number(),
  v.boolean(),
);

/** Initial simulated SaaS records of the Double-Billing scenario. */
export const DOUBLE_BILLING_PRODUCTION: readonly {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly fields: Readonly<Record<string, string | number | boolean>>;
}[] = [
  {
    connector: "stripe",
    resourceType: "subscription",
    resourceId: "sub_acme_pro",
    fields: {
      "subscription.plan": "pro",
      "subscription.seats": 5,
    },
  },
  {
    connector: "stripe",
    resourceType: "invoice",
    resourceId: "in_456",
    fields: {
      "invoice.state": "open",
      "invoice.amount_paid": 0,
    },
  },
  {
    connector: "stripe",
    resourceType: "charge",
    resourceId: "ch_456",
    fields: {
      "charge.amount_refunded": 0,
      "charge.status": "succeeded",
    },
  },
];

/** Insert the default records once per visitor; safe to call repeatedly. */
export async function ensureProductionSeeded(
  ctx: MutationCtx,
  demoSessionId: string,
): Promise<void> {
  const existing = await ctx.db
    .query("sandboxProduction")
    .withIndex("by_session", (q) => q.eq("demoSessionId", demoSessionId))
    .collect();
  if (existing.length > 0) return;

  const now = Date.now();
  for (const record of DOUBLE_BILLING_PRODUCTION) {
    const json = JSON.stringify(record.fields);
    await ctx.db.insert("sandboxProduction", {
      demoSessionId,
      connector: record.connector,
      resourceType: record.resourceType,
      resourceId: record.resourceId,
      fieldsJson: json,
      baselineJson: json,
      updatedAt: now,
    });
  }
}

export const getForSession = query({
  args: { demoSessionId: v.string() },
  handler: async (ctx, args) => {
    const actor = await resolveActorContext(ctx, {
      orgId: DEMO_ORG_ID,
      demoSessionId: args.demoSessionId,
    });
    const rows = await ctx.db
      .query("sandboxProduction")
      .withIndex("by_session", (q) =>
        q.eq("demoSessionId", actor.demoSessionId ?? ""),
      )
      .collect();
    return rows.map((row) => ({
      _id: row._id,
      connector: row.connector,
      resourceType: row.resourceType,
      resourceId: row.resourceId,
      fields: JSON.parse(row.fieldsJson) as Record<string, unknown>,
      baseline: JSON.parse(row.baselineJson) as Record<string, unknown>,
      updatedAt: row.updatedAt,
    }));
  },
});

export const seed = mutation({
  args: { demoSessionId: v.string() },
  handler: async (ctx, args) => {
    const actor = await resolveActorContext(ctx, {
      orgId: DEMO_ORG_ID,
      demoSessionId: args.demoSessionId,
    });
    await ensureProductionSeeded(ctx, actor.demoSessionId ?? "");
    return { demoSessionId: actor.demoSessionId };
  },
});

export const updateField = mutation({
  args: {
    demoSessionId: v.string(),
    connector: v.string(),
    resourceType: v.string(),
    resourceId: v.string(),
    field: v.string(),
    value: PRODUCTION_FIELD_VALUE,
  },
  handler: async (ctx, args) => {
    const actor = await resolveActorContext(ctx, {
      orgId: DEMO_ORG_ID,
      demoSessionId: args.demoSessionId,
    });
    const sessionId = actor.demoSessionId ?? "";
    await ensureProductionSeeded(ctx, sessionId);

    const row = await ctx.db
      .query("sandboxProduction")
      .withIndex("by_session_resource", (q) =>
        q
          .eq("demoSessionId", sessionId)
          .eq("connector", args.connector)
          .eq("resourceType", args.resourceType)
          .eq("resourceId", args.resourceId),
      )
      .unique();
    if (!row) {
      throw new Error(
        `Production resource "${args.resourceType}/${args.resourceId}" was not found.`,
      );
    }

    const baseline = JSON.parse(row.baselineJson) as Record<string, unknown>;
    if (!Object.prototype.hasOwnProperty.call(baseline, args.field)) {
      throw new Error(`Production field "${args.field}" is not editable.`);
    }
    if (typeof baseline[args.field] !== typeof args.value) {
      throw new Error(
        `Production field "${args.field}" expects ${typeof baseline[args.field]}.`,
      );
    }

    const fields = JSON.parse(row.fieldsJson) as Record<string, unknown>;
    fields[args.field] = args.value;
    await ctx.db.patch(row._id, {
      fieldsJson: JSON.stringify(fields),
      updatedAt: Date.now(),
    });
    return { field: args.field, value: args.value, updatedAt: Date.now() };
  },
});
