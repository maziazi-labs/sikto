import { getFunctionName } from "convex/server";
import { describe, expect, it } from "vitest";
import type { ChangeSetBundle, PrInboxItem, StepStatus } from "@sikto/ui";

import {
  ConvexTransport,
  findRelatedPrs,
  resolveConvexSelection,
  type ConvexTransportRuntime,
} from "../convex-transport";
import { sandboxStore, sandboxTransport } from "../sandbox-store";

const SEED_ID = "cs_double_billing_demo";

function seedRecord() {
  return sandboxTransport.getRecord(SEED_ID);
}

function convexBundle(
  id: string,
  overrides: { simulatedDrift?: boolean; simulatedFailureStepKey?: string | null } = {},
) {
  const seed = seedRecord();
  return {
    changeSet: {
      _id: id,
      orgId: seed.orgId,
      kind: seed.kind,
      targetEnvironment: seed.targetEnvironment,
      title: seed.title,
      agentId: seed.agentId,
      sessionId: seed.sessionId,
      status: "OPEN" as const,
      revision: seed.revision,
      planHash: seed.planHash,
      estimatedCostUsd: seed.estimatedCostUsd,
      highestTier: seed.highestTier,
      simulatedDrift: overrides.simulatedDrift ?? false,
      simulatedFailureStepKey: overrides.simulatedFailureStepKey ?? undefined,
      createdAt: seed.createdAt,
    },
    steps: seed.steps.map((step) => ({
      stepKey: step.stepKey,
      orderIndex: step.orderIndex,
      connector: step.connector,
      manifestVersion: step.manifestVersion,
      action: step.action,
      reversibilityTier: step.reversibilityTier,
      symbolicHandle: step.symbolicHandle ?? "",
      argsJson: JSON.stringify(step.args),
      semanticDiffJson: JSON.stringify(step.diff),
      dependsOnStepKeys: step.dependsOnStepKeys,
      omitted: step.omitted,
      status: "STAGED" as StepStatus,
    })),
    auditEntries: [],
    readSnapshots: [
      {
        connector: "stripe",
        resourceType: "charge",
        resourceId: "ch_456",
        watchedFields: ["charge.amount_refunded"],
        watchedValuesJson: JSON.stringify({ "charge.amount_refunded": 0 }),
        fieldHash: "snapshot-hash",
        capturedAt: 1_767_000_000_000,
      },
    ],
    approvals: [
      {
        revision: seed.revision,
        planHash: seed.planHash,
        actorId: "sandbox:demo-session",
        actorRole: "approver",
        decision: "APPROVE" as const,
      },
    ],
  };
}

function missingCommitRuntime(bundle: ReturnType<typeof convexBundle>): ConvexTransportRuntime {
  return {
    list: [bundle.changeSet],
    bundle,
    invokeMutation: async () => {
      throw new Error(
        "Could not find public function for 'commitDagState:approveAndLock'",
      );
    },
  };
}

function transportFor(id: string, overrides?: Parameters<typeof convexBundle>[1]) {
  const bundle = convexBundle(id, overrides);
  return new ConvexTransport(missingCommitRuntime(bundle), {
    sessionId: "demo-session",
    orgId: "demo-org",
    demoSessionId: "demo-session",
  });
}

describe("ConvexTransport sandbox fallback for missing PR #27/#7 mutations", () => {
  it("mirrors the Convex id and blocks merge with a conflict on drift", async () => {
    const id = "conv_drift_1";
    const transport = transportFor(id, { simulatedDrift: true });
    await transport.approveAndLock(id, seedRecord().planHash);
    const record = sandboxTransport.getRecord(id);
    expect(record.status).toBe("CONFLICT");
    expect(record.conflicts.length).toBeGreaterThan(0);
  });

  it("resolves a conflict on the mirrored Convex id", async () => {
    const id = "conv_conflict_resolve_1";
    const transport = transportFor(id, { simulatedDrift: true });
    await transport.approveAndLock(id, seedRecord().planHash);
    await transport.resolveConflict(id, "step_3", "RERUN_AGENT");
    const record = sandboxTransport.getRecord(id);
    expect(record.status).toBe("OPEN");
    expect(record.simulatedDrift).toBe(false);
  });

  it("fails step_3, spawns recovery under the Convex id, and reconciles it", async () => {
    const id = "conv_failure_1";
    const transport = transportFor(id, { simulatedFailureStepKey: "step_3" });
    await transport.approveAndLock(id, seedRecord().planHash);
    const parent = sandboxTransport.getRecord(id);
    expect(parent.status).toBe("PARTIAL_FAILED");
    expect(parent.recoveryPr?.changeSetId).toBe(`${id}_recovery`);

    await transport.reconcileStep(
      `${id}_recovery`,
      "step_3",
      "CONFIRM_ALREADY_APPLIED",
    );
    expect(sandboxTransport.getRecord(`${id}_recovery`).steps[0].status).toBe(
      "SUCCEEDED",
    );
  });

  it("merges normally and materializes a Revert PR from the mirrored id", async () => {
    const id = "conv_merge_1";
    const transport = transportFor(id);
    await transport.approveAndLock(id, seedRecord().planHash);
    expect(sandboxTransport.getRecord(id).status).toBe("MERGED");
    const revert = transport.materializeRevert(id);
    expect(revert.changeSet.kind).toBe("REVERT");
    expect(sandboxStore.has(revert.changeSet.changeSetId)).toBe(true);
  });
});

