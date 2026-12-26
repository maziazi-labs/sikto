import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/node";

import * as changeSets from "../convex/changeSets.js";
import * as recovery from "../convex/recovery.js";
import { simulateStepDispatch } from "../convex/lib/commitDagOps.js";
import {
  SIGNING_KEY,
  approve,
  createActionHarness,
  executeAction,
  reapStuckAction,
  row,
  seedOpenChangeSet,
  stepRow,
} from "./harness.js";
import { handlerOf, type MockConvexCtx } from "./mockConvex.js";

vi.mock("@sentry/node", () => ({
  getClient: vi.fn(),
  init: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(),
}));

const SENTRY_EVENT_ID = "9f2c4e0a7b1d4c3e8a5f6b7c8d9e0f1a";

const spawnRecoveryPr = handlerOf(recovery.spawnRecoveryPr);
const reconcileStep = handlerOf(recovery.reconcileStep);
const editStepInline = handlerOf(changeSets.editStepInline);
const toggleOmitStep = handlerOf(changeSets.toggleOmitStep);

const mocked = vi.mocked(Sentry);

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
  vi.resetAllMocks();
  mocked.captureException.mockReturnValue(SENTRY_EVENT_ID);
  mocked.flush.mockResolvedValue(true);
  mocked.getClient.mockReturnValue(undefined);
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
});

/** Approve + execute with step_3 failing: parent PARTIAL_FAILED, child spawned. */
async function runFailedCommit() {
  const seeded = await seedOpenChangeSet({ simulatedFailure: "step_3" });
  const { lock } = await approve(seeded.ctx, seeded.changeSetId, seeded.planHash);
  const harness = createActionHarness(seeded.ctx);
  const result = await executeAction(harness.ctx, {
    changeSetId: seeded.changeSetId,
    executionRunId: lock.executionRunId,
  });
  return { ...seeded, lock, harness, result };
}

/** Parent PARTIAL_FAILED with step_3 AMBIGUOUS (watchdog path). */
async function runWatchdogCommit() {
  const seeded = await seedOpenChangeSet();
  const { lock } = await approve(seeded.ctx, seeded.changeSetId, seeded.planHash);
  for (const [stepKey, resourceId] of [
    ["step_1", "sub_live_1"],
    ["step_2", "lin_live_2"],
  ] as const) {
    await seeded.ctx.db.patch(
      String(stepRow(seeded.ctx, seeded.changeSetId, stepKey)?._id),
      { status: "SUCCEEDED", productionResourceId: resourceId },
    );
  }
  await seeded.ctx.db.patch(
    String(stepRow(seeded.ctx, seeded.changeSetId, "step_3")?._id),
    { status: "DISPATCHING", dispatchedAt: Date.now() - 91_000 },
  );
  const harness = createActionHarness(seeded.ctx);
  const result = await reapStuckAction(harness.ctx, {
    changeSetId: seeded.changeSetId,
    executionRunId: lock.executionRunId,
  });
  return { ...seeded, lock, harness, result };
}

/** Root FAILED -> C1 (Recovery PR) stuck AMBIGUOUS -> C2 (Recovery PR of C1). */
async function runFailedThenAmbiguousChain() {
  const base = await runFailedCommit();
  const c1Id = String(base.result.recoveryChangeSetId);
  await reconcile(base.ctx, base.changeSetId, "RUN_RECONCILE_CHECK");
  const c1 = row(base.ctx, "changeSets", (r) => r._id === c1Id);
  const { lock } = await approve(base.ctx, c1Id, String(c1?.planHash));
  await base.ctx.db.patch(String(stepRow(base.ctx, c1Id, "step_3")?._id), {
    status: "DISPATCHING",
    dispatchedAt: Date.now() - 91_000,
  });
  const reap = await reapStuckAction(base.harness.ctx, {
    changeSetId: c1Id,
    executionRunId: lock.executionRunId,
  });
  expect(reap.status).toBe("reaped");
  return { ...base, c1Id, c2Id: String(reap.recoveryChangeSetId) };
}

