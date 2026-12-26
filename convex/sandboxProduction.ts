/**
 * Simulated production state for Sandbox Mode.
 *
 * A visitor's second browser tab acts as "production": editing a record here
 * mutates the live read-set that the CAS pre-flight compares against the
 * agent's snapshots. Records are strictly scoped to `demoSessionId`; there is
 * no Workspace Mode access.
 */

import { v } from "convex/values";

import {
  mutation,
  query,
  type MutationCtx,
  type QueryCtx,
} from "./_generated/server";
import { DEMO_ORG_ID, resolveActorContext } from "./lib/auth";
import {
  HEDRA_WALLET_CONNECTOR,
  HEDRA_WALLET_FIELD,
  HEDRA_WALLET_RESOURCE_ID,
  HEDRA_WALLET_RESOURCE_TYPE,
  HEDRA_WALLET_STARTING_BALANCE_USD,
} from "./lib/commitDagOps";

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

/** Simulated Hedra API wallet, shared by both Sandbox scenarios. */
export const HEDRA_WALLET_PRODUCTION: {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly fields: Readonly<Record<string, string | number | boolean>>;
} = {
  connector: HEDRA_WALLET_CONNECTOR,
  resourceType: HEDRA_WALLET_RESOURCE_TYPE,
  resourceId: HEDRA_WALLET_RESOURCE_ID,
  fields: {
    [HEDRA_WALLET_FIELD]: HEDRA_WALLET_STARTING_BALANCE_USD,
  },
};

/** Initial simulated production records of every Sandbox session. */
export const SANDBOX_PRODUCTION_RECORDS = [
  ...DOUBLE_BILLING_PRODUCTION,
  HEDRA_WALLET_PRODUCTION,
] as const;

/**
 * Insert every missing default record once per visitor. Existing rows keep
 * their edited values, and older sessions that only have the Double-Billing
 * records receive the Hedra wallet on their next seed.
 */
export async function ensureProductionSeeded(
  ctx: MutationCtx,
  demoSessionId: string,
): Promise<void> {
  const existing = await ctx.db
    .query("sandboxProduction")
    .withIndex("by_session", (q) => q.eq("demoSessionId", demoSessionId))
    .collect();
  const existingKeys = new Set(
    existing.map(
      (row) =>
        `${row.connector}\u0000${row.resourceType}\u0000${row.resourceId}`,
    ),
  );
  const now = Date.now();
  for (const record of SANDBOX_PRODUCTION_RECORDS) {
    const key = `${record.connector}\u0000${record.resourceType}\u0000${record.resourceId}`;
    if (existingKeys.has(key)) continue;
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

/** Current simulated Hedra wallet balance, or the starting balance if absent. */
export async function loadHedraWalletBalance(
  ctx: QueryCtx | MutationCtx,
  demoSessionId: string,
): Promise<number> {
  const row = await ctx.db
    .query("sandboxProduction")
    .withIndex("by_session_resource", (q) =>
      q
        .eq("demoSessionId", demoSessionId)
        .eq("connector", HEDRA_WALLET_CONNECTOR)
        .eq("resourceType", HEDRA_WALLET_RESOURCE_TYPE)
        .eq("resourceId", HEDRA_WALLET_RESOURCE_ID),
    )
    .unique();
  if (!row) return HEDRA_WALLET_STARTING_BALANCE_USD;
  try {
    const fields = JSON.parse(row.fieldsJson) as Record<string, unknown>;
    const value = fields[HEDRA_WALLET_FIELD];
    return typeof value === "number" ? value : HEDRA_WALLET_STARTING_BALANCE_USD;
  } catch {
    return HEDRA_WALLET_STARTING_BALANCE_USD;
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
