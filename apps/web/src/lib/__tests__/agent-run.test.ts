import { describe, expect, it, vi } from "vitest";
import { createDoubleBillingScenario } from "@sikto/registry";

import {
  openBillingCase,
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
    seedScenario: record("seedScenario", {
      changeSetId: "cs_seeded_1",
      planHash: "seeded-plan-hash",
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

  it("reads production first and leaves out a refund that already happened", async () => {
    const { api, calls } = fakeApi();
    api.readProduction = async () => [
      {
        connector: "stripe",
        resourceType: "charge",
        resourceId: "ch_456",
        fields: { "charge.amount_refunded": 9900 },
      },
    ];

    const result = await runMastraBillingAgent({}, {}, api);

    expect(result.pushed?.stepKeys).toEqual(["step_1", "step_2"]);
    expect(
      calls.filter((c) => c.fn === "stageStep").map((c) => c.args.action),
    ).toEqual(["subscriptions.update", "issues.update"]);
  });

  it("still opens the full plan when production cannot be read", async () => {
    const { api } = fakeApi();
    api.readProduction = async () => {
      throw new Error("offline");
    };

    const result = await runMastraBillingAgent({}, {}, api);

    expect(result.pushed?.stepKeys).toHaveLength(4);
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

  it("uses the title of the seeded case, in memory and in Convex", async () => {
    const { api, calls } = fakeApi();
    const seededTitle = createDoubleBillingScenario().title;

    const result = await runMastraBillingAgent({}, {}, api);

    expect(result.changeSet.title).toBe(seededTitle);
    expect(calls.find((c) => c.fn === "createDraft")?.args.title).toBe(seededTitle);
  });
});

describe("openBillingCase", () => {
  it("opens the Mastra pull request when the run pushed", async () => {
    const { api, calls } = fakeApi();

    const opened = await openBillingCase({ demoSessionId: "visitor-7", api });

    expect(opened).toMatchObject({
      source: "mastra",
      changeSetId: "cs_convex_1",
      planHash: "convex-plan-hash",
      stepKeys: ["step_1", "step_2", "step_3", "step_4"],
    });
    expect(calls.map((c) => c.fn)).not.toContain("seedScenario");
  });

  it("seeds the double-billing case when the run throws", async () => {
    const { api, calls } = fakeApi();

    const opened = await openBillingCase({
      demoSessionId: "visitor-7",
      api,
      runAgent: async () => {
        throw new Error("model quota exhausted");
      },
    });

    expect(opened).toMatchObject({
      source: "seeded",
      changeSetId: "cs_seeded_1",
      stepKeys: ["step_1", "step_2", "step_3", "step_4"],
    });
    expect(opened.fallbackReason).toMatch(/model quota exhausted/);
    expect(calls.find((c) => c.fn === "seedScenario")?.args).toEqual({
      demoSessionId: "visitor-7",
      scenario: "double-billing",
    });
    expect(calls.map((c) => c.fn)).toEqual(["seedScenario"]);
  });

  it("seeds without calling the agent when the shared limit is reached", async () => {
    const { api, calls } = fakeApi();
    const runAgent = vi.fn(async () => {
      throw new Error("the agent must not run when rate limited");
    });

    const opened = await openBillingCase({
      demoSessionId: "judges-room",
      api,
      rateLimitRetryAfterMs: 30_000,
      runAgent,
    });

    expect(runAgent).not.toHaveBeenCalled();
    expect(opened).toMatchObject({
      source: "seeded",
      changeSetId: "cs_seeded_1",
    });
    expect(opened.fallbackReason).toMatch(/Rate limit reached/);
    expect(calls.map((c) => c.fn)).toEqual(["seedScenario"]);
  });

  it("seeds the double-billing case when the run pushed nothing", async () => {
    const { api, calls } = fakeApi();

    const opened = await openBillingCase({
      demoSessionId: "visitor-7",
      api,
      runAgent: async () => {
        const base = await runMastraBillingAgent({}, {});
        return base;
      },
    });

    expect(opened).toMatchObject({
      source: "seeded",
      changeSetId: "cs_seeded_1",
    });
    expect(opened.fallbackReason).toMatch(/CONVEX_URL/);
    expect(calls.map((c) => c.fn)).toEqual(["seedScenario"]);
  });

  it("keeps the plan in memory and says why when Convex is not configured", async () => {
    const opened = await openBillingCase({ env: {} });

    expect(opened.source).toBe("unstaged");
    expect(opened.changeSetId).toBeUndefined();
    expect(opened.fallbackReason).toMatch(/CONVEX_URL/);
    expect(opened.stepKeys).toEqual(["step_1", "step_2", "step_3", "step_4"]);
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
