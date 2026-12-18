import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { getFunctionName } from "convex/server";

import {
  buildIdempotencyKey,
  checkCasPreflight,
  orderSteps,
  simulateStepDispatch,
  substituteStagedValues,
} from "../commitDagOps.js";
import * as changeSets from "../../changeSets.js";
import * as commitDag from "../../commitDag.js";
import * as commitDagState from "../../commitDagState.js";
import * as recovery from "../../recovery.js";
import { createMockCtx, handlerOf, type MockConvexCtx } from "./mockConvex.js";

type AnyHandler = (ctx: any, args: any) => Promise<any>;

function actionHandler(func: unknown): AnyHandler {
  return (func as { _handler: AnyHandler })._handler;
}

const createDraft = handlerOf(changeSets.createDraft) as AnyHandler;
const stageStep = handlerOf(changeSets.stageStep) as AnyHandler;
const saveReadSnapshot = handlerOf(changeSets.saveReadSnapshot) as AnyHandler;
const finalizeDraftToOpen = handlerOf(changeSets.finalizeDraftToOpen) as AnyHandler;
const toggleSimulatedDrift = handlerOf(changeSets.toggleSimulatedDrift) as AnyHandler;
const setSimulatedFailureStep = handlerOf(changeSets.setSimulatedFailureStep) as AnyHandler;
const approveAndLock = handlerOf(commitDagState.approveAndLock) as AnyHandler;
const executeAction = actionHandler(commitDag.execute);
const reapStuckAction = actionHandler(commitDag.reapStuckCommit);

const SIGNING_KEY = "11".repeat(32);

const REFUND_HANDLE = "staged://stripe/refund/01J3";

const DAG_STEPS = [
  {
    stepKey: "step_1",
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "subscriptions.update",
    reversibilityTier: "REVERSIBLE" as const,
    argsJson: JSON.stringify({ subscription: "sub_acme_pro" }),
    dependsOnStepKeys: [],
    omitted: false,
  },
  {
    stepKey: "step_2",
    connector: "linear",
    manifestVersion: "1.0.0",
    action: "issues.update",
    reversibilityTier: "REVERSIBLE" as const,
    argsJson: JSON.stringify({ id: "SUP-412", stateId: "state_done" }),
    dependsOnStepKeys: ["step_1"],
    omitted: false,
  },
  {
    stepKey: "step_3",
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX" as const,
    argsJson: JSON.stringify({ charge: "ch_456", amount: 9900 }),
    dependsOnStepKeys: ["step_1"],
    omitted: false,
  },
  {
    stepKey: "step_4",
    connector: "email",
    manifestVersion: "1.0.0",
    action: "resend.emails.send",
    reversibilityTier: "IRREVERSIBLE_OUTBOX" as const,
    argsJson: JSON.stringify({
      to: "maya@acme.co",
      subject: "Refund confirmation",
      body: "Your refund of {{step_3.id}} is on the way.",
    }),
    dependsOnStepKeys: ["step_3"],
    omitted: false,
  },
];

function withScheduler(mock: MockConvexCtx) {
  const scheduled: Array<{ delayMs: number; name: string; args: any }> = [];
  const ctx = {
    ...mock,
    scheduler: {
      async runAfter(delayMs: number, ref: unknown, args: unknown) {
        scheduled.push({ delayMs, name: getFunctionName(ref as never), args });
        return `sched_${scheduled.length}`;
      },
    },
  };
  return { ctx, scheduled };
}

function createActionHarness(mock: MockConvexCtx) {
  const calls: Array<{ name: string; args: any }> = [];
  const queries: Record<string, unknown> = {
    "commitDagState:getExecutionBundle": commitDagState.getExecutionBundle,
  };
  const mutations: Record<string, unknown> = {
    "commitDagState:markStepDispatching": commitDagState.markStepDispatching,
    "commitDagState:markStepSucceeded": commitDagState.markStepSucceeded,
    "commitDagState:markStepFailed": commitDagState.markStepFailed,
    "commitDagState:markStepSkipped": commitDagState.markStepSkipped,
    "commitDagState:markCommitMerged": commitDagState.markCommitMerged,
    "commitDagState:markCommitFailed": commitDagState.markCommitFailed,
    "commitDagState:markCommitConflict": commitDagState.markCommitConflict,
    "commitDagState:releaseCommitLock": commitDagState.releaseCommitLock,
    "commitDagState:markStuckStepsAmbiguous":
      commitDagState.markStuckStepsAmbiguous,
    "recovery:spawnRecoveryPr": recovery.spawnRecoveryPr,
  };
  const ctx = {
    runQuery: async (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as never);
      const fn = queries[name];
      if (!fn) throw new Error(`Unknown query ${name}`);
      return handlerOf(fn)(mock, args as never);
    },
    runMutation: async (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as never);
      calls.push({ name, args });
      const fn = mutations[name];
      if (!fn) throw new Error(`Unknown mutation ${name}`);
      return handlerOf(fn)(mock, args as never);
    },
  };
  return { ctx, calls };
}

