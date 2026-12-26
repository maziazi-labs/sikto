import { afterEach, beforeEach, describe, expect, it } from "vitest";

import * as changeSets from "../convex/changeSets.js";
import * as recovery from "../convex/recovery.js";
import {
  SIGNING_KEY,
  approve,
  approveAndLock,
  createActionHarness,
  executeAction,
  row,
  seedOpenChangeSet,
  stepRow,
  withScheduler,
} from "./harness.js";
import { handlerOf, type MockConvexCtx } from "./mockConvex.js";

const reconcileStep = handlerOf(recovery.reconcileStep);
const toggleOmitStep = handlerOf(changeSets.toggleOmitStep);

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
});

/** Fail the parent at `stepKey` so a live Recovery PR is created. */
async function runFailedCommit(stepKey = "step_3") {
  const seeded = await seedOpenChangeSet({ simulatedFailure: stepKey });
  const { lock } = await approve(
    seeded.ctx,
    seeded.changeSetId,
    seeded.planHash,
  );
  const harness = createActionHarness(seeded.ctx);
  const result = await executeAction(harness.ctx, {
    changeSetId: seeded.changeSetId,
    executionRunId: lock.executionRunId,
  });
  const recoveryId = String(result.recoveryChangeSetId);
  return { ...seeded, harness, result, recoveryId };
}

function approveRecoveryDirect(
  ctx: MockConvexCtx,
  changeSetId: string,
  expectedPlanHash: string,
) {
  const { ctx: scheduledCtx, scheduled } = withScheduler(ctx);
  return {
    scheduled,
    run: approveAndLock(scheduledCtx, {
      changeSetId,
      expectedPlanHash,
      demoSessionId: "visitor-a",
    }),
  };
}

describe("Recovery PR approval gate", () => {
  it("refuses an unsettled recovery and runs no step", async () => {
    const { ctx, changeSetId, recoveryId } = await runFailedCommit();
    const child = row(ctx, "changeSets", (r) => r._id === recoveryId);
    expect(child?.status).toBe("OPEN");
    expect(stepRow(ctx, recoveryId, "step_3")?.reconciliationStatus).toBe(
      "PENDING_RECONCILE",
    );
    const approvalsBefore = (ctx.tables.approvalEvents ?? []).length;

    const { run, scheduled } = approveRecoveryDirect(
      ctx,
      recoveryId,
      String(child?.planHash),
    );
    await expect(run).rejects.toThrow(
      /PENDING_RECONCILE.*Settle the step first/i,
    );

    expect(scheduled).toEqual([]);
    const after = row(ctx, "changeSets", (r) => r._id === recoveryId);
    expect(after?.status).toBe("OPEN");
    expect(after?.executionRunId).toBeUndefined();
    expect((ctx.tables.approvalEvents ?? []).length).toBe(approvalsBefore);
    expect(stepRow(ctx, recoveryId, "step_3")?.status).toBe("STAGED");
    expect(stepRow(ctx, recoveryId, "step_3")?.dispatchedAt).toBeUndefined();
    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("FAILED");
  });

  it("approves and merges a recovery after CONFIRM_NOT_APPLIED_RETRY", async () => {
    const { ctx, harness, changeSetId, recoveryId } = await runFailedCommit();
    await reconcileStep(ctx, {
      changeSetId,
      stepKey: "step_3",
      action: "CONFIRM_NOT_APPLIED_RETRY",
      demoSessionId: "visitor-a",
    });
    expect(stepRow(ctx, recoveryId, "step_3")?.reconciliationStatus).toBe(
      "CONFIRMED_NOT_APPLIED",
    );

    const child = row(ctx, "changeSets", (r) => r._id === recoveryId);
    const { lock } = await approve(ctx, recoveryId, String(child?.planHash));
    expect(lock.status).toBe("COMMITTING");
    const run = await executeAction(harness.ctx, {
      changeSetId: recoveryId,
      executionRunId: lock.executionRunId,
    });
    expect(run.status).toBe("MERGED");
    expect(stepRow(ctx, recoveryId, "step_3")?.productionResourceId).toMatch(
      /^re_live_/,
    );
  });

  it("approves a recovery after a check that finds nothing was sent", async () => {
    const { ctx, changeSetId, recoveryId } = await runFailedCommit();
    const checked = await reconcileStep(ctx, {
      changeSetId,
      stepKey: "step_3",
      action: "RUN_RECONCILE_CHECK",
      demoSessionId: "visitor-a",
    });
    expect(checked.outcome).toBe("CHECKED_NOT_APPLIED");
    expect(stepRow(ctx, recoveryId, "step_3")?.reconciliationStatus).toBe(
      "CHECKED_NOT_APPLIED",
    );

    const child = row(ctx, "changeSets", (r) => r._id === recoveryId);
    const { run } = approveRecoveryDirect(
      ctx,
      recoveryId,
      String(child?.planHash),
    );
    const lock = await run;
    expect(lock.status).toBe("COMMITTING");
  });

  it("ignores a left-out step and still refuses another unsettled step", async () => {
    // Failing step_2 leaves step_3 skipped and both are carried by the
    // Recovery PR, so there is one step to leave out and one left to settle.
    const { ctx, changeSetId, recoveryId } = await runFailedCommit("step_2");
    expect(stepRow(ctx, recoveryId, "step_2")?.reconciliationStatus).toBe(
      "PENDING_RECONCILE",
    );
    expect(stepRow(ctx, recoveryId, "step_3")?.reconciliationStatus).toBe(
      "PENDING_RECONCILE",
    );

    const child = row(ctx, "changeSets", (r) => r._id === recoveryId);
    const settled = await reconcileStep(ctx, {
      changeSetId,
      stepKey: "step_2",
      action: "RUN_RECONCILE_CHECK",
      demoSessionId: "visitor-a",
    });
    expect(settled.outcome).toBe("CHECKED_NOT_APPLIED");
    expect(stepRow(ctx, recoveryId, "step_2")?.reconciliationStatus).toBe(
      "CHECKED_NOT_APPLIED",
    );
    const blocked = approveRecoveryDirect(
      ctx,
      recoveryId,
      String(child?.planHash),
    );
    await expect(blocked.run).rejects.toThrow(/step_3.*Settle the step first/i);

    const omitted = await toggleOmitStep(ctx, {
      changeSetId: recoveryId,
      stepKey: "step_3",
      omitted: true,
      demoSessionId: "visitor-a",
    });
    const allowed = approveRecoveryDirect(
      ctx,
      recoveryId,
      String(omitted.planHash),
    );
    expect((await allowed.run).status).toBe("COMMITTING");
  });
});
