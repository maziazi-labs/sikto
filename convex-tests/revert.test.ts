import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import * as changeSets from "../convex/changeSets.js";
import * as recovery from "../convex/recovery.js";
import { planRevertSteps, type RevertSourceStep } from "../convex/lib/revertOps.js";
import {
  SIGNING_KEY,
  approve,
  approveAndLock,
  createActionHarness,
  executeAction,
  row,
  seedOpenChangeSet,
  stepRow,
} from "./harness.js";
import { handlerOf, type MockConvexCtx } from "./mockConvex.js";

vi.mock("@sentry/node", () => ({
  getClient: vi.fn(),
  init: vi.fn(),
  captureException: vi.fn(() => "evt_unused"),
  flush: vi.fn(async () => true),
}));

const synthesizeRevertPr = handlerOf(recovery.synthesizeRevertPr);
const reconcileStep = handlerOf(recovery.reconcileStep);
const toggleOmitStep = handlerOf(changeSets.toggleOmitStep);

const STRIPE_BEFORE = {
  id: "sub_acme_pro",
  items: { data: [{ id: "si_1", price: { id: "price_pro" } }] },
};
const LINEAR_BEFORE = { id: "SUP-412", stateId: "state_todo" };

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
});

/** A MERGED double-billing change set with realistic before-snapshots. */
async function mergedChangeSet() {
  const seeded = await seedOpenChangeSet();
  const { ctx, changeSetId } = seeded;
  await ctx.db.patch(String(stepRow(ctx, changeSetId, "step_1")?._id), {
    beforeSnapshotJson: JSON.stringify(STRIPE_BEFORE),
  });
  await ctx.db.patch(String(stepRow(ctx, changeSetId, "step_2")?._id), {
    beforeSnapshotJson: JSON.stringify(LINEAR_BEFORE),
  });
  const { lock } = await approve(ctx, changeSetId, seeded.planHash);
  const harness = createActionHarness(ctx);
  const result = await executeAction(harness.ctx, {
    changeSetId,
    executionRunId: lock.executionRunId,
  });
  expect(result.status).toBe("MERGED");
  return { ...seeded, harness };
}

function revertSteps(ctx: MockConvexCtx, revertId: string) {
  return (ctx.tables.changeSetSteps ?? [])
    .filter((r) => r.changeSetId === revertId)
    .sort((a, b) => Number(a.orderIndex) - Number(b.orderIndex));
}