async function stageDemoSteps(
  ctx: MockConvexCtx,
  changeSetId: string,
  demoSessionId = "visitor-a",
) {
  const steps = [
    ["step_1", "stripe", "subscriptions.update", "REVERSIBLE", "staged://stripe/subscription/01J1", { subscription: "sub_acme_pro", proration_behavior: "none" }, []],
    ["step_2", "linear", "issues.update", "REVERSIBLE", "staged://linear/issue/01J2", { id: "SUP-412", stateId: "state_done" }, ["step_1"]],
    ["step_3", "stripe", "refunds.create", "IRREVERSIBLE_OUTBOX", REFUND_HANDLE, { charge: "ch_456", amount: 9900 }, ["step_1"]],
    ["step_4", "email", "resend.emails.send", "IRREVERSIBLE_OUTBOX", "staged://email/message/01J4", { to: "maya@acme.co", subject: "Refund confirmation", body: "Your refund of {{step_3.id}} is on the way." }, ["step_3"]],
  ] as const;
  for (const [stepKey, connector, action, tier, handle, args, deps] of steps) {
    await stageStep(ctx, {
      changeSetId,
      demoSessionId,
      stepKey,
      connector,
      manifestVersion: "1.0.0",
      action,
      reversibilityTier: tier,
      symbolicHandle: handle,
      argsJson: JSON.stringify(args),
      beforeSnapshotJson: JSON.stringify({ id: stepKey }),
      semanticDiffJson: JSON.stringify({ summary: stepKey }),
      dependsOnStepKeys: [...deps],
    });
  }
  await saveReadSnapshot(ctx, {
    changeSetId,
    demoSessionId,
    connector: "stripe",
    resourceType: "charge",
    resourceId: "ch_456",
    watchedFields: ["charge.amount_refunded"],
    record: { charge: { id: "ch_456", amount_refunded: 0 } },
  });
}

async function seedOpenChangeSet(
  options: { simulatedDrift?: boolean; simulatedFailure?: string | null } = {},
) {
  const ctx = createMockCtx();
  const changeSetId = await createDraft(ctx, {
    orgId: "demo-org",
    demoSessionId: "visitor-a",
    targetEnvironment: "sandbox",
    title: "Double billing incident",
    agentId: "agent_1",
    sessionId: "ignored",
    planHash: "initial",
    highestTier: "REVERSIBLE",
  });
  await stageDemoSteps(ctx, changeSetId);
  const plan = await finalizeDraftToOpen(ctx, {
    changeSetId,
    demoSessionId: "visitor-a",
  });
  if (options.simulatedDrift) {
    await toggleSimulatedDrift(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      simulatedDrift: true,
    });
  }
  if (options.simulatedFailure) {
    await setSimulatedFailureStep(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: options.simulatedFailure,
    });
  }
  return { ctx, changeSetId: changeSetId as string, planHash: plan.planHash as string };
}

async function approve(
  ctx: MockConvexCtx,
  changeSetId: string,
  planHash: string,
  demoSessionId: string | undefined = "visitor-a",
) {
  const { ctx: scheduledCtx, scheduled } = withScheduler(ctx);
  const lock = await approveAndLock(scheduledCtx, {
    changeSetId,
    expectedPlanHash: planHash,
    demoSessionId,
  });
  return { lock, scheduled };
}

function row(ctx: MockConvexCtx, table: string, predicate: (r: any) => boolean) {
  return (ctx.tables[table] ?? []).find(predicate);
}

function stepRow(ctx: MockConvexCtx, changeSetId: string, stepKey: string) {
  return row(
    ctx,
    "changeSetSteps",
    (r) => r.changeSetId === changeSetId && r.stepKey === stepKey,
  );
}

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
});

