import { describe, expect, it, vi } from "vitest";

import {
  pushChangeSetToConvex,
  runMastraBillingAgent,
  type ConvexStagingApi,
} from "../agent-run";

function fakeApi() {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const record =
    <R>(fn: string, result: R) =>
    async (args: Record<string, unknown>) => {
      calls.push({ fn, args });
      return result;
    };
  const api: ConvexStagingApi = {
    createDraft: record("createDraft", "cs_convex_1"),
    stageStep: record("stageStep", "step_doc"),
    saveReadSnapshot: record("saveReadSnapshot", "snap_doc"),
    finalizeDraftToOpen: record("finalizeDraftToOpen", {
      changeSetId: "cs_convex_1",
      status: "OPEN" as const,
      planHash: "convex-plan-hash",
    }),
  };
  return { api, calls };
}

describe("runMastraBillingAgent (mock model, no OPENAI_API_KEY)", () => {
  it("opens one Business PR of 4 chained steps in Convex, in under 3 seconds", async () => {
    const { api, calls } = fakeApi();

    const result = await runMastraBillingAgent({}, {}, api);

    expect(result.mode).toBe("mock");
    expect(result.durationMs).toBeLessThan(3000);
    expect(result.pushed).toMatchObject({
      changeSetId: "cs_convex_1",
      planHash: "convex-plan-hash",
      stepKeys: ["step_1", "step_2", "step_3", "step_4"],
    });
    expect(calls.map((c) => c.fn)).toEqual([
      "createDraft",
      "saveReadSnapshot",
      "stageStep",
      "stageStep",
      "stageStep",
      "stageStep",
      "finalizeDraftToOpen",
    ]);
  });

  it("writes the steps in order, with their dependencies and sandbox ownership", async () => {
    const { api, calls } = fakeApi();

    await runMastraBillingAgent({ demoSessionId: "visitor-9" }, {}, api);

    const draft = calls[0]?.args;
    expect(draft).toMatchObject({
      orgId: "demo-org",
      // The drift and failure controls only accept the sandbox environment.
      targetEnvironment: "sandbox",
      sessionId: "visitor-9",
      demoSessionId: "visitor-9",
      highestTier: "IRREVERSIBLE_OUTBOX",
    });
    const steps = calls.filter((c) => c.fn === "stageStep").map((c) => c.args);
    expect(steps.map((s) => s.stepKey)).toEqual(["step_1", "step_2", "step_3", "step_4"]);
    expect(steps.map((s) => s.orderIndex)).toEqual([1, 2, 3, 4]);
    expect(steps[3]?.dependsOnStepKeys).toEqual(["step_3"]);
    for (const step of steps) {
      expect(step.changeSetId).toBe("cs_convex_1");
      expect(step.demoSessionId).toBe("visitor-9");
      expect(typeof step.symbolicHandle).toBe("string");
      expect(() => JSON.parse(step.argsJson as string)).not.toThrow();
      expect(() => JSON.parse(step.semanticDiffJson as string)).not.toThrow();
    }
  });

  it("records the charge read the refund depends on, so drift can conflict", async () => {
    const { api, calls } = fakeApi();

    await runMastraBillingAgent({}, {}, api);

    const reads = calls.filter((c) => c.fn === "saveReadSnapshot").map((c) => c.args);
    expect(reads).toHaveLength(1);
    expect(reads[0]).toMatchObject({
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["charge.amount_refunded"],
      record: { charge: { id: "ch_456", amount_refunded: 0 } },
    });
  });

  it("records the prior state of the steps a Revert PR has to restore", async () => {
    const { api, calls } = fakeApi();

    await runMastraBillingAgent({}, {}, api);

    const before = calls
      .filter((c) => c.fn === "stageStep")
      .map((c) => JSON.parse((c.args.beforeSnapshotJson as string | undefined) ?? "null"));
    expect(before[0]).toMatchObject({ id: "sub_acme_pro" });
    expect(before[1]).toMatchObject({ id: "SUP-412", stateId: "state_in_progress" });
  });

  it("invents no prior state for a resource the simulator does not know", async () => {
    const { api, calls } = fakeApi();
    const base = (await runMastraBillingAgent({}, {})).changeSet;
    const steps = base.steps.map((step) => ({
      ...step,
      args: { ...step.args, subscription: "sub_x", charge: "ch_x", id: "ID-x" },
    }));

    await pushChangeSetToConvex(api, { ...base, steps });

    expect(calls.map((c) => c.fn)).not.toContain("saveReadSnapshot");
    for (const call of calls.filter((c) => c.fn === "stageStep")) {
      expect(call.args.beforeSnapshotJson).toBeUndefined();
    }
  });

  it("stages in memory and says why when Convex is not configured", async () => {
    const result = await runMastraBillingAgent({}, {});

    expect(result.pushed).toBeUndefined();
    expect(result.pushSkippedReason).toMatch(/CONVEX_URL/);
    expect(result.changeSet.steps).toHaveLength(4);
  });
});

describe("pushChangeSetToConvex", () => {
  it("rebuilds nested records for read snapshots", async () => {
    const { api, calls } = fakeApi();
    const base = (await runMastraBillingAgent({}, {})).changeSet;
    const changeSet = {
      ...base,
      readSetSnapshots: [
        {
          connector: "stripe",
          resourceType: "charge",
          resourceId: "ch_456",
          watchedFields: ["charge.amount_refunded"],
          watchedValues: { "charge.amount_refunded": 0 },
          capturedAt: 1,
        },
      ],
    };

    await pushChangeSetToConvex(api, changeSet);

    const snapshot = calls.find((c) => c.fn === "saveReadSnapshot")?.args;
    expect(snapshot?.record).toEqual({ charge: { amount_refunded: 0 } });
    expect(calls.findIndex((c) => c.fn === "saveReadSnapshot")).toBeLessThan(
      calls.findIndex((c) => c.fn === "stageStep"),
    );
  });

  it("propagates a Convex failure", async () => {
    const { api } = fakeApi();
    api.stageStep = vi.fn().mockRejectedValue(new Error("convex rejected the step"));
    const base = (await runMastraBillingAgent({}, {})).changeSet;

    await expect(pushChangeSetToConvex(api, base)).rejects.toThrow(/convex rejected/);
  });
});
