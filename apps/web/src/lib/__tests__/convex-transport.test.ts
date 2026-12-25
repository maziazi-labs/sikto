import { describe, expect, it } from "vitest";

import {
  ConvexTransport,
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
      status: "STAGED" as const,
    })),
    auditEntries: [],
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