describe("commit DAG pure helpers", () => {
  it("builds the canonical idempotency key", () => {
    expect(buildIdempotencyKey("cs_1", "step_3", 2, 1)).toBe(
      "sikto_cs_1_step_3_v2_a1",
    );
  });

  it("orders steps with Kahn's DAG and the 3-tier barrier", () => {
    const order = orderSteps(DAG_STEPS);
    expect(order.order).toEqual(["step_1", "step_2", "step_3", "step_4"]);
    expect(order.barrierStepKey).toBe("step_3");
    expect(order.highestTier).toBe("IRREVERSIBLE_OUTBOX");
  });

  it("substitutes registered handles and step tokens only", () => {
    const resolved = substituteStagedValues(
      {
        body: "Refund staged://stripe/refund/01J3 and {{step_3.id}}",
        forged: "staged://evil/refund/9999",
        nested: [{ ref: REFUND_HANDLE }],
      },
      {
        handles: { [REFUND_HANDLE]: "re_live_9918" },
        stepIds: { step_3: "re_live_9918" },
      },
    );
    expect(resolved).toEqual({
      body: "Refund re_live_9918 and re_live_9918",
      forged: "staged://evil/refund/9999",
      nested: [{ ref: "re_live_9918" }],
    });
  });

  it("detects CAS drift and returns the 3-way conflict entries", () => {
    const snapshot = {
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["charge.amount_refunded"],
      watchedValuesJson: JSON.stringify({ "charge.amount_refunded": 0 }),
      fieldHash: "",
    };
    const clean = checkCasPreflight({
      snapshots: [snapshot],
      steps: DAG_STEPS,
      simulatedDrift: false,
    });
    expect(clean.drifted).toBe(false);
    expect(clean.entries).toEqual([]);

    const drifted = checkCasPreflight({
      snapshots: [snapshot],
      steps: DAG_STEPS,
      simulatedDrift: true,
    });
    expect(drifted.drifted).toBe(true);
    expect(drifted.entries).toContainEqual(
      expect.objectContaining({
        stepKey: "step_3",
        field: "charge.amount_refunded",
        snapshotValue: 0,
        productionValue: 9900,
        plannedValue: 9900,
        status: "CONFLICT",
      }),
    );
  });

  it("makes step dispatch deterministic and idempotent per key", () => {
    const input = {
      stepKey: "step_3",
      connector: "stripe",
      action: "refunds.create",
      symbolicHandle: REFUND_HANDLE,
      idempotencyKey: "sikto_cs_1_step_3_v1_a1",
      resolvedArgs: { charge: "ch_456", amount: 9900 },
    };
    const first = simulateStepDispatch(input);
    expect(first).toEqual(simulateStepDispatch(input));
    expect(first.productionResourceId).toMatch(/^re_live_[0-9a-f]{8}$/);
    expect(
      simulateStepDispatch({ ...input, idempotencyKey: `${input.idempotencyKey}1` })
        .productionResourceId,
    ).not.toBe(first.productionResourceId);
  });
});

describe("approveAndLock", () => {
  it("signs the approval, locks the change set, and schedules execute + 90s watchdog", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    const { lock, scheduled } = await approve(ctx, changeSetId, planHash);

    expect(lock.status).toBe("COMMITTING");
    expect(lock.executionRunId).toMatch(/^run_/);
    expect(scheduled).toHaveLength(2);
    expect(scheduled[0]).toMatchObject({
      delayMs: 0,
      name: "commitDag:execute",
      args: { changeSetId, executionRunId: lock.executionRunId },
    });
    expect(scheduled[1]).toMatchObject({
      delayMs: 90_000,
      name: "commitDag:reapStuckCommit",
      args: { changeSetId, executionRunId: lock.executionRunId },
    });

    const changeSet = row(ctx, "changeSets", (r) => r._id === changeSetId);
    expect(changeSet?.status).toBe("COMMITTING");
    expect(changeSet?.executionRunId).toBe(lock.executionRunId);

    const approval = row(ctx, "approvalEvents", (r) => r.changeSetId === changeSetId);
    expect(approval).toMatchObject({
      decision: "APPROVE",
      actorRole: "sandbox_approver",
      revision: 1,
      planHash,
      orgId: "demo-org",
    });
    expect(String(approval?.signature)).toMatch(/^[0-9a-f]{128}$/);
    expect(String(approval?.jti).length).toBeGreaterThan(0);
    expect(Number(approval?.expiresAt)).toBeGreaterThan(Number(approval?.issuedAt));
  });

  it("rejects a double-click merge and a stale planHash", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    await approve(ctx, changeSetId, planHash);

    await expect(approve(ctx, changeSetId, planHash)).rejects.toThrow(/not OPEN/);
    const approvals = (ctx.tables.approvalEvents ?? []).filter(
      (r) => r.changeSetId === changeSetId,
    );
    expect(approvals).toHaveLength(1);

    const second = await seedOpenChangeSet();
    await expect(
      approve(second.ctx, second.changeSetId, "deadbeef"),
    ).rejects.toThrow(/Plan hash mismatch/);
  });

  it("enforces sandbox isolation while locking", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    await expect(
      approve(ctx, changeSetId, planHash, "other-visitor"),
    ).rejects.toThrow(/isolated per demoSessionId/);
    const { ctx: scheduledCtx } = withScheduler(ctx);
    await expect(
      approveAndLock(scheduledCtx, { changeSetId, expectedPlanHash: planHash }),
    ).rejects.toThrow(/demoSessionId/);
  });
});

