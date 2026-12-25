/**
 * Read side of the per-change-set hash chained audit ledger.
 *
 * Writes go through `recordAuditEvent` (`convex/lib/auditOps.ts`) inside the
 * mutation that causes the event, so the event and the state change commit
 * atomically.
 */

import { v } from "convex/values";

import { verifyAuditChain, type AuditEntry } from "@sikto/core";

import { query } from "./_generated/server";
import {
  assertActorCanAccessChangeSet,
  resolveActorContext,
} from "./lib/auth";

/**
 * Recompute and verify the whole hash chain of one change set.
 *
 * Returns `valid: true` when every entry links to its predecessor and every
 * `entryHash` matches its recomputed value.
 */
export const verifyAuditLedger = query({
  args: {
    changeSetId: v.id("changeSets"),
    orgId: v.optional(v.string()),
    demoSessionId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const changeSet = await ctx.db.get(args.changeSetId);
    if (!changeSet) return null;

    const actor = await resolveActorContext(ctx, {
      orgId: args.orgId ?? changeSet.orgId,
      demoSessionId: args.demoSessionId,
    });
    assertActorCanAccessChangeSet(actor, changeSet);

    const rows = await ctx.db
      .query("auditLedger")
      .withIndex("by_changeSet_time", (q) =>
        q.eq("changeSetId", args.changeSetId),
      )
      .order("asc")
      .collect();

    const entries: AuditEntry[] = rows.map((row) => ({
      eventType: row.eventType,
      payloadHash: row.payloadHash,
      prevEntryHash: row.prevEntryHash,
      entryHash: row.entryHash,
      timestamp: row.timestamp,
    }));
    const verification = verifyAuditChain(entries);
    const head = entries[entries.length - 1];

    return {
      changeSetId: changeSet._id,
      valid: verification.valid,
      entryCount: entries.length,
      headHash: head?.entryHash ?? null,
      ...(verification.brokenAt !== undefined
        ? { brokenAt: verification.brokenAt }
        : {}),
      ...(verification.reason !== undefined
        ? { reason: verification.reason }
        : {}),
    };
  },
});