describe("resolveConvexSelection keeps mirror-only PRs selectable", () => {
  it("keeps a mirror-only Recovery PR selected without querying Convex for it", async () => {
    const id = "conv_mirror_recovery_1";
    const transport = transportFor(id, { simulatedFailureStepKey: "step_3" });
    await transport.approveAndLock(id, seedRecord().planHash);
    const recoveryId = `${id}_recovery`;
    expect(sandboxStore.has(recoveryId)).toBe(true);

    expect(resolveConvexSelection(recoveryId, [id])).toEqual({
      bundleChangeSetId: undefined,
      mirrorChangeSetId: recoveryId,
    });
  });

  it("keeps a mirror-only Revert PR selected without querying Convex for it", async () => {
    const id = "conv_mirror_revert_1";
    const transport = transportFor(id);
    await transport.approveAndLock(id, seedRecord().planHash);
    const revertId = transport.materializeRevert(id).changeSet.changeSetId;
    expect(sandboxStore.has(revertId)).toBe(true);

    expect(resolveConvexSelection(revertId, [id])).toEqual({
      bundleChangeSetId: undefined,
      mirrorChangeSetId: revertId,
    });
  });

  it("falls back to the first Convex inbox item for a stale selection", () => {
    expect(resolveConvexSelection("cs_missing", ["cs_convex_1"])).toEqual({
      bundleChangeSetId: "cs_convex_1",
      mirrorChangeSetId: undefined,
    });
  });
});

describe("ConvexTransport sends review actions to Convex", () => {
  function recordingTransport(result: unknown = {}) {
    const calls: Array<{ name: string; args: Record<string, unknown> }> = [];
    const bundle = convexBundle("conv_live_1");
    const transport = new ConvexTransport(
      {
        list: [bundle.changeSet],
        bundle,
        invokeMutation: async (ref, args) => {
          calls.push({ name: getFunctionName(ref as never), args });
          return result;
        },
      },
      { sessionId: "visitor-1", orgId: "demo-org", demoSessionId: "visitor-1" },
    );
    return { transport, calls };
  }

  it("sends the recomputed semantic diff when a step is edited inline", async () => {
    const { transport, calls } = recordingTransport({
      revision: 2,
      planHash: "new-hash",
    });
    await transport.updateStepArgs("conv_live_1", "step_4", {
      args: { body: "Updated body" },
    });
    expect(calls).toEqual([
      {
        name: "changeSets:editStepInline",
        args: {
          changeSetId: "conv_live_1",
          stepKey: "step_4",
          argsJson: JSON.stringify({
            to: "maya@acme.co",
            subject: "Refund confirmation — $99.00",
            body: "Updated body",
          }),
          semanticDiffJson: expect.any(String),
          channel: "web_ui",
          demoSessionId: "visitor-1",
        },
      },
    ]);
    expect(JSON.parse(String(calls[0]!.args.semanticDiffJson))).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "body", after: "Updated body" }),
      ]),
    );
  });

  it("resolves a conflict with changeSets:resolveConflict", async () => {
    const { transport, calls } = recordingTransport();
    await transport.resolveConflict("conv_live_1", "step_3", "DROP_STEP");
    await transport.resolveConflict("conv_live_1", "step_3", "RERUN_AGENT");
    expect(calls).toEqual([
      {
        name: "changeSets:resolveConflict",
        args: {
          changeSetId: "conv_live_1",
          resolution: "DROP_STEP",
          stepKey: "step_3",
          demoSessionId: "visitor-1",
        },
      },
      {
        name: "changeSets:resolveConflict",
        args: {
          changeSetId: "conv_live_1",
          resolution: "RERUN_AGENT",
          demoSessionId: "visitor-1",
        },
      },
    ]);
    await expect(
      transport.resolveConflict("conv_live_1", "step_3", "FORCE_APPLY"),
    ).rejects.toThrow(/not available in Sandbox Mode/);
    expect(sandboxStore.has("conv_live_1")).toBe(false);
  });

  it.each([
    ["RECONCILE_CHECK", "RUN_RECONCILE_CHECK"],
    ["CONFIRM_ALREADY_APPLIED", "CONFIRM_ALREADY_APPLIED"],
    ["CONFIRM_NOT_APPLIED", "CONFIRM_NOT_APPLIED_RETRY"],
    ["SKIP_STEP", "SKIP_STEP"],
  ] as const)("reconciles %s as %s", async (decision, action) => {
    const { transport, calls } = recordingTransport();
    await transport.reconcileStep("conv_live_1", "step_3", decision);
    expect(calls).toEqual([
      {
        name: "recovery:reconcileStep",
        args: {
          changeSetId: "conv_live_1",
          stepKey: "step_3",
          action,
          demoSessionId: "visitor-1",
        },
      },
    ]);
  });

  it("creates a Revert PR with recovery:synthesizeRevertPr", async () => {
    const { transport, calls } = recordingTransport({
      revertChangeSetId: "conv_revert_1",
    });
    await expect(transport.createRevertPr("conv_live_1")).resolves.toBe("conv_revert_1");
    expect(calls.map((call) => call.name)).toEqual(["recovery:synthesizeRevertPr"]);
  });
});