describe("commitDag.execute", () => {
  it("executes in topological order, substitutes live ids, and merges", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    const { lock } = await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeAction(harness.ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });
    expect(result.status).toBe("MERGED");

    const changeSet = row(ctx, "changeSets", (r) => r._id === changeSetId);
    expect(changeSet?.status).toBe("MERGED");
    expect(changeSet?.executionError).toBeUndefined();

    const dispatchOrder = harness.calls
      .filter((call) => call.name === "commitDagState:markStepDispatching")
      .map((call) => call.args.stepKey);
    expect(dispatchOrder).toEqual(["step_1", "step_2", "step_3", "step_4"]);

    for (const key of ["step_1", "step_2", "step_3", "step_4"]) {
      expect(stepRow(ctx, changeSetId, key)?.status).toBe("SUCCEEDED");
    }
    const step3 = stepRow(ctx, changeSetId, "step_3");
    const step4 = stepRow(ctx, changeSetId, "step_4");
    expect(step3?.productionResourceId).toMatch(/^re_live_[0-9a-f]{8}$/);
    expect(step3?.idempotencyKey).toBe(
      `sikto_${changeSetId}_step_3_v1_a1`,
    );
    const output = JSON.parse(String(step4?.productionOutputJson));
    expect(output.resolvedArgs.body).toBe(
      `Your refund of ${step3?.productionResourceId} is on the way.`,
    );
    expect(String(step4?.productionOutputJson)).not.toContain("{{step_3.id}}");
  });

  it("resumes idempotently without re-dispatching succeeded steps", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    const { lock } = await approve(ctx, changeSetId, planHash);
    const first = createActionHarness(ctx);
    await executeAction(first.ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });

    // Simulate a Convex scheduled-action retry of the same run.
    await ctx.db.patch(changeSetId, {
      status: "COMMITTING",
      executionRunId: lock.executionRunId,
    });
    const retry = createActionHarness(ctx);
    const result = await executeAction(retry.ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });
    expect(result.status).toBe("MERGED");
    expect(
      retry.calls.filter(
        (call) => call.name === "commitDagState:markStepDispatching",
      ),
    ).toEqual([]);
  });

  it("aborts to CONFLICT before any step mutation on drift", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet({
      simulatedDrift: true,
    });
    const { lock } = await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeAction(harness.ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });
    expect(result.status).toBe("CONFLICT");

    const changeSet = row(ctx, "changeSets", (r) => r._id === changeSetId);
    expect(changeSet?.status).toBe("CONFLICT");
    expect(changeSet?.executionRunId).toBeUndefined();
    const conflicts = JSON.parse(String(changeSet?.conflictJson));
    expect(conflicts.entries).toContainEqual(
      expect.objectContaining({
        stepKey: "step_3",
        field: "charge.amount_refunded",
        snapshotValue: 0,
        productionValue: 9900,
      }),
    );
    expect(
      harness.calls.some((call) =>
        call.name.startsWith("commitDagState:markStep"),
      ),
    ).toBe(false);
    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("STAGED");
  });

  it("aborts to OPEN when the approval expired or its signature is invalid", async () => {
    for (const tamper of ["expired", "signature"] as const) {
      const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
      const { lock } = await approve(ctx, changeSetId, planHash);
      const approval = row(ctx, "approvalEvents", (r) => r.changeSetId === changeSetId);
      if (tamper === "expired") {
        await ctx.db.patch(String(approval?._id), { expiresAt: Date.now() - 1_000 });
      } else {
        await ctx.db.patch(String(approval?._id), { signature: "00".repeat(64) });
      }
      const harness = createActionHarness(ctx);

      const result = await executeAction(harness.ctx, {
        changeSetId,
        executionRunId: lock.executionRunId,
      });
      expect(result.status).toBe("aborted");
      const changeSet = row(ctx, "changeSets", (r) => r._id === changeSetId);
      expect(changeSet?.status).toBe("OPEN");
      expect(changeSet?.executionRunId).toBeUndefined();
      expect(String(changeSet?.executionError)).toMatch(/signature|expired/i);
      expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("STAGED");
    }
  });

  it("fails the step and skips dependents on simulatedFailureStepKey", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet({
      simulatedFailure: "step_3",
    });
    const { lock } = await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeAction(harness.ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });
    expect(result.status).toBe("PARTIAL_FAILED");

    expect(stepRow(ctx, changeSetId, "step_1")?.status).toBe("SUCCEEDED");
    expect(stepRow(ctx, changeSetId, "step_2")?.status).toBe("SUCCEEDED");
    const step3 = stepRow(ctx, changeSetId, "step_3");
    expect(step3?.status).toBe("FAILED");
    expect(String(step3?.errorSummary)).toContain("Simulated failure at step_3");
    expect(step3?.productionResourceId).toBeUndefined();
    expect(stepRow(ctx, changeSetId, "step_4")?.status).toBe("SKIPPED");
    expect(row(ctx, "changeSets", (r) => r._id === changeSetId)?.status).toBe(
      "PARTIAL_FAILED",
    );
  });
});