describe("synthesizeRevertPr", () => {
  it("stages a REVERT PR with Tier 1 inverses in reverse topological order", async () => {
    const { ctx, changeSetId } = await mergedChangeSet();
    const result = await synthesizeRevertPr(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });

    expect(result.created).toBe(true);
    const revert = row(ctx, "changeSets", (r) => r._id === result.revertChangeSetId);
    expect(revert).toMatchObject({
      kind: "REVERT",
      status: "OPEN",
      parentChangeSetId: changeSetId,
      sessionId: "visitor-a",
      highestTier: "REVERSIBLE",
    });
    expect(String(revert?.planHash)).toMatch(/^[0-9a-f]{64}$/);
    expect(revert?.planHash).toBe(result.planHash);

    const steps = revertSteps(ctx, String(revert?._id));
    // step_2 depended on step_1, so it is reverted first.
    expect(steps.map((s) => s.stepKey)).toEqual(["revert_step_2", "revert_step_1"]);
    expect(steps[0]?.dependsOnStepKeys).toEqual([]);
    expect(steps[1]?.dependsOnStepKeys).toEqual(["revert_step_2"]);
    expect(steps.every((s) => s.reversibilityTier === "REVERSIBLE")).toBe(true);
    expect(steps.every((s) => s.status === "STAGED")).toBe(true);

    expect(JSON.parse(String(steps[0]?.argsJson))).toEqual({
      id: "SUP-412",
      stateId: "state_todo",
    });
    expect(JSON.parse(String(steps[1]?.argsJson))).toEqual({
      subscription: "sub_acme_pro",
      items: [{ id: "si_1", price: "price_pro" }],
      proration_behavior: "none",
    });
  });

  it("never reverts Tier 3 steps (refund, email) and reports why", async () => {
    const { ctx, changeSetId } = await mergedChangeSet();
    const result = await synthesizeRevertPr(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });

    expect(result.skipped.map((s: { stepKey: string }) => s.stepKey).sort()).toEqual([
      "step_3",
      "step_4",
    ]);
    const connectors = revertSteps(ctx, result.revertChangeSetId).map(
      (s) => s.connector,
    );
    expect(connectors).not.toContain("email");
    expect(
      revertSteps(ctx, result.revertChangeSetId).some(
        (s) => s.action === "refunds.create",
      ),
    ).toBe(false);
  });

  it("records post-commit CAS preconditions on the produced state", async () => {
    const { ctx, changeSetId } = await mergedChangeSet();
    const result = await synthesizeRevertPr(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });

    const snapshots = (ctx.tables.readSetSnapshots ?? []).filter(
      (r) => r.changeSetId === result.revertChangeSetId,
    );
    expect(snapshots.length).toBeGreaterThan(0);
    const linear = snapshots.find((s) => s.connector === "linear");
    expect(linear).toBeDefined();
    expect(linear?.resourceId).toBe(
      stepRow(ctx, changeSetId, "step_2")?.productionResourceId,
    );
    expect(JSON.parse(String(linear?.watchedValuesJson))).toMatchObject({
      stateId: "state_done",
    });
    expect(String(linear?.fieldHash)).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is idempotent while the Revert PR is live", async () => {
    const { ctx, changeSetId } = await mergedChangeSet();
    const first = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    const second = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });

    expect(second).toMatchObject({
      created: false,
      revertChangeSetId: first.revertChangeSetId,
    });
    expect(
      (ctx.tables.changeSets ?? []).filter((r) => r.kind === "REVERT"),
    ).toHaveLength(1);
  });

  it("refuses a second Revert PR once the first one merged", async () => {
    const { ctx, changeSetId, harness } = await mergedChangeSet();
    const first = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    const { lock } = await approve(ctx, String(first.revertChangeSetId), String(first.planHash));
    const run = await executeAction(harness.ctx, {
      changeSetId: String(first.revertChangeSetId),
      executionRunId: lock.executionRunId,
    });
    expect(run.status).toBe("MERGED");

    const again = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    expect(again).toMatchObject({
      created: false,
      status: "MERGED",
      revertChangeSetId: first.revertChangeSetId,
    });
    expect((ctx.tables.changeSets ?? []).filter((r) => r.kind === "REVERT")).toHaveLength(1);
  });

  it("allows a new Revert PR after the previous one was rejected", async () => {
    const { ctx, changeSetId } = await mergedChangeSet();
    const first = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    await ctx.db.patch(String(first.revertChangeSetId), { status: "REJECTED" });
    const again = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    expect(again.created).toBe(true);
    expect(again.revertChangeSetId).not.toBe(first.revertChangeSetId);
  });

  it("still needs a planHash approval and merges with CAS passing", async () => {
    const { ctx, changeSetId, harness } = await mergedChangeSet();
    const staged = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    const revertId = String(staged.revertChangeSetId);

    // Nothing ran yet: the original resources are untouched.
    expect(revertSteps(ctx, revertId).every((s) => s.productionResourceId === undefined)).toBe(true);

    await expect(
      approveAndLock(ctx, {
        changeSetId: revertId,
        expectedPlanHash: "0".repeat(64),
        demoSessionId: "visitor-a",
      }),
    ).rejects.toThrow(/Plan hash mismatch/);

    const { lock } = await approve(ctx, revertId, String(staged.planHash));
    const run = await executeAction(harness.ctx, {
      changeSetId: revertId,
      executionRunId: lock.executionRunId,
    });
    expect(run.status).toBe("MERGED");
    expect(revertSteps(ctx, revertId).map((s) => s.status)).toEqual([
      "SUCCEEDED",
      "SUCCEEDED",
    ]);
  });

  it("aborts to CONFLICT when production drifted after the original merge", async () => {
    const { ctx, changeSetId, harness } = await mergedChangeSet();
    const staged = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    const revertId = String(staged.revertChangeSetId);
    await ctx.db.patch(revertId, { simulatedDrift: true });

    const { lock } = await approve(ctx, revertId, String(staged.planHash));
    const run = await executeAction(harness.ctx, {
      changeSetId: revertId,
      executionRunId: lock.executionRunId,
    });
    expect(run.status).toBe("CONFLICT");
    expect(revertSteps(ctx, revertId).every((s) => s.status === "STAGED")).toBe(true);
  });

  it("rejects unmerged, nested, foreign, and unrevertable change sets", async () => {
    const open = await seedOpenChangeSet();
    await expect(
      synthesizeRevertPr(open.ctx, {
        changeSetId: open.changeSetId,
        demoSessionId: "visitor-a",
      }),
    ).rejects.toThrow(/Only MERGED or PARTIAL_FAILED/);

    const { ctx, changeSetId } = await mergedChangeSet();
    await expect(
      synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-b" }),
    ).rejects.toThrow(/isolated per demoSessionId/);

    const staged = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    await ctx.db.patch(String(staged.revertChangeSetId), { status: "MERGED" });
    await expect(
      synthesizeRevertPr(ctx, {
        changeSetId: String(staged.revertChangeSetId),
        demoSessionId: "visitor-a",
      }),
    ).rejects.toThrow(/cannot itself be reverted/);

    // Without before-snapshots nothing is safe to compensate.
    const bare = await seedOpenChangeSet();
    const { lock } = await approve(bare.ctx, bare.changeSetId, bare.planHash);
    const bareHarness = createActionHarness(bare.ctx);
    await executeAction(bareHarness.ctx, {
      changeSetId: bare.changeSetId,
      executionRunId: lock.executionRunId,
    });
    for (const stepKey of ["step_1", "step_2"]) {
      await bare.ctx.db.patch(String(stepRow(bare.ctx, bare.changeSetId, stepKey)?._id), {
        beforeSnapshotJson: undefined,
      });
    }
    await expect(
      synthesizeRevertPr(bare.ctx, {
        changeSetId: bare.changeSetId,
        demoSessionId: "visitor-a",
      }),
    ).rejects.toThrow(/Nothing can be reverted/);
  });
});

