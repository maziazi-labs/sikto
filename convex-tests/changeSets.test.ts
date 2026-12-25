import { describe, expect, it } from "vitest";
import { OmitIntegrityError, computeWatchedFieldHash } from "@sikto/core";

import * as changeSets from "../convex/changeSets.js";
import {
  AuthenticationRequiredError,
  ForbiddenError,
  SandboxSessionRequiredError,
} from "../convex/lib/auth.js";
import { createMockCtx, handlerOf } from "./mockConvex.js";

const createDraft = handlerOf(changeSets.createDraft);
const stageStep = handlerOf(changeSets.stageStep);
const saveReadSnapshot = handlerOf(changeSets.saveReadSnapshot);
const finalizeDraftToOpen = handlerOf(changeSets.finalizeDraftToOpen);
const editStepInline = handlerOf(changeSets.editStepInline);
const toggleOmitStep = handlerOf(changeSets.toggleOmitStep);
const toggleSimulatedDrift = handlerOf(changeSets.toggleSimulatedDrift);
const setSimulatedFailureStep = handlerOf(changeSets.setSimulatedFailureStep);
const getBundle = handlerOf(changeSets.getBundle);
const listBySession = handlerOf(changeSets.listBySession);

async function createSandboxDraft(demoSessionId = "visitor-a", title = "Incident") {
  const ctx = createMockCtx();
  const changeSetId = await createDraft(ctx, {
    orgId: "demo-org",
    demoSessionId,
    targetEnvironment: "sandbox",
    title,
    agentId: "agent_1",
    sessionId: "ignored-agent-session",
    planHash: "initial",
    highestTier: "REVERSIBLE",
  });
  return { ctx, changeSetId };
}

async function stageFourSteps(ctx: ReturnType<typeof createMockCtx>, changeSetId: string) {
  await stageStep(ctx, {
    changeSetId,
    demoSessionId: "visitor-a",
    stepKey: "step_1",
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "subscriptions.update",
    reversibilityTier: "REVERSIBLE",
    symbolicHandle: "staged://stripe/subscription/01J1",
    argsJson: JSON.stringify({ proration_behavior: "none" }),
    semanticDiffJson: JSON.stringify({ summary: "Pro -> Starter" }),
    dependsOnStepKeys: [],
  });
  await stageStep(ctx, {
    changeSetId,
    demoSessionId: "visitor-a",
    stepKey: "step_3",
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    symbolicHandle: "staged://stripe/refund/01J3",
    argsJson: JSON.stringify({ charge: "ch_456", amount: 9900 }),
    semanticDiffJson: JSON.stringify({ summary: "-$99.00" }),
    dependsOnStepKeys: [],
  });
  await stageStep(ctx, {
    changeSetId,
    demoSessionId: "visitor-a",
    stepKey: "step_4",
    connector: "email",
    manifestVersion: "1.0.0",
    action: "resend.emails.send",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    symbolicHandle: "staged://email/message/01J4",
    argsJson: JSON.stringify({ to: "maya@acme.co", body: "Refund {{step_3.id}}" }),
    semanticDiffJson: JSON.stringify({ summary: "Notify Maya" }),
    dependsOnStepKeys: ["step_3"],
  });
}

