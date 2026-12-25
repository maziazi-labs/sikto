import { afterEach, beforeEach, describe, expect, it } from "vitest";

import * as changeSets from "../convex/changeSets.js";
import * as sandbox from "../convex/sandbox.js";
import {
  ForbiddenError,
  SandboxSessionRequiredError,
} from "../convex/lib/auth.js";
import { computeChangeSetPlan } from "../convex/lib/changeSetOps.js";
import { createMockCtx, handlerOf } from "./mockConvex.js";
import {
  SIGNING_KEY,
  approve,
  createActionHarness,
  executeAction,
  row,
} from "./harness.js";

const seedScenario = handlerOf(sandbox.seedScenario);
const getBundle = handlerOf(changeSets.getBundle);
const listBySession = handlerOf(changeSets.listBySession);
const editStepInline = handlerOf(changeSets.editStepInline);
const toggleSimulatedDrift = handlerOf(changeSets.toggleSimulatedDrift);

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
});

describe("sandbox:seedScenario", () => {
  it("creates an OPEN double-billing change set with its four staged steps", async () => {
    const ctx = createMockCtx();
    const result = await seedScenario(ctx, {
      demoSessionId: "visitor-a",
      scenario: "double-billing",
    });

    expect(result).toMatchObject({
      changeSetId: result.changeSetId,
      demoSessionId: "visitor-a",
      scenario: "double-billing",
      status: "OPEN",
      revision: 1,
    });
    expect(result.planHash).toMatch(/^[0-9a-f]{64}$/);

    const bundle = await getBundle(ctx, {
      changeSetId: result.changeSetId,
      demoSessionId: "visitor-a",
    });
    expect(bundle.changeSet).toMatchObject({
      _id: result.changeSetId,
      orgId: "demo-org",
      sessionId: "visitor-a",
      kind: "NORMAL",
      targetEnvironment: "sandbox",
      status: "OPEN",
      revision: 1,
      planHash: result.planHash,
    });
    expect(bundle.steps.map((step: any) => step.stepKey)).toEqual([
      "step_1",
      "step_2",
      "step_3",
      "step_4",
    ]);
    expect(bundle.steps.map((step: any) => step.orderIndex)).toEqual([0, 1, 2, 3]);
    expect(bundle.steps[0]).toMatchObject({
      connector: "stripe",
      action: "subscriptions.update",
      reversibilityTier: "REVERSIBLE",
      status: "STAGED",
    });
    expect(bundle.steps[3].dependsOnStepKeys).toEqual(["step_3"]);
    expect(bundle.steps.every((step: any) => typeof step.symbolicHandle === "string" && step.symbolicHandle.length > 0)).toBe(true);

    // The seeded planHash is the same one finalizeDraftToOpen computes from the
    // stored steps and preconditions.
    const recomputed = computeChangeSetPlan({
      orgId: "demo-org",
      changeSetId: result.changeSetId,
      revision: 1,
      targetEnvironment: "sandbox",
      steps: bundle.steps.map((step: any) => ({
        stepKey: step.stepKey,
        connector: step.connector,
        manifestVersion: step.manifestVersion,
        action: step.action,
        reversibilityTier: step.reversibilityTier,
        argsJson: step.argsJson,
        dependsOnStepKeys: step.dependsOnStepKeys,
        omitted: step.omitted,
      })),
      snapshots: bundle.readSnapshots.map((snapshot: any) => ({
        connector: snapshot.connector,
        resourceType: snapshot.resourceType,
        resourceId: snapshot.resourceId,
        watchedFields: snapshot.watchedFields,
        watchedValuesJson: snapshot.watchedValuesJson,
        fieldHash: snapshot.fieldHash,
      })),
    });
    expect(recomputed.planHash).toBe(result.planHash);
    expect(bundle.auditEntries.map((entry: any) => entry.eventType)).toEqual([
      "STAGED",
    ]);

    expect(bundle.readSnapshots).toHaveLength(1);
    expect(bundle.readSnapshots[0]).toMatchObject({
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["charge.amount_refunded"],
    });
    expect(JSON.parse(bundle.readSnapshots[0].watchedValuesJson)).toEqual({
      "charge.amount_refunded": 0,
    });
  });

  it("records the CAS read set and produces a charge conflict on simulated drift", async () => {
    const ctx = createMockCtx();
    const seeded = await seedScenario(ctx, {
      demoSessionId: "visitor-a",
      scenario: "double-billing",
    });

    await toggleSimulatedDrift(ctx, {
      changeSetId: seeded.changeSetId,
      demoSessionId: "visitor-a",
      simulatedDrift: true,
    });
    const { lock } = await approve(ctx, seeded.changeSetId, seeded.planHash);
    const harness = createActionHarness(ctx);

    const result = await executeAction(harness.ctx, {
      changeSetId: seeded.changeSetId,
      executionRunId: lock.executionRunId,
    });
    expect(result.status).toBe("CONFLICT");

    const changeSet = row(
      ctx,
      "changeSets",
      (r) => r._id === seeded.changeSetId,
    );
    expect(changeSet?.status).toBe("CONFLICT");
    const conflicts = JSON.parse(String(changeSet?.conflictJson));
    expect(conflicts.entries).toContainEqual(
      expect.objectContaining({
        stepKey: "step_3",
        field: "charge.amount_refunded",
        snapshotValue: 0,
        productionValue: 9900,
      }),
    );
  });

  it("stamps the acting sandbox identity on later edits", async () => {
    const ctx = createMockCtx();
    const { changeSetId } = await seedScenario(ctx, {
      demoSessionId: "visitor-a",
      scenario: "double-billing",
    });

    await editStepInline(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: "step_4",
      argsJson: JSON.stringify({ to: "maya@acme.co", body: "Edited" }),
    });

    const events = await ctx.db.query("approvalEvents").withIndex("by_changeSet").collect();
    expect(events).toHaveLength(1);
    expect(events[0]).toMatchObject({
      orgId: "demo-org",
      actorId: "sandbox:visitor-a",
      actorRole: "sandbox_approver",
      decision: "EDIT",
    });
  });

  it("isolates seeded sessions: session B cannot read or edit session A's change set", async () => {
    const ctx = createMockCtx();
    const a = await seedScenario(ctx, {
      demoSessionId: "visitor-a",
      scenario: "double-billing",
    });
    const b = await seedScenario(ctx, {
      demoSessionId: "visitor-b",
      scenario: "double-billing",
    });
    expect(a.changeSetId).not.toBe(b.changeSetId);

    await expect(
      getBundle(ctx, {
        changeSetId: a.changeSetId,
        orgId: "demo-org",
        demoSessionId: "visitor-b",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    // No explicit orgId: the change set's own orgId puts the caller in
    // Sandbox Mode, and the session check still rejects them.
    await expect(
      getBundle(ctx, {
        changeSetId: a.changeSetId,
        demoSessionId: "visitor-b",
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    await expect(
      editStepInline(ctx, {
        changeSetId: a.changeSetId,
        demoSessionId: "visitor-b",
        stepKey: "step_4",
        argsJson: JSON.stringify({ body: "hijacked" }),
      }),
    ).rejects.toBeInstanceOf(ForbiddenError);

    const own = await listBySession(ctx, {
      sessionId: "visitor-b",
      demoSessionId: "visitor-b",
    });
    expect(own.map((doc: any) => doc._id)).toEqual([b.changeSetId]);

    await expect(
      listBySession(ctx, {
        sessionId: "visitor-a",
        demoSessionId: "visitor-b",
      }),
    ).rejects.toThrow(/isolated per demoSessionId/);
  });

  it("requires a non-empty demoSessionId", async () => {
    const ctx = createMockCtx();
    await expect(
      seedScenario(ctx, { demoSessionId: "   ", scenario: "double-billing" }),
    ).rejects.toBeInstanceOf(SandboxSessionRequiredError);
  });
});