describe("planRevertSteps", () => {
  const base = {
    manifestVersion: "1.0.0",
    omitted: false,
    status: "SUCCEEDED",
    reversibilityTier: "REVERSIBLE" as const,
  };

  it("orders reverts so a step waits for every later step that transitively depended on it", () => {
    const steps: RevertSourceStep[] = [
      {
        ...base,
        stepKey: "a",
        connector: "linear",
        action: "issues.update",
        argsJson: JSON.stringify({ stateId: "s1" }),
        dependsOnStepKeys: [],
        beforeSnapshotJson: JSON.stringify({ id: "L-1", stateId: "s0" }),
        productionResourceId: "lin_a",
      },
      {
        ...base,
        stepKey: "mid",
        connector: "email",
        action: "resend.emails.send",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        argsJson: "{}",
        dependsOnStepKeys: ["a"],
      },
      {
        ...base,
        stepKey: "c",
        connector: "linear",
        action: "issues.update",
        argsJson: JSON.stringify({ stateId: "s2" }),
        dependsOnStepKeys: ["mid"],
        beforeSnapshotJson: JSON.stringify({ id: "L-2", stateId: "s1" }),
        productionResourceId: "lin_c",
      },
    ];
    const plan = planRevertSteps(steps);

    expect(plan.steps.map((s) => s.stepKey)).toEqual(["revert_c", "revert_a"]);
    expect(plan.steps[1]?.dependsOnStepKeys).toEqual(["revert_c"]);
    expect(plan.skipped.map((s) => s.stepKey)).toEqual(["mid"]);
  });

  it("does not watch server-managed fields such as updatedAt in the post-commit precondition", () => {
    const plan = planRevertSteps([
      {
        ...base,
        stepKey: "a",
        connector: "linear",
        action: "issues.update",
        argsJson: JSON.stringify({ stateId: "s1" }),
        dependsOnStepKeys: [],
        beforeSnapshotJson: JSON.stringify({
          id: "L-1",
          stateId: "s0",
          updatedAt: "2026-12-01T00:00:00Z",
        }),
        productionResourceId: "lin_a",
      },
    ]);
    const watched = plan.steps[0]?.precondition?.watchedFields ?? [];
    expect(watched).toContain("stateId");
    expect(watched).not.toContain("updatedAt");
  });

  it("skips connectors without a manifest and steps without an inverse", () => {
    const plan = planRevertSteps([
      {
        ...base,
        stepKey: "x",
        connector: "salesforce",
        action: "leads.update",
        argsJson: "{}",
        dependsOnStepKeys: [],
        beforeSnapshotJson: "{}",
      },
      {
        ...base,
        stepKey: "y",
        connector: "linear",
        action: "issues.get",
        argsJson: "{}",
        dependsOnStepKeys: [],
        beforeSnapshotJson: "{}",
      },
    ]);
    expect(plan.steps).toEqual([]);
    expect(plan.skipped.map((s) => s.stepKey).sort()).toEqual(["x", "y"]);
  });
});