describe("reapStuckCommit watchdog", () => {
  it("marks DISPATCHING steps AMBIGUOUS and spawns a Recovery PR", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    const { lock } = await approve(ctx, changeSetId, planHash);

    for (const [stepKey, resourceId] of [
      ["step_1", "sub_live_1"],
      ["step_2", "lin_live_2"],
    ] as const) {
      await ctx.db.patch(String(stepRow(ctx, changeSetId, stepKey)?._id), {
        status: "SUCCEEDED",
        productionResourceId: resourceId,
      });
    }
    await ctx.db.patch(String(stepRow(ctx, changeSetId, "step_3")?._id), {
      status: "DISPATCHING",
      dispatchedAt: Date.now() - 91_000,
    });

    const harness = createActionHarness(ctx);
    const result = await reapStuckAction(harness.ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });
    expect(result.status).toBe("reaped");
    expect(result.ambiguousStepKeys).toEqual(["step_3"]);

    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("AMBIGUOUS");
    expect(stepRow(ctx, changeSetId, "step_3")?.attemptNonce).toBe(1);
    const parent = row(ctx, "changeSets", (r) => r._id === changeSetId);
    expect(parent?.status).toBe("PARTIAL_FAILED");
    expect(parent?.executionRunId).toBeUndefined();

    const recoveryChangeSetId = result.recoveryChangeSetId as string;
    expect(recoveryChangeSetId).toBeTruthy();
    const child = row(ctx, "changeSets", (r) => r._id === recoveryChangeSetId);
    expect(child).toMatchObject({
      kind: "RECOVERY",
      parentChangeSetId: changeSetId,
      status: "OPEN",
    });
    expect(String(child?.planHash)).toMatch(/^[0-9a-f]{64}$/);
    const inherited = JSON.parse(String(child?.inheritedBindingsJson));
    expect(inherited.stepIds).toMatchObject({
      step_1: "sub_live_1",
      step_2: "lin_live_2",
    });
    expect(inherited.handles).toMatchObject({
      "staged://stripe/subscription/01J1": "sub_live_1",
      "staged://linear/issue/01J2": "lin_live_2",
    });

    const childSteps = (ctx.tables.changeSetSteps ?? []).filter(
      (r) => r.changeSetId === recoveryChangeSetId,
    );
    expect(childSteps.map((r) => r.stepKey)).toEqual(["step_3"]);
    expect(childSteps[0]?.dependsOnStepKeys).toEqual([]);
    expect(childSteps[0]?.idempotencyKey).toBe(
      `sikto_${recoveryChangeSetId}_step_3_v1_a1`,
    );
  });
});