/** Root FAILED -> C1 fails again (PARTIAL_FAILED) -> C2 live. */
async function runFailedTwiceChain() {
  const base = await runFailedCommit();
  const c1Id = String(base.result.recoveryChangeSetId);
  await reconcile(base.ctx, base.changeSetId, "RUN_RECONCILE_CHECK");
  await base.ctx.db.patch(c1Id, { simulatedFailureStepKey: "step_3" });
  const c1 = row(base.ctx, "changeSets", (r) => r._id === c1Id);
  const { lock } = await approve(base.ctx, c1Id, String(c1?.planHash));
  const second = await executeAction(base.harness.ctx, {
    changeSetId: c1Id,
    executionRunId: lock.executionRunId,
  });
  expect(second.status).toBe("PARTIAL_FAILED");
  return { ...base, c1Id, c2Id: String(second.recoveryChangeSetId) };
}

function recoveryCount(ctx: MockConvexCtx): number {
  return (ctx.tables.changeSets ?? []).filter((r) => r.kind === "RECOVERY").length;
}

function childOf(ctx: MockConvexCtx, parentId: string) {
  return row(
    ctx,
    "changeSets",
    (r) => r.kind === "RECOVERY" && r.parentChangeSetId === parentId,
  );
}

function reconcile(
  ctx: MockConvexCtx,
  changeSetId: string,
  action: string,
  extra: Record<string, unknown> = {},
  demoSessionId = "visitor-a",
) {
  return reconcileStep(ctx, {
    changeSetId,
    stepKey: "step_3",
    action,
    demoSessionId,
    ...extra,
  });
}

describe("failed step → Sentry capture + Recovery PR", () => {
  it("stores a Sentry event id, spawns a Recovery PR, and never dispatches step_4", async () => {
    const { ctx, changeSetId, result } = await runFailedCommit();

    expect(result.status).toBe("PARTIAL_FAILED");
    expect(mocked.captureException).toHaveBeenCalledTimes(1);
    const captured = mocked.captureException.mock.calls[0]?.[0] as Error;
    expect(captured.message).toContain("Simulated failure at step_3");
    expect(mocked.flush).toHaveBeenCalledWith(2000);

    const step3 = stepRow(ctx, changeSetId, "step_3");
    expect(step3?.status).toBe("FAILED");
    expect(step3?.sentryEventId).toBe(SENTRY_EVENT_ID);

    // step_4 (the outbox email) was skipped, never dispatched.
    const step4 = stepRow(ctx, changeSetId, "step_4");
    expect(step4?.status).toBe("SKIPPED");
    expect(step4?.productionResourceId).toBeUndefined();
    expect(step4?.dispatchedAt).toBeUndefined();

    const child = childOf(ctx, changeSetId);
    expect(child).toMatchObject({
      kind: "RECOVERY",
      status: "OPEN",
      parentChangeSetId: changeSetId,
    });
    expect(result.recoveryChangeSetId).toBe(child?._id);
    expect(String(child?.planHash)).toMatch(/^[0-9a-f]{64}$/);

    const inherited = JSON.parse(String(child?.inheritedBindingsJson));
    expect(Object.keys(inherited.stepIds).sort()).toEqual(["step_1", "step_2"]);

    const childSteps = (ctx.tables.changeSetSteps ?? []).filter(
      (r) => r.changeSetId === child?._id,
    );
    expect(childSteps.map((r) => r.stepKey)).toEqual(["step_3"]);
    expect(childSteps[0]?.sentryEventId).toBe(SENTRY_EVENT_ID);
  });

  it("still fails the step and spawns the Recovery PR when Sentry capture throws", async () => {
    mocked.captureException.mockImplementation(() => {
      throw new Error("sentry down");
    });
    const { ctx, changeSetId, result } = await runFailedCommit();

    expect(result.status).toBe("PARTIAL_FAILED");
    const step3 = stepRow(ctx, changeSetId, "step_3");
    expect(step3?.status).toBe("FAILED");
    expect(step3?.sentryEventId).toBeUndefined();
    expect(childOf(ctx, changeSetId)).toBeDefined();
  });

  it("does not capture anything on a clean commit", async () => {
    const seeded = await seedOpenChangeSet();
    const { lock } = await approve(seeded.ctx, seeded.changeSetId, seeded.planHash);
    const harness = createActionHarness(seeded.ctx);
    const result = await executeAction(harness.ctx, {
      changeSetId: seeded.changeSetId,
      executionRunId: lock.executionRunId,
    });
    expect(result.status).toBe("MERGED");
    expect(mocked.captureException).not.toHaveBeenCalled();
    expect(childOf(seeded.ctx, seeded.changeSetId)).toBeUndefined();
  });

  it("is idempotent: a second spawn returns the same live Recovery PR", async () => {
    const { ctx, changeSetId, result } = await runFailedCommit();
    const again = await spawnRecoveryPr(ctx, {
      parentChangeSetId: changeSetId,
      failedStepKey: "step_3",
      trigger: "WATCHDOG",
    });
    expect(again).toMatchObject({
      recoveryChangeSetId: result.recoveryChangeSetId,
      created: false,
    });
    expect(
      (ctx.tables.changeSets ?? []).filter((r) => r.kind === "RECOVERY"),
    ).toHaveLength(1);
  });

  it("the Recovery PR is approvable and re-runs only step_3, never an email", async () => {
    const { ctx, changeSetId, harness, result } = await runFailedCommit();
    const childId = String(result.recoveryChangeSetId);
    await reconcile(ctx, changeSetId, "RUN_RECONCILE_CHECK");
    const child = row(ctx, "changeSets", (r) => r._id === childId);

    const { lock } = await approve(ctx, childId, String(child?.planHash));
    const run = await executeAction(harness.ctx, {
      changeSetId: childId,
      executionRunId: lock.executionRunId,
    });
    expect(run.status).toBe("MERGED");

    const childStep = stepRow(ctx, childId, "step_3");
    expect(childStep?.status).toBe("SUCCEEDED");
    expect(childStep?.productionResourceId).toMatch(/^re_live_/);
    expect(
      (ctx.tables.changeSetSteps ?? []).filter(
        (r) => r.changeSetId === childId && r.connector === "email",
      ),
    ).toHaveLength(0);
  });
});

