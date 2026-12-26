/**
 * Bounds for the public Sandbox Mode.
 *
 * Sandbox Mode is no-login, so `orgId: "demo-org"` data is capped:
 *   - each `demoSessionId` may hold at most 5 open change sets and 30 steps,
 *   - an hourly cron deletes sandbox data older than 24 hours.
 *
 * Workspace Mode rows (`orgId !== "demo-org"`) are never read or deleted by
 * the cleanup, and never counted by the per-session limits.
 */

import { ConvexError } from "convex/values";

import type { Doc } from "./_generated/dataModel";
import type { MutationCtx, QueryCtx } from "./_generated/server";
import { internalMutation } from "./_generated/server";
import { DEMO_ORG_ID } from "./lib/auth";

/** Sandbox rows older than this are deleted by the hourly cron. */
export const SANDBOX_RETENTION_MS = 24 * 60 * 60 * 1000;
/** At most this many non-terminal change sets per `demoSessionId`. */
export const MAX_SANDBOX_OPEN_CHANGE_SETS = 5;
/** At most this many steps across all change sets of one `demoSessionId`. */
export const MAX_SANDBOX_STEPS = 30;
/**
 * Deletion cap per hourly cleanup run, oldest first. A backlog drains over
 * the next runs instead of one mutation approaching Convex's read/write limit.
 */
export const MAX_CLEANUP_CHANGE_SETS_PER_RUN = 100;
/** Deletion cap for `sandboxProduction` rows per hourly cleanup run. */
export const MAX_CLEANUP_PRODUCTION_ROWS_PER_RUN = 100;
/** Introduced by issue #33; queried only when the deployed schema has it. */
export const SANDBOX_PRODUCTION_TABLE = "sandboxProduction";

/**
 * Typed application error for the per-session caps. Extends `ConvexError` so
 * the message survives the production deployment's server-error redaction and
 * reaches the UI, which renders `error.message` (and its text says
 * "Reset your sandbox" so a visitor knows what to do).
 */
export class SandboxLimitExceededError extends ConvexError<string> {
  constructor(message: string) {
    super(message);
    this.name = "SandboxLimitExceededError";
  }
}

const TERMINAL_CHANGE_SET_STATUSES: ReadonlySet<
  Doc<"changeSets">["status"]
> = new Set(["MERGED", "REJECTED"]);

/** MERGED and REJECTED are closed; every other status still holds budget. */
export function isOpenChangeSet(
  status: Doc<"changeSets">["status"],
): boolean {
  return !TERMINAL_CHANGE_SET_STATUSES.has(status);
}

async function loadSandboxSessionChangeSets(
  ctx: QueryCtx | MutationCtx,
  demoSessionId: string,
): Promise<Doc<"changeSets">[]> {
  const rows = await ctx.db
    .query("changeSets")
    .withIndex("by_session", (q) => q.eq("sessionId", demoSessionId))
    .collect();
  // A workspace change set could reuse the same sessionId string; the orgId
  // check keeps workspace rows out of the sandbox counters.
  return rows.filter((row) => row.orgId === DEMO_ORG_ID);
}

async function countSandboxSessionSteps(
  ctx: QueryCtx | MutationCtx,
  changeSets: readonly Doc<"changeSets">[],
): Promise<number> {
  let total = 0;
  for (const changeSet of changeSets) {
    const steps = await ctx.db
      .query("changeSetSteps")
      .withIndex("by_changeSet_order", (q) =>
        q.eq("changeSetId", changeSet._id),
      )
      .collect();
    total += steps.length;
  }
  return total;
}

/**
 * Reject a Sandbox Mode mutation that would exceed the per-session open
 * change set cap. A blank `demoSessionId` is left to `resolveActorContext`,
 * which raises `SandboxSessionRequiredError`.
 */
export async function assertSandboxChangeSetLimit(
  ctx: QueryCtx | MutationCtx,
  demoSessionId: string | undefined,
  additionalChangeSets = 1,
): Promise<void> {
  const sessionId = demoSessionId?.trim();
  if (!sessionId) return;
  if (additionalChangeSets <= 0) return;

  const changeSets = await loadSandboxSessionChangeSets(ctx, sessionId);
  const openCount = changeSets.filter((changeSet) =>
    isOpenChangeSet(changeSet.status),
  ).length;
  if (openCount + additionalChangeSets > MAX_SANDBOX_OPEN_CHANGE_SETS) {
    throw new SandboxLimitExceededError(
      `Reset your sandbox: this session already has ${MAX_SANDBOX_OPEN_CHANGE_SETS} open change sets.`,
    );
  }
}

/**
 * Reject a Sandbox Mode mutation that would exceed the per-session step cap.
 * Steps are counted across every change set of the session, so merging and
 * re-seeding cannot grow a session without bound.
 */
export async function assertSandboxStepLimit(
  ctx: QueryCtx | MutationCtx,
  demoSessionId: string | undefined,
  additionalSteps = 1,
): Promise<void> {
  const sessionId = demoSessionId?.trim();
  if (!sessionId) return;
  if (additionalSteps <= 0) return;

  const changeSets = await loadSandboxSessionChangeSets(ctx, sessionId);
  const stepCount = await countSandboxSessionSteps(ctx, changeSets);
  if (stepCount + additionalSteps > MAX_SANDBOX_STEPS) {
    throw new SandboxLimitExceededError(
      `Reset your sandbox: this session already has ${MAX_SANDBOX_STEPS} steps.`,
    );
  }
}