describe("revert across a recovery chain", () => {
  /** step_2 fails, its Recovery PR merges: step_2 is SUCCEEDED in both. */
  async function recoveredChangeSet() {
    const seeded = await seedOpenChangeSet({ simulatedFailure: "step_2" });
    const { ctx, changeSetId } = seeded;
    await ctx.db.patch(String(stepRow(ctx, changeSetId, "step_1")?._id), {
      beforeSnapshotJson: JSON.stringify(STRIPE_BEFORE),
    });
    await ctx.db.patch(String(stepRow(ctx, changeSetId, "step_2")?._id), {
      beforeSnapshotJson: JSON.stringify(LINEAR_BEFORE),
    });
    const harness = createActionHarness(ctx);
    const first = await approve(ctx, changeSetId, seeded.planHash);
    const failed = await executeAction(harness.ctx, {
      changeSetId,
      executionRunId: first.lock.executionRunId,
    });
    expect(failed.status).toBe("PARTIAL_FAILED");
    const recoveryId = String(failed.recoveryChangeSetId);
    await reconcileStep(ctx, {
      changeSetId,
      stepKey: "step_2",
      action: "RUN_RECONCILE_CHECK",
      demoSessionId: "visitor-a",
    });
    // step_3 was skipped before it ever ran; leave it out of the Recovery PR.
    const settled = await toggleOmitStep(ctx, {
      changeSetId: recoveryId,
      stepKey: "step_3",
      omitted: true,
      demoSessionId: "visitor-a",
    });
    const second = await approve(ctx, recoveryId, String(settled.planHash));
    const merged = await executeAction(harness.ctx, {
      changeSetId: recoveryId,
      executionRunId: second.lock.executionRunId,
    });
    expect(merged.status).toBe("MERGED");
    expect(stepRow(ctx, changeSetId, "step_2")?.status).toBe("SUCCEEDED");
    return { ctx, changeSetId, recoveryId };
  }

  it("Recovery PR first: the root revert leaves the recovered step to the first Revert PR", async () => {
    const { ctx, changeSetId, recoveryId } = await recoveredChangeSet();
    const viaRecovery = await synthesizeRevertPr(ctx, {
      changeSetId: recoveryId,
      demoSessionId: "visitor-a",
    });
    expect(viaRecovery.stepKeys).toEqual(["revert_step_2"]);

    const viaRoot = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    expect(viaRoot.stepKeys).toEqual(["revert_step_1"]);
    expect(viaRoot.skipped.map((s: { stepKey: string }) => s.stepKey)).toContain("step_2");
  });

  it("root first: a Revert PR of the Recovery PR has nothing left to revert", async () => {
    const { ctx, changeSetId, recoveryId } = await recoveredChangeSet();
    const viaRoot = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    expect(viaRoot.stepKeys).toEqual(["revert_step_2", "revert_step_1"]);

    await expect(
      synthesizeRevertPr(ctx, { changeSetId: recoveryId, demoSessionId: "visitor-a" }),
    ).rejects.toThrow(/Already reverted by another Revert PR/);
  });

  it("keeps owning an omitted step: un-omitting it cannot revert the step twice", async () => {
    const { ctx, changeSetId, recoveryId } = await recoveredChangeSet();
    const viaRoot = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    const rootRevertId = String(viaRoot.revertChangeSetId);
    for (const stepKey of ["revert_step_1", "revert_step_2"]) {
      await toggleOmitStep(ctx, {
        changeSetId: rootRevertId,
        stepKey,
        omitted: true,
        demoSessionId: "visitor-a",
      });
    }

    // The Recovery PR's Revert PR must not take a step the root PR still owns.
    await expect(
      synthesizeRevertPr(ctx, { changeSetId: recoveryId, demoSessionId: "visitor-a" }),
    ).rejects.toThrow(/Already reverted by another Revert PR/);
  });

  it("frees an omitted step once its Revert PR has merged without it", async () => {
    const { ctx, changeSetId, recoveryId } = await recoveredChangeSet();
    const viaRoot = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    const rootRevertId = String(viaRoot.revertChangeSetId);
    for (const stepKey of ["revert_step_1", "revert_step_2"]) {
      await toggleOmitStep(ctx, {
        changeSetId: rootRevertId,
        stepKey,
        omitted: true,
        demoSessionId: "visitor-a",
      });
    }
    await ctx.db.patch(rootRevertId, { status: "MERGED" });

    const viaRecovery = await synthesizeRevertPr(ctx, {
      changeSetId: recoveryId,
      demoSessionId: "visitor-a",
    });
    expect(viaRecovery.stepKeys).toEqual(["revert_step_2"]);
  });

  it("a rejected Revert PR releases its steps", async () => {
    const { ctx, changeSetId, recoveryId } = await recoveredChangeSet();
    const viaRoot = await synthesizeRevertPr(ctx, { changeSetId, demoSessionId: "visitor-a" });
    await ctx.db.patch(String(viaRoot.revertChangeSetId), { status: "REJECTED" });
    const viaRecovery = await synthesizeRevertPr(ctx, {
      changeSetId: recoveryId,
      demoSessionId: "visitor-a",
    });
    expect(viaRecovery.stepKeys).toEqual(["revert_step_2"]);
  });
});