describe("reconcileStep", () => {
  it("RUN_RECONCILE_CHECK reports NOT_APPLIED for a FAILED step", async () => {
    const { ctx, changeSetId } = await runFailedCommit();
    const outcome = await reconcile(ctx, changeSetId, "RUN_RECONCILE_CHECK");

    expect(outcome.outcome).toBe("CHECKED_NOT_APPLIED");
    expect(stepRow(ctx, changeSetId, "step_3")?.reconciliationStatus).toBe(
      "CHECKED_NOT_APPLIED",
    );
    const child = childOf(ctx, changeSetId);
    expect(stepRow(ctx, String(child?._id), "step_3")?.reconciliationStatus).toBe(
      "CHECKED_NOT_APPLIED",
    );
    // The check alone never changes the step status.
    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("FAILED");
  });

  it("RUN_RECONCILE_CHECK is inconclusive for an AMBIGUOUS step with no recorded id", async () => {
    const { ctx, changeSetId } = await runWatchdogCommit();
    const outcome = await reconcile(ctx, changeSetId, "RUN_RECONCILE_CHECK");
    expect(outcome.outcome).toBe("CHECKED_INCONCLUSIVE");
    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("AMBIGUOUS");
  });

  it("CONFIRM_NOT_APPLIED_RETRY bumps attemptNonce for a FAILED step and the retry uses the new key", async () => {
    const { ctx, changeSetId, harness } = await runFailedCommit();
    const outcome = await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");
    expect(outcome.outcome).toBe("RETRY_QUEUED");

    const childId = String(childOf(ctx, changeSetId)?._id);
    const parentStep = stepRow(ctx, changeSetId, "step_3");
    const childStep = stepRow(ctx, childId, "step_3");
    expect(parentStep?.attemptNonce).toBe(2);
    expect(childStep?.attemptNonce).toBe(2);
    expect(childStep?.idempotencyKey).toBe(`sikto_${childId}_step_3_v1_a2`);
    expect(childStep?.reconciliationStatus).toBe("CONFIRMED_NOT_APPLIED");
    // The retry is not dispatched by the reconcile itself.
    expect(childStep?.status).toBe("STAGED");

    const child = row(ctx, "changeSets", (r) => r._id === childId);
    const { lock } = await approve(ctx, childId, String(child?.planHash));
    const run = await executeAction(harness.ctx, {
      changeSetId: childId,
      executionRunId: lock.executionRunId,
    });
    expect(run.status).toBe("MERGED");
    expect(stepRow(ctx, childId, "step_3")?.productionResourceId).toBe(
      simulateStepDispatch({
        stepKey: "step_3",
        connector: "stripe",
        action: "refunds.create",
        symbolicHandle: "",
        idempotencyKey: `sikto_${childId}_step_3_v1_a2`,
        resolvedArgs: undefined,
      }).productionResourceId,
    );
  });

  it("CONFIRM_NOT_APPLIED_RETRY is idempotent: a double click does not burn another attemptNonce", async () => {
    const { ctx, changeSetId } = await runFailedCommit();
    await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");
    const again = await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");

    expect(again.outcome).toBe("RETRY_ALREADY_QUEUED");
    expect(stepRow(ctx, changeSetId, "step_3")?.attemptNonce).toBe(2);
    const childId = String(childOf(ctx, changeSetId)?._id);
    expect(stepRow(ctx, childId, "step_3")?.attemptNonce).toBe(2);
    expect(
      (ctx.tables.auditLedger ?? []).filter(
        (r) => r.changeSetId === changeSetId && r.eventType === "RECONCILED",
      ),
    ).toHaveLength(1);
  });

  it("CONFIRM_NOT_APPLIED_RETRY keeps attemptNonce for an AMBIGUOUS step so the connector can de-duplicate", async () => {
    const { ctx, changeSetId } = await runWatchdogCommit();
    await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");

    const childId = String(childOf(ctx, changeSetId)?._id);
    expect(stepRow(ctx, changeSetId, "step_3")?.attemptNonce).toBe(1);
    expect(stepRow(ctx, childId, "step_3")?.attemptNonce).toBe(1);
    expect(stepRow(ctx, childId, "step_3")?.idempotencyKey).toBe(
      `sikto_${changeSetId}_step_3_v1_a1`,
    );
  });

  it("dispatches an AMBIGUOUS retry with the parent's original key, even after the child revision rises", async () => {
    const { ctx, changeSetId, harness } = await runWatchdogCommit();
    const parentKey = `sikto_${changeSetId}_step_3_v1_a1`;
    await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");
    const childId = String(childOf(ctx, changeSetId)?._id);

    // Editing the Recovery PR bumps its revision; the pinned key must survive.
    await editStepInline(ctx, {
      changeSetId: childId,
      stepKey: "step_3",
      argsJson: JSON.stringify({ charge: "ch_456", amount: 9900 }),
      demoSessionId: "visitor-a",
    });
    const child = row(ctx, "changeSets", (r) => r._id === childId);
    expect(child?.revision).toBe(2);
    expect(stepRow(ctx, childId, "step_3")?.idempotencyKey).toBe(parentKey);

    const { lock } = await approve(ctx, childId, String(child?.planHash));
    const run = await executeAction(harness.ctx, {
      changeSetId: childId,
      executionRunId: lock.executionRunId,
    });
    expect(run.status).toBe("MERGED");

    const done = stepRow(ctx, childId, "step_3");
    const dispatched = JSON.parse(String(done?.productionOutputJson));
    expect(dispatched.idempotencyKey).toBe(parentKey);
    expect(done?.productionResourceId).toBe(
      simulateStepDispatch({
        stepKey: "step_3",
        connector: "stripe",
        action: "refunds.create",
        symbolicHandle: "",
        idempotencyKey: parentKey,
        resolvedArgs: undefined,
      }).productionResourceId,
    );
  });

  it("a FAILED step retried in a Recovery PR gets a fresh key, not the parent's", async () => {
    const { ctx, changeSetId, harness } = await runFailedCommit();
    await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");
    const childId = String(childOf(ctx, changeSetId)?._id);
    const child = row(ctx, "changeSets", (r) => r._id === childId);
    const { lock } = await approve(ctx, childId, String(child?.planHash));
    await executeAction(harness.ctx, {
      changeSetId: childId,
      executionRunId: lock.executionRunId,
    });
    const dispatched = JSON.parse(
      String(stepRow(ctx, childId, "step_3")?.productionOutputJson),
    );
    expect(dispatched.idempotencyKey).toBe(`sikto_${childId}_step_3_v1_a2`);
    expect(dispatched.idempotencyKey).not.toBe(`sikto_${changeSetId}_step_3_v1_a1`);
  });

  it("a merged Recovery PR resolves the parent step, so it cannot be retried into a double refund", async () => {
    const { ctx, changeSetId, harness, result } = await runFailedCommit();
    const childId = String(result.recoveryChangeSetId);
    await reconcile(ctx, changeSetId, "RUN_RECONCILE_CHECK");
    const child = row(ctx, "changeSets", (r) => r._id === childId);
    const { lock } = await approve(ctx, childId, String(child?.planHash));
    await executeAction(harness.ctx, {
      changeSetId: childId,
      executionRunId: lock.executionRunId,
    });

    const parentStep = stepRow(ctx, changeSetId, "step_3");
    expect(parentStep?.status).toBe("SUCCEEDED");
    expect(parentStep?.productionResourceId).toBe(
      stepRow(ctx, childId, "step_3")?.productionResourceId,
    );
    for (const action of ["CONFIRM_NOT_APPLIED_RETRY", "CONFIRM_ALREADY_APPLIED", "SKIP_STEP"]) {
      await expect(reconcile(ctx, changeSetId, action)).rejects.toThrow(
        /only AMBIGUOUS or FAILED/,
      );
    }
    // Spawning again finds nothing left to recover.
    const again = await spawnRecoveryPr(ctx, {
      parentChangeSetId: changeSetId,
      failedStepKey: "step_3",
    });
    expect(again.recoveryChangeSetId).toBeNull();
    expect((ctx.tables.changeSets ?? []).filter((r) => r.kind === "RECOVERY")).toHaveLength(1);
  });

  it("routes a retry to the deepest live Recovery PR instead of branching in parallel", async () => {
    const { ctx, changeSetId, harness, result } = await runFailedCommit();
    const firstId = String(result.recoveryChangeSetId);
    await reconcile(ctx, changeSetId, "RUN_RECONCILE_CHECK");
    // The first Recovery PR fails again and spawns its own.
    await ctx.db.patch(firstId, { simulatedFailureStepKey: "step_3" });
    const first = row(ctx, "changeSets", (r) => r._id === firstId);
    const { lock } = await approve(ctx, firstId, String(first?.planHash));
    const second = await executeAction(harness.ctx, {
      changeSetId: firstId,
      executionRunId: lock.executionRunId,
    });
    expect(second.status).toBe("PARTIAL_FAILED");
    const secondId = String(second.recoveryChangeSetId);
    expect(secondId).not.toBe(firstId);

    const outcome = await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");
    expect(outcome.recoveryChangeSetId).toBe(secondId);
    expect(
      (ctx.tables.changeSets ?? []).filter((r) => r.kind === "RECOVERY"),
    ).toHaveLength(2);
    expect(stepRow(ctx, secondId, "step_3")?.reconciliationStatus).toBe(
      "CONFIRMED_NOT_APPLIED",
    );

    // Merging the deepest Recovery PR resolves the whole chain.
    const deepest = row(ctx, "changeSets", (r) => r._id === secondId);
    const run = await approve(ctx, secondId, String(deepest?.planHash));
    await executeAction(harness.ctx, {
      changeSetId: secondId,
      executionRunId: run.lock.executionRunId,
    });
    expect(stepRow(ctx, firstId, "step_3")?.status).toBe("SUCCEEDED");
    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("SUCCEEDED");
  });

  it("records EDITED on the Recovery PR when a reconcile removes its step", async () => {
    const { ctx, changeSetId } = await runFailedCommit();
    const childId = String(childOf(ctx, changeSetId)?._id);
    await reconcile(ctx, changeSetId, "SKIP_STEP");

    const events = (ctx.tables.auditLedger ?? [])
      .filter((r) => r.changeSetId === childId)
      .map((r) => r.eventType);
    expect(events).toEqual(["STAGED", "EDITED"]);
  });

  it("CONFIRM_NOT_APPLIED_RETRY spawns the Recovery PR when none exists", async () => {
    const seeded = await seedOpenChangeSet();
    await approve(seeded.ctx, seeded.changeSetId, seeded.planHash);
    const { ctx, changeSetId } = seeded;
    await ctx.db.patch(String(stepRow(ctx, changeSetId, "step_1")?._id), {
      status: "SUCCEEDED",
      productionResourceId: "sub_live_1",
    });
    await ctx.db.patch(String(stepRow(ctx, changeSetId, "step_3")?._id), {
      status: "FAILED",
    });
    await ctx.db.patch(changeSetId, {
      status: "PARTIAL_FAILED",
      executionRunId: undefined,
    });
    expect(childOf(ctx, changeSetId)).toBeUndefined();

    const outcome = await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");
    const child = childOf(ctx, changeSetId);
    expect(outcome.recoveryChangeSetId).toBe(child?._id);
    expect(stepRow(ctx, String(child?._id), "step_3")?.attemptNonce).toBe(2);
  });

  it("CONFIRM_ALREADY_APPLIED marks the step SUCCEEDED with the connector's id and rejects the now-empty Recovery PR", async () => {
    const { ctx, changeSetId } = await runWatchdogCommit();
    const parentStep = stepRow(ctx, changeSetId, "step_3");
    const expectedId = simulateStepDispatch({
      stepKey: "step_3",
      connector: "stripe",
      action: "refunds.create",
      symbolicHandle: "",
      idempotencyKey: String(parentStep?.idempotencyKey),
      resolvedArgs: undefined,
    }).productionResourceId;

    const outcome = await reconcile(ctx, changeSetId, "CONFIRM_ALREADY_APPLIED");
    expect(outcome.outcome).toBe("CONFIRMED_APPLIED");

    const updated = stepRow(ctx, changeSetId, "step_3");
    expect(updated?.status).toBe("SUCCEEDED");
    expect(updated?.productionResourceId).toBe(expectedId);
    expect(updated?.reconciliationStatus).toBe("CONFIRMED_APPLIED");
    expect(childOf(ctx, changeSetId)?.status).toBe("REJECTED");
    // A second reconcile on a resolved step is refused.
    await expect(
      reconcile(ctx, changeSetId, "CONFIRM_ALREADY_APPLIED"),
    ).rejects.toThrow(/only AMBIGUOUS or FAILED/);
  });

  it("CONFIRM_ALREADY_APPLIED honours an operator supplied resource id", async () => {
    const { ctx, changeSetId } = await runFailedCommit();
    await reconcile(ctx, changeSetId, "CONFIRM_ALREADY_APPLIED", {
      productionResourceId: "re_live_manual",
    });
    expect(stepRow(ctx, changeSetId, "step_3")?.productionResourceId).toBe(
      "re_live_manual",
    );
  });

  it("SKIP_STEP marks the step SKIPPED and rejects the now-empty Recovery PR", async () => {
    const { ctx, changeSetId } = await runFailedCommit();
    const outcome = await reconcile(ctx, changeSetId, "SKIP_STEP");

    expect(outcome.outcome).toBe("SKIPPED_BY_OPERATOR");
    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("SKIPPED");
    expect(childOf(ctx, changeSetId)?.status).toBe("REJECTED");
  });

  it("refuses steps that are not AMBIGUOUS or FAILED", async () => {
    const { ctx, changeSetId } = await runFailedCommit();
    await expect(
      reconcileStep(ctx, {
        changeSetId,
        stepKey: "step_1",
        action: "SKIP_STEP",
        demoSessionId: "visitor-a",
      }),
    ).rejects.toThrow(/step_1 is SUCCEEDED|only AMBIGUOUS or FAILED/);
  });

  it("refuses another sandbox visitor and a committing change set", async () => {
    const { ctx, changeSetId } = await runFailedCommit();
    await expect(
      reconcile(ctx, changeSetId, "SKIP_STEP", {}, "visitor-b"),
    ).rejects.toThrow(/isolated per demoSessionId/);

    await ctx.db.patch(changeSetId, { status: "COMMITTING" });
    await expect(reconcile(ctx, changeSetId, "SKIP_STEP")).rejects.toThrow(
      /committing/i,
    );
  });
});