describe("createDraft / sandbox isolation", () => {
  it("stamps sandbox sessionId from demoSessionId", async () => {
    const { ctx, changeSetId } = await createSandboxDraft("visitor-a");
    const changeSet = (await ctx.db.get(changeSetId)) as Record<string, unknown>;
    expect(changeSet.orgId).toBe("demo-org");
    expect(changeSet.sessionId).toBe("visitor-a");
  });

  it("isolates change sets across demoSessionId boundaries", async () => {
    const { ctx, changeSetId } = await createSandboxDraft("visitor-a");

    await expect(
      getBundle(ctx, { changeSetId, demoSessionId: "visitor-b" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      editStepInline(ctx, {
        changeSetId,
        demoSessionId: "visitor-b",
        stepKey: "step_1",
        argsJson: "{}",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
    await expect(
      listBySession(ctx, { sessionId: "visitor-b", demoSessionId: "visitor-b" }),
    ).resolves.toEqual([]);

    const ownBundle = await getBundle(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });
    expect(ownBundle.changeSet._id).toBe(changeSetId);

    const ownList = await listBySession(ctx, {
      sessionId: "visitor-a",
      demoSessionId: "visitor-a",
    });
    expect(ownList).toHaveLength(1);
  });

  it("requires demoSessionId in sandbox mode", async () => {
    const ctx = createMockCtx();
    await expect(
      createDraft(ctx, {
        orgId: "demo-org",
        targetEnvironment: "sandbox",
        title: "No session",
        agentId: "agent",
        sessionId: "s",
        planHash: "h",
        highestTier: "REVERSIBLE",
      }),
    ).rejects.toBeInstanceOf(SandboxSessionRequiredError);
  });

  it("requires WorkOS identity in workspace mode and isolates by org", async () => {
    const anonymous = createMockCtx();
    await expect(
      createDraft(anonymous, {
        orgId: "org_1",
        targetEnvironment: "production",
        title: "Workspace draft",
        agentId: "agent",
        sessionId: "sess_1",
        planHash: "h",
        highestTier: "REVERSIBLE",
      }),
    ).rejects.toBeInstanceOf(AuthenticationRequiredError);

    const workspace = createMockCtx({
      identity: { subject: "user_1", org_id: "org_1", role: "approver" },
    });
    const changeSetId = await createDraft(workspace, {
      orgId: "org_1",
      targetEnvironment: "production",
      title: "Workspace draft",
      agentId: "agent",
      sessionId: "sess_1",
      planHash: "h",
      highestTier: "REVERSIBLE",
    });
    const bundle = await getBundle(workspace, { changeSetId });
    expect(bundle.changeSet.orgId).toBe("org_1");

    await expect(
      getBundle(workspace, { changeSetId, orgId: "org_2" }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});

describe("stageStep / saveReadSnapshot / finalizeDraftToOpen", () => {
  it("stages steps, stores CAS snapshots and opens with a computed planHash", async () => {
    const { ctx, changeSetId } = await createSandboxDraft();
    await stageFourSteps(ctx, changeSetId);

    const record = {
      id: "ch_456",
      status: "paid",
      amount_refunded: 0,
      etag: "etag-1",
    };
    const snapshotId = await saveReadSnapshot(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["status", "amount_refunded"],
      record,
      etagOrUpdatedAt: "etag-1",
    });
    const snapshot = (await ctx.db.get(snapshotId)) as Record<string, unknown>;
    expect(JSON.parse(snapshot.watchedValuesJson as string)).toEqual({
      status: "paid",
      amount_refunded: 0,
    });
    expect(snapshot.fieldHash).toBe(
      computeWatchedFieldHash(record, ["status", "amount_refunded"]),
    );

    const stepsBefore = await ctx.db.query("changeSetSteps").withIndex("by_changeSet_order").collect();
    expect(stepsBefore.map((s) => s.idempotencyKey)).toEqual([
      `sikto_${changeSetId}_step_1_v1_a1`,
      `sikto_${changeSetId}_step_3_v1_a1`,
      `sikto_${changeSetId}_step_4_v1_a1`,
    ]);

    const opened = await finalizeDraftToOpen(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });
    expect(opened.status).toBe("OPEN");
    expect(opened.revision).toBe(1);
    expect(opened.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(opened.planHash).not.toBe("initial");

    const changeSet = (await ctx.db.get(changeSetId)) as Record<string, unknown>;
    expect(changeSet.status).toBe("OPEN");
    expect(changeSet.planHash).toBe(opened.planHash);
    expect(changeSet.highestTier).toBe("IRREVERSIBLE_OUTBOX");

    await expect(
      stageStep(ctx, {
        changeSetId,
        demoSessionId: "visitor-a",
        stepKey: "step_5",
        connector: "stripe",
        manifestVersion: "1.0.0",
        action: "invoices.create",
        reversibilityTier: "NATIVE_DRAFT",
        symbolicHandle: "staged://stripe/invoice/01J5",
        argsJson: "{}",
        semanticDiffJson: "{}",
        dependsOnStepKeys: [],
      }),
    ).rejects.toThrow(/DRAFTING/);

    await expect(
      saveReadSnapshot(ctx, {
        changeSetId,
        demoSessionId: "visitor-a",
        connector: "stripe",
        resourceType: "charge",
        resourceId: "ch_456",
        watchedFields: ["status"],
        record: { status: "paid" },
      }),
    ).rejects.toThrow(/DRAFTING/);
  });

  it("upserts read snapshots by resource and rejects invalid step payloads", async () => {
    const { ctx, changeSetId } = await createSandboxDraft();
    const verified = await stageStep(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: "step_1",
      connector: "stripe",
      manifestVersion: "1.0.0",
      action: "subscriptions.update",
      reversibilityTier: "REVERSIBLE",
      symbolicHandle: "staged://stripe/subscription/01J1",
      argsJson: "{}",
      semanticDiffJson: "{}",
      dependsOnStepKeys: [],
      beforeSnapshotJson: "{}",
    });
    expect(verified).toBeTruthy();

    await expect(
      stageStep(ctx, {
        changeSetId,
        demoSessionId: "visitor-a",
        stepKey: "step_1",
        connector: "stripe",
        manifestVersion: "1.0.0",
        action: "subscriptions.update",
        reversibilityTier: "REVERSIBLE",
        symbolicHandle: "staged://stripe/subscription/01J2",
        argsJson: "{}",
        semanticDiffJson: "{}",
        dependsOnStepKeys: [],
      }),
    ).rejects.toThrow(/already staged/);

    await expect(
      stageStep(ctx, {
        changeSetId,
        demoSessionId: "visitor-a",
        stepKey: "step_2",
        connector: "stripe",
        manifestVersion: "1.0.0",
        action: "subscriptions.update",
        reversibilityTier: "REVERSIBLE",
        symbolicHandle: "staged://stripe/subscription/01J2",
        argsJson: "{bad",
        semanticDiffJson: "{}",
        dependsOnStepKeys: [],
      }),
    ).rejects.toThrow(/Invalid argsJson/);

    const first = await saveReadSnapshot(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["amount_refunded"],
      record: { amount_refunded: 0 },
    });
    const second = await saveReadSnapshot(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["amount_refunded"],
      record: { amount_refunded: 9900 },
    });
    expect(second).toBe(first);
    const snapshots = await ctx.db.query("readSetSnapshots").withIndex("by_changeSet").collect();
    expect(snapshots).toHaveLength(1);
    expect(JSON.parse(snapshots[0].watchedValuesJson as string)).toEqual({
      amount_refunded: 9900,
    });
  });
});

describe("editStepInline / toggleOmitStep", () => {
  it("bumps revision, recomputes planHash and records an EDIT approval event", async () => {
    const { ctx, changeSetId } = await createSandboxDraft();
    await stageFourSteps(ctx, changeSetId);
    const opened = await finalizeDraftToOpen(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });

    await expect(
      editStepInline(ctx, {
        changeSetId,
        demoSessionId: "visitor-a",
        stepKey: "step_4",
        semanticDiffJson: "   ",
      }),
    ).rejects.toThrow(/semanticDiffJson/);

    const edited = await editStepInline(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: "step_4",
      argsJson: JSON.stringify({
        to: "maya@acme.co",
        body: "Refund fixed typo",
      }),
      semanticDiffJson: JSON.stringify({ summary: "Notify Maya (fixed)" }),
    });
    expect(edited.revision).toBe(2);
    expect(edited.planHash).not.toBe(opened.planHash);
    expect(edited.planHash).toMatch(/^[0-9a-f]{64}$/);

    const changeSet = (await ctx.db.get(changeSetId)) as Record<string, unknown>;
    expect(changeSet.revision).toBe(2);
    expect(changeSet.planHash).toBe(edited.planHash);

    const events = await ctx.db.query("approvalEvents").withIndex("by_changeSet").collect();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      orgId: "demo-org",
      changeSetId,
      revision: 2,
      planHash: edited.planHash,
      actorId: "sandbox:visitor-a",
      actorRole: "sandbox_approver",
      decision: "EDIT",
      channel: "web_ui",
    });

    const step4 = (
      await ctx.db.query("changeSetSteps").withIndex("by_changeSet_order").collect()
    ).find((step) => step.stepKey === "step_4") as Record<string, unknown>;
    expect(JSON.parse(step4.argsJson as string).body).toBe("Refund fixed typo");
    expect(step4.idempotencyKey).toBe(`sikto_${changeSetId}_step_4_v2_a1`);
  });

  it("blocks omitting a step with active dependents, then allows it in order", async () => {
    const { ctx, changeSetId } = await createSandboxDraft();
    await stageFourSteps(ctx, changeSetId);
    const opened = await finalizeDraftToOpen(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });

    await expect(
      toggleOmitStep(ctx, {
        changeSetId,
        demoSessionId: "visitor-a",
        stepKey: "step_3",
      }),
    ).rejects.toBeInstanceOf(OmitIntegrityError);

    const unchanged = (await ctx.db.get(changeSetId)) as Record<string, unknown>;
    expect(unchanged.revision).toBe(1);
    expect(unchanged.planHash).toBe(opened.planHash);

    const omitted4 = await toggleOmitStep(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: "step_4",
    });
    expect(omitted4.revision).toBe(2);
    expect(omitted4.planHash).not.toBe(opened.planHash);

    const omitted3 = await toggleOmitStep(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: "step_3",
    });
    expect(omitted3.revision).toBe(3);
    expect(omitted3.planHash).not.toBe(omitted4.planHash);

    const events = await ctx.db.query("approvalEvents").withIndex("by_changeSet").collect();
    expect(events.map((event) => event.decision)).toEqual(["EDIT", "EDIT"]);
    expect(events.map((event) => event.revision)).toEqual([2, 3]);

    const steps = await ctx.db.query("changeSetSteps").withIndex("by_changeSet_order").collect();
    expect(steps.find((step) => step.stepKey === "step_3")).toMatchObject({
      omitted: true,
    });
    expect(steps.find((step) => step.stepKey === "step_4")).toMatchObject({
      omitted: true,
    });
  });
});

