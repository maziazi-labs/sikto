import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { createHedraCampaignScenario } from "@sikto/registry";

import * as changeSets from "../convex/changeSets.js";
import * as sandbox from "../convex/sandbox.js";
import * as sandboxProduction from "../convex/sandboxProduction.js";
import {
  HEDRA_WALLET_CONNECTOR,
  HEDRA_WALLET_FIELD,
  HEDRA_WALLET_RESOURCE_ID,
  HEDRA_WALLET_STARTING_BALANCE_USD,
  hedraWalletSnapshotRecord,
} from "../convex/lib/commitDagOps.js";
import { createMockCtx, handlerOf, type MockConvexCtx } from "./mockConvex.js";
import {
  SIGNING_KEY,
  approve,
  createActionHarness,
  createDraft,
  executeAction,
  finalizeDraftToOpen,
  row,
  saveReadSnapshot,
  stageStep,
  stepRow,
  type AnyHandler,
} from "./harness.js";

const seedScenario = handlerOf(sandbox.seedScenario) as AnyHandler;
const seedProduction = handlerOf(sandboxProduction.seed) as AnyHandler;
const updateField = handlerOf(sandboxProduction.updateField) as AnyHandler;
const getProduction = handlerOf(sandboxProduction.getForSession) as AnyHandler;
const resolveConflict = handlerOf(changeSets.resolveConflict) as AnyHandler;
const toggleOmitStep = handlerOf(changeSets.toggleOmitStep) as AnyHandler;
const setSimulatedFailureStep = handlerOf(
  changeSets.setSimulatedFailureStep,
) as AnyHandler;

const DEMO_SESSION = "visitor-a";
const WALLET_RESOURCE = {
  connector: HEDRA_WALLET_CONNECTOR,
  resourceType: "wallet",
  resourceId: HEDRA_WALLET_RESOURCE_ID,
};

/** Same three independent steps the keyless `runHedraAgent` script stages. */
const SCRIPTED_HEDRA_STEPS = [
  {
    stepKey: "step_1",
    action: "hedra.video.generate",
    args: {
      model: "veo-3",
      quality: "standard",
      duration: 4000,
      count: 1,
      prompt: "Launch a Hedra promo campaign",
    },
  },
  {
    stepKey: "step_2",
    action: "hedra.image.generate",
    args: {
      model: "gpt-image-2",
      quality: "medium",
      count: 1,
      prompt: "Launch a Hedra promo campaign",
    },
  },
  {
    stepKey: "step_3",
    action: "hedra.audio.generate",
    args: {
      model: "elevenlabs-v3",
      quality: "standard",
      duration: 15000,
      count: 1,
      prompt: "Launch a Hedra promo campaign",
    },
  },
] as const;

async function stageHedraChangeSet(
  ctx: MockConvexCtx,
  options: { withWalletSnapshot?: boolean } = {},
) {
  const demoSessionId = DEMO_SESSION;
  const changeSetId = (await createDraft(ctx, {
    orgId: "demo-org",
    demoSessionId,
    targetEnvironment: "sandbox",
    title: "Scripted agent: Launch a Hedra promo campaign",
    agentId: "agent_hedra",
    sessionId: demoSessionId,
    planHash: "initial",
    highestTier: "IRREVERSIBLE_OUTBOX",
  })) as string;
  for (const step of SCRIPTED_HEDRA_STEPS) {
    const media = step.action.split(".")[1];
    await stageStep(ctx, {
      changeSetId,
      demoSessionId,
      stepKey: step.stepKey,
      connector: "hedra",
      manifestVersion: "1.0.0",
      action: step.action,
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      symbolicHandle: `staged://hedra/${media}/${step.stepKey}`,
      argsJson: JSON.stringify(step.args),
      beforeSnapshotJson: JSON.stringify({}),
      semanticDiffJson: JSON.stringify({ summary: step.stepKey }),
      dependsOnStepKeys: [],
    });
  }
  if (options.withWalletSnapshot !== false) {
    await saveReadSnapshot(ctx, {
      changeSetId,
      demoSessionId,
      ...WALLET_RESOURCE,
      watchedFields: [HEDRA_WALLET_FIELD],
      record: hedraWalletSnapshotRecord(HEDRA_WALLET_STARTING_BALANCE_USD),
    });
  }
  const plan = await finalizeDraftToOpen(ctx, { changeSetId, demoSessionId });
  return { ctx, changeSetId, planHash: plan.planHash as string };
}