describe("multi-generation recovery chains", () => {
  it("a retry from the root keeps the pinned key of an AMBIGUOUS middle generation", async () => {
    const { ctx, changeSetId, harness, c1Id, c2Id } = await runFailedThenAmbiguousChain();
    const c1Key = String(stepRow(ctx, c1Id, "step_3")?.idempotencyKey);
    expect(stepRow(ctx, c2Id, "step_3")?.pinnedIdempotencyKey).toBe(c1Key);

    await reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY");
    expect(stepRow(ctx, c2Id, "step_3")?.pinnedIdempotencyKey).toBe(c1Key);
    expect(stepRow(ctx, c2Id, "step_3")?.attemptNonce).toBe(1);

    const c2 = row(ctx, "changeSets", (r) => r._id === c2Id);
    const { lock } = await approve(ctx, c2Id, String(c2?.planHash));
    await executeAction(harness.ctx, {
      changeSetId: c2Id,
      executionRunId: lock.executionRunId,
    });
    const dispatched = JSON.parse(
      String(stepRow(ctx, c2Id, "step_3")?.productionOutputJson),
    );
    expect(dispatched.idempotencyKey).toBe(c1Key);
  });

  it("CONFIRM_ALREADY_APPLIED on a middle generation resolves the root and rejects the live PR", async () => {
    const { ctx, changeSetId, c1Id, c2Id } = await runFailedThenAmbiguousChain();
    await reconcile(ctx, c1Id, "CONFIRM_ALREADY_APPLIED");

    expect(stepRow(ctx, c1Id, "step_3")?.status).toBe("SUCCEEDED");
    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("SUCCEEDED");
    expect(row(ctx, "changeSets", (r) => r._id === c2Id)?.status).toBe("REJECTED");
    await expect(
      reconcile(ctx, changeSetId, "CONFIRM_NOT_APPLIED_RETRY"),
    ).rejects.toThrow(/only AMBIGUOUS or FAILED/);
    expect(recoveryCount(ctx)).toBe(2);
  });

  it("CONFIRM_ALREADY_APPLIED on the root resolves every descendant, so a later retry is refused", async () => {
    const { ctx, changeSetId, c1Id, c2Id } = await runFailedTwiceChain();
    await reconcile(ctx, changeSetId, "CONFIRM_ALREADY_APPLIED");

    expect(stepRow(ctx, c1Id, "step_3")?.status).toBe("SUCCEEDED");
    expect(row(ctx, "changeSets", (r) => r._id === c2Id)?.status).toBe("REJECTED");
    await expect(
      reconcile(ctx, c1Id, "CONFIRM_NOT_APPLIED_RETRY"),
    ).rejects.toThrow(/only AMBIGUOUS or FAILED/);
    expect(recoveryCount(ctx)).toBe(2);
  });

  it("never carries a step that SUCCEEDED in another generation into a new Recovery PR", async () => {
    const { ctx, changeSetId, c1Id } = await runFailedTwiceChain();
    await ctx.db.patch(String(stepRow(ctx, c1Id, "step_3")?._id), {
      status: "SUCCEEDED",
      productionResourceId: "re_live_done",
    });
    for (const open of (ctx.tables.changeSets ?? []).filter(
      (r) => r.kind === "RECOVERY" && r._id !== c1Id,
    )) {
      await ctx.db.patch(String(open._id), { status: "REJECTED" });
    }
    const spawned = await spawnRecoveryPr(ctx, {
      parentChangeSetId: changeSetId,
      failedStepKey: "step_3",
    });
    expect(spawned.recoveryChangeSetId).toBeNull();
  });

  it("refuses to re-enable a Recovery PR step that already SUCCEEDED in the chain", async () => {
    const { ctx, changeSetId, result } = await runFailedCommit();
    const childId = String(result.recoveryChangeSetId);
    await ctx.db.patch(String(stepRow(ctx, changeSetId, "step_3")?._id), {
      status: "SUCCEEDED",
      productionResourceId: "re_live_done",
    });
    await ctx.db.patch(String(stepRow(ctx, childId, "step_3")?._id), { omitted: true });

    await expect(
      toggleOmitStep(ctx, {
        changeSetId: childId,
        stepKey: "step_3",
        omitted: false,
        demoSessionId: "visitor-a",
      }),
    ).rejects.toThrow(/already SUCCEEDED in its recovery chain/);
  });
});