describe("toggleSimulatedDrift / setSimulatedFailureStep", () => {
  it("toggles simulated drift and failure step in sandbox", async () => {
    const { ctx, changeSetId } = await createSandboxDraft();
    await stageFourSteps(ctx, changeSetId);

    const driftOn = await toggleSimulatedDrift(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
    });
    expect(driftOn.simulatedDrift).toBe(true);
    expect(
      ((await ctx.db.get(changeSetId)) as Record<string, unknown>).simulatedDrift,
    ).toBe(true);

    const driftOff = await toggleSimulatedDrift(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      simulatedDrift: false,
    });
    expect(driftOff.simulatedDrift).toBe(false);

    const set = await setSimulatedFailureStep(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: "step_3",
    });
    expect(set.simulatedFailureStepKey).toBe("step_3");
    expect(
      ((await ctx.db.get(changeSetId)) as Record<string, unknown>)
        .simulatedFailureStepKey,
    ).toBe("step_3");

    const cleared = await setSimulatedFailureStep(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: null,
    });
    expect(cleared.simulatedFailureStepKey).toBeNull();

    await expect(
      setSimulatedFailureStep(ctx, {
        changeSetId,
        demoSessionId: "visitor-a",
        stepKey: "step_999",
      }),
    ).rejects.toThrow(/not found/);
  });

  it("rejects demo controls outside sandbox mode or sandbox environment", async () => {
    const production = await createSandboxDraft();
    await stageFourSteps(production.ctx, production.changeSetId);
    // Force the change set to a non-sandbox environment.
    const draft = (await production.ctx.db.get(production.changeSetId)) as Record<string, unknown>;
    await production.ctx.db.patch(draft._id as string, {
      targetEnvironment: "production",
    });
    await expect(
      toggleSimulatedDrift(production.ctx, {
        changeSetId: production.changeSetId,
        demoSessionId: "visitor-a",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const workspace = createMockCtx({
      identity: { subject: "user_1", org_id: "org_1", role: "admin" },
    });
    const workspaceId = await createDraft(workspace, {
      orgId: "org_1",
      targetEnvironment: "sandbox",
      title: "Workspace sandbox",
      agentId: "agent",
      sessionId: "sess_1",
      planHash: "h",
      highestTier: "REVERSIBLE",
    });
    await expect(
      setSimulatedFailureStep(workspace, {
        changeSetId: workspaceId,
        stepKey: "step_3",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);
  });
});
