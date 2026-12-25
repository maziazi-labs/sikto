import { afterEach, beforeEach, describe, expect, it } from "vitest";

import * as changeSets from "../convex/changeSets.js";
import { checkCasPreflight } from "../convex/lib/commitDagOps.js";
import { handlerOf } from "./mockConvex.js";
import {
  SIGNING_KEY,
  approve,
  createActionHarness,
  executeAction,
  row,
  seedOpenChangeSet,
  stepRow,
  type AnyHandler,
} from "./harness.js";

const toggleOmitStep = handlerOf(changeSets.toggleOmitStep) as AnyHandler;
const resolveConflict = handlerOf(changeSets.resolveConflict) as AnyHandler;

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
});

async function merge(ctx: any, changeSetId: string, planHash: string) {
  const { lock } = await approve(ctx, changeSetId, planHash);
  const harness = createActionHarness(ctx);
  const result = await executeAction(harness.ctx, {
    changeSetId,
    executionRunId: lock.executionRunId,
  });
  return { result, calls: harness.calls };
}

async function conflictedChangeSet() {
  const seeded = await seedOpenChangeSet({ simulatedDrift: true });
  const { result } = await merge(seeded.ctx, seeded.changeSetId, seeded.planHash);
  expect(result.status).toBe("CONFLICT");
  return seeded;
}

const changeSetRow = (ctx: any, id: string) =>
  row(ctx, "changeSets", (candidate) => candidate._id === id) as any;

const auditTypes = (ctx: any, id: string) =>
  (ctx.tables.auditLedger ?? [])
    .filter((entry: any) => entry.changeSetId === id)
    .map((entry: any) => entry.eventType);

describe("changeSets:resolveConflict", () => {
  it("DROP_STEP omits the step and its dependents, then merges the rest", async () => {
    const { ctx, changeSetId, planHash } = await conflictedChangeSet();

    const resolved = await resolveConflict(ctx, {
      changeSetId,
      resolution: "DROP_STEP",
      stepKey: "step_3",
      demoSessionId: "visitor-a",
    });

    expect(resolved).toMatchObject({
      status: "OPEN",
      revision: 2,
      droppedStepKeys: ["step_3", "step_4"],
    });
    expect(resolved.planHash).not.toBe(planHash);
    expect(changeSetRow(ctx, changeSetId)).toMatchObject({
      status: "OPEN",
      conflictJson: undefined,
    });
    expect(auditTypes(ctx, changeSetId)).toContain("CONFLICT_RESOLVED");

    const { result, calls } = await merge(ctx, changeSetId, resolved.planHash);
    expect(result.status).toBe("MERGED");
    const dispatched = calls
      .filter((call) => call.name === "commitDagState:markStepDispatching")
      .map((call) => call.args.stepKey);
    expect(dispatched).toEqual(["step_1", "step_2"]);
    expect(stepRow(ctx, changeSetId, "step_3")).toMatchObject({
      omitted: true,
      status: "STAGED",
    });
  });

  it("RERUN_AGENT rejects the stale plan and never reopens it for merge", async () => {
    const { ctx, changeSetId, planHash } = await conflictedChangeSet();

    const resolved = await resolveConflict(ctx, {
      changeSetId,
      resolution: "RERUN_AGENT",
      demoSessionId: "visitor-a",
    });

    expect(resolved.status).toBe("REJECTED");
    await expect(approve(ctx, changeSetId, planHash)).rejects.toThrow(/not OPEN/);
  });

  it("refuses another visitor, a step without a conflict, and a PR without one", async () => {
    const { ctx, changeSetId } = await conflictedChangeSet();
    const drop = {
      changeSetId,
      resolution: "DROP_STEP",
      stepKey: "step_3",
      demoSessionId: "visitor-a",
    };

    await expect(
      resolveConflict(ctx, { ...drop, demoSessionId: "visitor-b" }),
    ).rejects.toThrow(/isolated/);
    await expect(
      resolveConflict(ctx, { ...drop, stepKey: "step_1" }),
    ).rejects.toThrow(/not part of the conflict/);
    expect(changeSetRow(ctx, changeSetId).status).toBe("CONFLICT");

    const open = await seedOpenChangeSet();
    await expect(
      resolveConflict(open.ctx, { ...drop, changeSetId: open.changeSetId }),
    ).rejects.toThrow(/not in CONFLICT/);
  });

  it("conflicts again when the dropped step is re-enabled over the same drift", async () => {
    const { ctx, changeSetId } = await conflictedChangeSet();
    await resolveConflict(ctx, {
      changeSetId,
      resolution: "DROP_STEP",
      stepKey: "step_3",
      demoSessionId: "visitor-a",
    });

    const enabled = await toggleOmitStep(ctx, {
      changeSetId,
      stepKey: "step_3",
      omitted: false,
      demoSessionId: "visitor-a",
    });
    const { result, calls } = await merge(ctx, changeSetId, enabled.planHash);

    expect(result.status).toBe("CONFLICT");
    expect(calls.map((call) => call.name)).not.toContain(
      "commitDagState:markStepDispatching",
    );
  });

  it("rejects the PR when dropping the conflict leaves nothing to commit", async () => {
    const { ctx, changeSetId } = await conflictedChangeSet();
    for (const key of ["step_1", "step_2"]) {
      (stepRow(ctx, changeSetId, key) as any).omitted = true;
    }

    const resolved = await resolveConflict(ctx, {
      changeSetId,
      resolution: "DROP_STEP",
      stepKey: "step_3",
      demoSessionId: "visitor-a",
    });

    expect(resolved.status).toBe("REJECTED");
  });
});

describe("checkCasPreflight with omitted steps", () => {
  it("still checks a resource whose id is only a prefix of an omitted step's", async () => {
    const { ctx, changeSetId } = await seedOpenChangeSet();
    const steps = (ctx.tables.changeSetSteps as any[])
      .filter((step) => step.changeSetId === changeSetId)
      .map((step) => ({ ...step, omitted: step.stepKey === "step_3" }));
    const [snapshot] = ctx.tables.readSetSnapshots as any[];
    const preflight = (resourceId: string) =>
      checkCasPreflight({
        steps,
        snapshots: [{ ...snapshot, resourceId }],
        simulatedDrift: true,
      }).drifted;

    expect(preflight("ch_456")).toBe(false);
    expect(preflight("ch_45")).toBe(true);
  });
});