async function changeWalletBalance(ctx: MockConvexCtx, value: number) {
  await updateField(ctx, {
    demoSessionId: DEMO_SESSION,
    ...WALLET_RESOURCE,
    field: HEDRA_WALLET_FIELD,
    value,
  });
}

function walletSnapshot(ctx: MockConvexCtx, changeSetId: string) {
  return (ctx.tables.readSetSnapshots ?? []).find(
    (snapshot) =>
      snapshot.changeSetId === changeSetId &&
      snapshot.connector === WALLET_RESOURCE.connector &&
      snapshot.resourceType === WALLET_RESOURCE.resourceType &&
      snapshot.resourceId === WALLET_RESOURCE.resourceId,
  );
}

function conflictEntries(ctx: MockConvexCtx, changeSetId: string) {
  const changeSet = row(
    ctx,
    "changeSets",
    (candidate) => candidate._id === changeSetId,
  );
  return JSON.parse(String(changeSet?.conflictJson)).entries as Array<
    Record<string, unknown>
  >;
}

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
});

describe("simulated Hedra wallet", () => {
  it("seeds one wallet per visitor whose balance covers the default campaign", async () => {
    const ctx = createMockCtx();
    await seedProduction(ctx, { demoSessionId: DEMO_SESSION });
    const scenario = createHedraCampaignScenario();

    const records = (await getProduction(ctx, {
      demoSessionId: DEMO_SESSION,
    })) as Array<{
      connector: string;
      resourceType: string;
      resourceId: string;
      fields: Record<string, unknown>;
    }>;
    const wallet = records.filter(
      (record) => record.connector === HEDRA_WALLET_CONNECTOR,
    );
    expect(wallet).toHaveLength(1);
    expect(wallet[0]).toMatchObject({
      ...WALLET_RESOURCE,
      fields: { [HEDRA_WALLET_FIELD]: HEDRA_WALLET_STARTING_BALANCE_USD },
    });
    expect(HEDRA_WALLET_STARTING_BALANCE_USD).toBeGreaterThanOrEqual(
      scenario.estimatedCostUsd,
    );

    // Seeding again is idempotent and keeps edits.
    await changeWalletBalance(ctx, 1.5);
    await seedProduction(ctx, { demoSessionId: DEMO_SESSION });
    const after = (await getProduction(ctx, {
      demoSessionId: DEMO_SESSION,
    })) as Array<{ connector: string; fields: Record<string, unknown> }>;
    expect(after).toHaveLength(records.length);
    expect(
      after.find((record) => record.connector === HEDRA_WALLET_CONNECTOR)
        ?.fields[HEDRA_WALLET_FIELD],
    ).toBe(1.5);
  });

  it("adds the wallet to an older session without resetting its existing records", async () => {
    const ctx = createMockCtx();
    const [stripe] = sandboxProduction.DOUBLE_BILLING_PRODUCTION;
    await ctx.db.insert("sandboxProduction", {
      demoSessionId: "visitor-old",
      connector: stripe.connector,
      resourceType: stripe.resourceType,
      resourceId: stripe.resourceId,
      fieldsJson: JSON.stringify({
        "subscription.plan": "starter",
        "subscription.seats": 9,
      }),
      baselineJson: JSON.stringify(stripe.fields),
      updatedAt: 1,
    });

    await seedProduction(ctx, { demoSessionId: "visitor-old" });

    const records = (await getProduction(ctx, {
      demoSessionId: "visitor-old",
    })) as Array<{ connector: string; fields: Record<string, unknown> }>;
    expect(records).toHaveLength(
      sandboxProduction.SANDBOX_PRODUCTION_RECORDS.length,
    );
    expect(
      records.find((record) => record.connector === "stripe")?.fields,
    ).toEqual({ "subscription.plan": "starter", "subscription.seats": 9 });
    expect(
      records.find((record) => record.connector === HEDRA_WALLET_CONNECTOR)
        ?.fields,
    ).toEqual({ [HEDRA_WALLET_FIELD]: HEDRA_WALLET_STARTING_BALANCE_USD });
  });

  it("the hedra-campaign seed snapshots the wallet and conflicts when it changed", async () => {
    const ctx = createMockCtx();
    const seeded = await seedScenario(ctx, {
      demoSessionId: DEMO_SESSION,
      scenario: "hedra-campaign",
    });
    await seedProduction(ctx, { demoSessionId: DEMO_SESSION });

    expect(walletSnapshot(ctx, seeded.changeSetId)).toMatchObject({
      ...WALLET_RESOURCE,
      watchedFields: [HEDRA_WALLET_FIELD],
      watchedValuesJson: JSON.stringify({
        [HEDRA_WALLET_FIELD]: HEDRA_WALLET_STARTING_BALANCE_USD,
      }),
    });

    await changeWalletBalance(ctx, 1.5);
    const { lock, scheduled } = await approve(
      ctx,
      seeded.changeSetId,
      seeded.planHash,
    );

    expect(lock).toMatchObject({
      changeSetId: seeded.changeSetId,
      status: "CONFLICT",
    });
    expect(scheduled).toEqual([]);
    expect(row(ctx, "changeSets", (r) => r._id === seeded.changeSetId)).toMatchObject({
      status: "CONFLICT",
      executionRunId: undefined,
    });
    expect(ctx.tables.approvalEvents ?? []).toHaveLength(0);
    expect(conflictEntries(ctx, seeded.changeSetId)).toContainEqual(
      expect.objectContaining({
        ...WALLET_RESOURCE,
        field: HEDRA_WALLET_FIELD,
        snapshotValue: HEDRA_WALLET_STARTING_BALANCE_USD,
        productionValue: 1.5,
        plannedValue: 10.3,
      }),
    );
    expect(stepRow(ctx, seeded.changeSetId, "step_1")?.status).toBe("STAGED");
  });

  it("conflicts with the cost of the active steps, then merges after leaving the video out", async () => {
    const ctx = createMockCtx();
    const seeded = await stageHedraChangeSet(ctx);
    await seedProduction(ctx, { demoSessionId: DEMO_SESSION });
    await changeWalletBalance(ctx, 1.5);

    const first = await approve(ctx, seeded.changeSetId, seeded.planHash);
    expect(first.lock.status).toBe("CONFLICT");
    expect(first.scheduled).toEqual([]);
    expect(conflictEntries(ctx, seeded.changeSetId)).toContainEqual(
      expect.objectContaining({
        ...WALLET_RESOURCE,
        stepKey: "step_1",
        field: HEDRA_WALLET_FIELD,
        snapshotValue: HEDRA_WALLET_STARTING_BALANCE_USD,
        productionValue: 1.5,
        plannedValue: 3.32,
      }),
    );

    const resolved = await resolveConflict(ctx, {
      changeSetId: seeded.changeSetId,
      resolution: "DROP_STEP",
      stepKey: "step_1",
      demoSessionId: DEMO_SESSION,
    });
    expect(resolved).toMatchObject({
      status: "OPEN",
      revision: 2,
      droppedStepKeys: ["step_1"],
    });
    expect(resolved.planHash).not.toBe(seeded.planHash);
    expect(walletSnapshot(ctx, seeded.changeSetId)).toMatchObject({
      watchedValuesJson: JSON.stringify({ [HEDRA_WALLET_FIELD]: 1.5 }),
    });

    const { lock } = await approve(
      ctx,
      seeded.changeSetId,
      resolved.planHash,
    );
    expect(lock.status).toBe("COMMITTING");
    const harness = createActionHarness(ctx);
    const executed = await executeAction(harness.ctx, {
      changeSetId: seeded.changeSetId,
      executionRunId: lock.executionRunId,
    });

    expect(executed.status).toBe("MERGED");
    expect(stepRow(ctx, seeded.changeSetId, "step_1")).toMatchObject({
      omitted: true,
      status: "STAGED",
    });
    expect(stepRow(ctx, seeded.changeSetId, "step_2")?.status).toBe("SUCCEEDED");
    expect(stepRow(ctx, seeded.changeSetId, "step_3")?.status).toBe("SUCCEEDED");
  });

  it("prices the conflict row from only the steps that are not left out", async () => {
    const ctx = createMockCtx();
    const seeded = await stageHedraChangeSet(ctx);
    await seedProduction(ctx, { demoSessionId: DEMO_SESSION });
    await toggleOmitStep(ctx, {
      changeSetId: seeded.changeSetId,
      stepKey: "step_1",
      omitted: true,
      demoSessionId: DEMO_SESSION,
    });
    await changeWalletBalance(ctx, 1.5);
    const current = row(
      ctx,
      "changeSets",
      (candidate) => candidate._id === seeded.changeSetId,
    );

    const { lock } = await approve(
      ctx,
      seeded.changeSetId,
      String(current?.planHash),
    );

    expect(lock.status).toBe("CONFLICT");
    expect(conflictEntries(ctx, seeded.changeSetId)).toContainEqual(
      expect.objectContaining({
        stepKey: "step_2",
        field: HEDRA_WALLET_FIELD,
        plannedValue: 0.32,
      }),
    );
  });

  it("a wallet change never blocks Double-billing and a charge change never blocks Hedra", async () => {
    const billingCtx = createMockCtx();
    const billing = await seedScenario(billingCtx, {
      demoSessionId: DEMO_SESSION,
      scenario: "double-billing",
    });
    await seedProduction(billingCtx, { demoSessionId: DEMO_SESSION });
    await changeWalletBalance(billingCtx, 1.5);
    const billingMerge = await approve(
      billingCtx,
      billing.changeSetId,
      billing.planHash,
    );
    expect(billingMerge.lock.status).toBe("COMMITTING");
    expect(billingMerge.scheduled.map((call) => call.name)).toContain(
      "commitDag:execute",
    );

    const hedraCtx = createMockCtx();
    const hedra = await stageHedraChangeSet(hedraCtx);
    await seedProduction(hedraCtx, { demoSessionId: DEMO_SESSION });
    await updateField(hedraCtx, {
      demoSessionId: DEMO_SESSION,
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      field: "charge.amount_refunded",
      value: 9900,
    });
    const hedraMerge = await approve(hedraCtx, hedra.changeSetId, hedra.planHash);
    expect(hedraMerge.lock.status).toBe("COMMITTING");
    expect(hedraMerge.scheduled.map((call) => call.name)).toContain(
      "commitDag:execute",
    );
  });

  it("never compares the simulated wallet with a Hedra pull request that uses the visitor's own key", async () => {
    const ctx = createMockCtx();
    const seeded = await stageHedraChangeSet(ctx, {
      withWalletSnapshot: false,
    });
    await seedProduction(ctx, { demoSessionId: DEMO_SESSION });
    await changeWalletBalance(ctx, 1.5);

    const { lock, scheduled } = await approve(
      ctx,
      seeded.changeSetId,
      seeded.planHash,
    );

    expect(lock.status).toBe("COMMITTING");
    expect(scheduled.map((call) => call.name)).toContain("commitDag:execute");
  });

  it("with step_3 failing, video and image finish once and the recovery holds only the voice-over", async () => {
    const ctx = createMockCtx();
    const seeded = await stageHedraChangeSet(ctx);
    await seedProduction(ctx, { demoSessionId: DEMO_SESSION });
    await setSimulatedFailureStep(ctx, {
      changeSetId: seeded.changeSetId,
      stepKey: "step_3",
      demoSessionId: DEMO_SESSION,
    });

    const { lock } = await approve(ctx, seeded.changeSetId, seeded.planHash);
    const harness = createActionHarness(ctx);
    const executed = await executeAction(harness.ctx, {
      changeSetId: seeded.changeSetId,
      executionRunId: lock.executionRunId,
    });

    expect(executed.status).toBe("PARTIAL_FAILED");
    expect(executed.recoveryChangeSetId).toBeTruthy();
    expect(stepRow(ctx, seeded.changeSetId, "step_1")?.status).toBe("SUCCEEDED");
    expect(stepRow(ctx, seeded.changeSetId, "step_2")?.status).toBe("SUCCEEDED");
    expect(stepRow(ctx, seeded.changeSetId, "step_3")?.status).toBe("FAILED");

    const dispatched = harness.calls
      .filter((call) => call.name === "commitDagState:markStepDispatching")
      .map((call) => call.args.stepKey);
    expect(dispatched).toEqual(["step_1", "step_2", "step_3"]);
    const succeeded = harness.calls
      .filter((call) => call.name === "commitDagState:markStepSucceeded")
      .map((call) => call.args.stepKey);
    expect(succeeded).toEqual(["step_1", "step_2"]);

    const recoverySteps = (ctx.tables.changeSetSteps ?? []).filter(
      (step) => step.changeSetId === executed.recoveryChangeSetId,
    );
    expect(recoverySteps.map((step) => step.stepKey)).toEqual(["step_3"]);
    expect(recoverySteps[0]).toMatchObject({
      action: "hedra.audio.generate",
      status: "STAGED",
      omitted: false,
    });
  });
});
