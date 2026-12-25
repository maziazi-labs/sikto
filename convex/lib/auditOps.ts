/**
 * Per-change-set hash chained audit ledger writer.
 *
 * Every entry commits to its predecessor *within the same `changeSetId`*, so
 * two change sets never contend on a shared chain head (no cross-PR OCC
 * conflicts). The hashing itself lives in `@sikto/core`; this helper only
 * links the next entry to the stored head.
 */

import { buildAuditEntry } from "@sikto/core";

import type { Id } from "../_generated/dataModel";
import type { MutationCtx } from "../_generated/server";

export const AUDIT_EVENT_TYPES = [
  "STAGED",
  "EDITED",
  "APPROVED",
  "CONFLICT",
  "CONFLICT_RESOLVED",
  "STEP_SUCCEEDED",
  "STEP_FAILED",
  "MERGED",
  "COMMIT_FAILED",
  "RECOVERY_SPAWNED",
  "REVERT_SYNTHESIZED",
  "RECONCILED",
] as const;

export type AuditEventType = (typeof AUDIT_EVENT_TYPES)[number];

export interface RecordAuditEventInput {
  readonly orgId: string;
  readonly changeSetId: Id<"changeSets">;
  readonly eventType: AuditEventType;
  /**
   * Canonicalized and hashed into `payloadHash`. Never put step args, emails,
   * or other customer data here: only ids, statuses, and hashes.
   */
  readonly payload: unknown;
}

/**
 * Append one event to the chain of `input.changeSetId`.
 *
 * The timestamp is clamped to the head's timestamp so a backwards clock step
 * can never reorder the chain (the ledger is read by `timestamp`).
 */
export async function recordAuditEvent(
  ctx: Pick<MutationCtx, "db">,
  input: RecordAuditEventInput,
): Promise<{ entryHash: string }> {
  const head = await ctx.db
    .query("auditLedger")
    .withIndex("by_changeSet_time", (q) =>
      q.eq("changeSetId", input.changeSetId),
    )
    .order("desc")
    .first();

  const entry = buildAuditEntry({
    ...(head ? { prevEntryHash: head.entryHash } : {}),
    eventType: input.eventType,
    payload: input.payload,
    timestamp: Math.max(Date.now(), head?.timestamp ?? 0),
  });

  await ctx.db.insert("auditLedger", {
    orgId: input.orgId,
    changeSetId: input.changeSetId,
    eventType: entry.eventType,
    payloadHash: entry.payloadHash,
    prevEntryHash: entry.prevEntryHash,
    entryHash: entry.entryHash,
    timestamp: entry.timestamp,
  });
  return { entryHash: entry.entryHash };
}