describe("ConvexTransport.getChangeSet", () => {
  it.each([
    [{ summary: "Revert step_1" }, [{ path: "step_1.summary", after: "Revert step_1" }]],
    [{}, []],
    [null, []],
  ])("renders a step diff stored as %j", async (stored, expected) => {
    const bundle = convexBundle("conv_diff_1");
    bundle.steps = [{ ...bundle.steps[0]!, semanticDiffJson: JSON.stringify(stored) }];
    const transport = new ConvexTransport(missingCommitRuntime(bundle), {
      sessionId: "visitor-1",
    });
    expect((await transport.getChangeSet("conv_diff_1")).diff).toEqual(expected);
  });

  it("keeps readSnapshots and approvals from changeSets:getBundle (F3)", async () => {
    const bundle = convexBundle("conv_f3_1");
    const transport = new ConvexTransport(missingCommitRuntime(bundle), {
      sessionId: "visitor-1",
    });
    const result = await transport.getChangeSet("conv_f3_1");
    expect(result.readSnapshots).toEqual([
      {
        connector: "stripe",
        resourceType: "charge",
        resourceId: "ch_456",
        watchedFields: ["charge.amount_refunded"],
        watchedValuesJson: JSON.stringify({ "charge.amount_refunded": 0 }),
        fieldHash: "snapshot-hash",
        capturedAt: 1_767_000_000_000,
      },
    ]);
    expect(result.approvals).toEqual([
      {
        revision: seedRecord().revision,
        planHash: seedRecord().planHash,
        actorId: "sandbox:demo-session",
        actorRole: "approver",
        decision: "APPROVE",
      },
    ]);
  });

  it("keeps per-step args, diff, omitted flag and provider result for StepRail (F5)", async () => {
    const bundle = convexBundle("conv_f5_1");
    bundle.steps = bundle.steps.map((step) =>
      step.stepKey === "step_3"
        ? { ...step, status: "SUCCEEDED" as StepStatus, productionResourceId: "re_live_9918" }
        : step,
    );
    const transport = new ConvexTransport(missingCommitRuntime(bundle), {
      sessionId: "visitor-1",
    });
    const result = await transport.getChangeSet("conv_f5_1");
    const refund = result.steps.find((step) => step.stepKey === "step_3");
    expect(refund?.productionResourceId).toBe("re_live_9918");
    expect(refund?.omitted).toBe(false);
    expect(refund?.args).toMatchObject({ charge: "ch_456", amount: 9900 });
    expect(refund?.diff).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ path: "charge.amount_refunded", before: 0, after: 9900 }),
      ]),
    );
  });
});