export interface CleanupExpiredSandboxDataResult {
  readonly changeSets: number;
  readonly steps: number;
  readonly readSetSnapshots: number;
  readonly policyVerdicts: number;
  readonly approvalEvents: number;
  readonly auditLedger: number;
  readonly sandboxProduction: number;
}

type GenericRow = { _id: string } & Record<string, unknown>;

/**
 * Delete Sandbox Mode change sets created before `cutoff` (oldest first, at
 * most `MAX_CLEANUP_CHANGE_SETS_PER_RUN` per run) together with their steps,
 * read-set snapshots, policy verdicts, approval events, and audit rows, plus
 * at most `MAX_CLEANUP_PRODUCTION_ROWS_PER_RUN` expired `sandboxProduction`
 * rows. Workspace Mode change sets are excluded by the `orgId` index and never
 * touched.
 */
export async function cleanupExpiredSandboxDataCore(
  ctx: MutationCtx,
  cutoff: number,
): Promise<CleanupExpiredSandboxDataResult> {
  const result = {
    changeSets: 0,
    steps: 0,
    readSetSnapshots: 0,
    policyVerdicts: 0,
    approvalEvents: 0,
    auditLedger: 0,
    sandboxProduction: 0,
  };

  const expiredChangeSets = await ctx.db
    .query("changeSets")
    .withIndex("by_org_created", (q) =>
      q.eq("orgId", DEMO_ORG_ID).lt("createdAt", cutoff),
    )
    .take(MAX_CLEANUP_CHANGE_SETS_PER_RUN);

  for (const changeSet of expiredChangeSets) {
    const changeSetId = changeSet._id;

    const steps = await ctx.db
      .query("changeSetSteps")
      .withIndex("by_changeSet_order", (q) =>
        q.eq("changeSetId", changeSetId),
      )
      .collect();
    for (const step of steps) {
      await ctx.db.delete(step._id);
      result.steps++;
    }

    const snapshots = await ctx.db
      .query("readSetSnapshots")
      .withIndex("by_changeSet", (q) => q.eq("changeSetId", changeSetId))
      .collect();
    for (const snapshot of snapshots) {
      await ctx.db.delete(snapshot._id);
      result.readSetSnapshots++;
    }

    const verdicts = await ctx.db
      .query("policyVerdicts")
      .withIndex("by_changeSet_revision", (q) =>
        q.eq("changeSetId", changeSetId),
      )
      .collect();
    for (const verdict of verdicts) {
      await ctx.db.delete(verdict._id);
      result.policyVerdicts++;
    }

    const approvals = await ctx.db
      .query("approvalEvents")
      .withIndex("by_changeSet", (q) => q.eq("changeSetId", changeSetId))
      .collect();
    for (const approval of approvals) {
      await ctx.db.delete(approval._id);
      result.approvalEvents++;
    }

    const auditRows = await ctx.db
      .query("auditLedger")
      .withIndex("by_changeSet_time", (q) =>
        q.eq("changeSetId", changeSetId),
      )
      .collect();
    for (const auditRow of auditRows) {
      await ctx.db.delete(auditRow._id);
      result.auditLedger++;
    }

    await ctx.db.delete(changeSetId);
    result.changeSets++;
  }

  const expiredProductionRows = (
    await loadSandboxProductionRows(ctx, MAX_CLEANUP_PRODUCTION_ROWS_PER_RUN)
  )
    .filter((row) => sandboxProductionTimestamp(row) < cutoff)
    .sort(
      (a, b) =>
        sandboxProductionTimestamp(a) - sandboxProductionTimestamp(b),
    )
    .slice(0, MAX_CLEANUP_PRODUCTION_ROWS_PER_RUN);
  for (const row of expiredProductionRows) {
    await deleteGenericRow(ctx, row._id);
    result.sandboxProduction++;
  }

  return result;
}

/**
 * `sandboxProduction` is added by issue #33. Query it defensively so this
 * cleanup works before the table exists (the query throws, is caught, and the
 * rest of the cleanup continues) and after it lands. `take(limit)` bounds the
 * read; a Convex table query yields rows in creation order, oldest first.
 */
async function loadSandboxProductionRows(
  ctx: MutationCtx,
  limit: number,
): Promise<GenericRow[]> {
  const db = ctx.db as unknown as {
    query(tableName: string): { take(count: number): Promise<GenericRow[]> };
  };
  try {
    return await db.query(SANDBOX_PRODUCTION_TABLE).take(limit);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.warn(
      `sandboxCleanup: skipped "${SANDBOX_PRODUCTION_TABLE}" (${message})`,
    );
    return [];
  }
}

/** Most recent activity timestamp available on a sandboxProduction row. */
function sandboxProductionTimestamp(row: GenericRow): number {
  const values = [
    row._creationTime,
    row.createdAt,
    row.updatedAt,
  ].filter((value): value is number => typeof value === "number");
  return values.length > 0 ? Math.max(...values) : 0;
}

async function deleteGenericRow(
  ctx: MutationCtx,
  id: string,
): Promise<void> {
  const db = ctx.db as unknown as {
    delete(rowId: string): Promise<void>;
  };
  await db.delete(id);
}

/** Hourly entry point scheduled by `convex/crons.ts`. */
export const cleanupExpiredSandboxData = internalMutation({
  args: {},
  handler: async (ctx) => {
    return await cleanupExpiredSandboxDataCore(
      ctx,
      Date.now() - SANDBOX_RETENTION_MS,
    );
  },
});