describe("ConvexTransport leaves out dependent steps first (F4)", () => {
  it("omits the waiting steps before the chosen step, leaves first", async () => {
    const bundle = convexBundle("conv_f4_1");
    const calls: Array<Record<string, unknown>> = [];
    const transport = new ConvexTransport(
      {
        list: [bundle.changeSet],
        bundle,
        invokeMutation: async (ref, args) => {
          calls.push({ name: getFunctionName(ref as never), ...args });
          return { revision: 5, planHash: "hash-5" };
        },
      },
      { sessionId: "visitor-1", orgId: "demo-org", demoSessionId: "visitor-1" },
    );

    await transport.updateStepArgs("conv_f4_1", "step_1", { omitted: true });
    expect(
      calls.map((call) => [call.stepKey, call.omitted, call.planHash]),
    ).toEqual([
      ["step_4", true, undefined],
      ["step_3", true, undefined],
      ["step_2", true, undefined],
      ["step_1", true, undefined],
    ]);
    expect(calls.every((call) => call.name === "changeSets:toggleOmitStep")).toBe(true);
  });

  it("puts back only the chosen step when omitted is false", async () => {
    const bundle = convexBundle("conv_f4_2");
    const calls: Array<Record<string, unknown>> = [];
    const transport = new ConvexTransport(
      {
        list: [bundle.changeSet],
        bundle,
        invokeMutation: async (ref, args) => {
          calls.push({ name: getFunctionName(ref as never), ...args });
          return { revision: 6, planHash: "hash-6" };
        },
      },
      { sessionId: "visitor-1", orgId: "demo-org", demoSessionId: "visitor-1" },
    );

    await transport.updateStepArgs("conv_f4_2", "step_1", { omitted: false });
    expect(calls.map((call) => [call.stepKey, call.omitted])).toEqual([
      ["step_1", false],
    ]);
  });
});

describe("ConvexTransport.listChangeSets stepCount", () => {
  it("populates stepCount from the loaded bundle and fetched counts", async () => {
    const bundle = convexBundle("conv_count_1");
    const other = convexBundle("conv_count_2").changeSet;
    const transport = new ConvexTransport(
      {
        list: [bundle.changeSet, other],
        bundle,
        fetchStepCount: async (id) => (id === "conv_count_2" ? 7 : undefined),
        invokeMutation: async () => ({}),
      },
      { sessionId: "visitor-1", orgId: "demo-org", demoSessionId: "visitor-1" },
    );
    const items = await transport.listChangeSets();
    expect(items.find((i) => i.changeSetId === "conv_count_1")?.stepCount).toBe(
      bundle.steps.length,
    );
    expect(items.find((i) => i.changeSetId === "conv_count_2")?.stepCount).toBe(7);
  });

  it("uses stepCounts map when no fetcher is wired", async () => {
    const bundle = convexBundle("conv_count_3");
    const transport = new ConvexTransport(
      {
        list: [bundle.changeSet],
        bundle: undefined,
        stepCounts: { conv_count_3: 4 },
        invokeMutation: async () => ({}),
      },
      { sessionId: "visitor-1" },
    );
    expect((await transport.listChangeSets())[0]?.stepCount).toBe(4);
  });
});

describe("findRelatedPrs", () => {
  const bundle = {
    changeSet: { changeSetId: "cs_parent" },
    steps: [
      { stepKey: "step_1", status: "SUCCEEDED" },
      { stepKey: "step_3", status: "FAILED", sentryEventId: "event-1" },
    ],
  } as ChangeSetBundle;
  const item = (overrides: Partial<PrInboxItem>) =>
    ({
      changeSetId: "cs_child",
      title: "Child",
      status: "OPEN",
      planHash: "hash",
      parentChangeSetId: "cs_parent",
      ...overrides,
    }) as PrInboxItem;

  it("links the live Recovery and Revert PRs of the selected change set", () => {
    const related = findRelatedPrs(
      [
        item({ changeSetId: "cs_rejected", kind: "RECOVERY", status: "REJECTED" }),
        item({ changeSetId: "cs_other", kind: "RECOVERY", parentChangeSetId: "cs_x" }),
        item({ changeSetId: "cs_recovery", kind: "RECOVERY" }),
        item({ changeSetId: "cs_revert", kind: "REVERT" }),
      ],
      bundle,
    );
    expect(related.recovery).toMatchObject({
      changeSetId: "cs_recovery",
      failedStepKey: "step_3",
      sentryEventId: "event-1",
    });
    expect(related.revert?.changeSetId).toBe("cs_revert");
  });

  it("links nothing without children or without a selection", () => {
    expect(findRelatedPrs([], bundle)).toEqual({});
    expect(findRelatedPrs([item({ kind: "REVERT" })], undefined)).toEqual({});
  });
});
