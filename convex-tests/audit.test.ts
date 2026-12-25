import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { AUDIT_GENESIS_HASH } from "@sikto/core";

import * as audit from "../convex/audit.js";
import * as changeSets from "../convex/changeSets.js";
import { recordAuditEvent } from "../convex/lib/auditOps.js";
import {
  SIGNING_KEY,
  approve,
  createActionHarness,
  createDraft,
  executeAction,
  finalizeDraftToOpen,
  seedOpenChangeSet,
  stageDemoSteps,
} from "./harness.js";
import { createMockCtx, handlerOf, type MockConvexCtx } from "./mockConvex.js";

vi.mock("@sentry/node", () => ({
  getClient: vi.fn(),
  init: vi.fn(),
  captureException: vi.fn(() => "evt_0123456789abcdef"),
  flush: vi.fn(async () => true),
}));

const verifyAuditLedger = handlerOf(audit.verifyAuditLedger);
const editStepInline = handlerOf(changeSets.editStepInline);
const toggleOmitStep = handlerOf(changeSets.toggleOmitStep);

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
  vi.restoreAllMocks();
});

function ledgerOf(ctx: MockConvexCtx, changeSetId: string) {
  return (ctx.tables.auditLedger ?? []).filter(
    (r) => r.changeSetId === changeSetId,
  );
}

function eventTypes(ctx: MockConvexCtx, changeSetId: string): string[] {
  return ledgerOf(ctx, changeSetId).map((r) => String(r.eventType));
}

function verify(ctx: MockConvexCtx, changeSetId: string, demoSessionId = "visitor-a") {
  return verifyAuditLedger(ctx, { changeSetId, demoSessionId });
}

describe("per-change-set audit ledger", () => {
  it("chains STAGED → APPROVED → STEP_SUCCEEDED → MERGED and verifies valid", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    const { lock } = await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);
    const run = await executeAction(harness.ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });
    expect(run.status).toBe("MERGED");

    expect(eventTypes(ctx, changeSetId)).toEqual([
      "STAGED",
      "APPROVED",
      "STEP_SUCCEEDED",
      "STEP_SUCCEEDED",
      "STEP_SUCCEEDED",
      "STEP_SUCCEEDED",
      "MERGED",
    ]);
    const entries = ledgerOf(ctx, changeSetId);
    expect(entries[0]?.prevEntryHash).toBe(AUDIT_GENESIS_HASH);
    for (let index = 1; index < entries.length; index += 1) {
      expect(entries[index]?.prevEntryHash).toBe(entries[index - 1]?.entryHash);
    }

    const verification = await verify(ctx, changeSetId);
    expect(verification).toMatchObject({
      valid: true,
      entryCount: 7,
      headHash: entries[entries.length - 1]?.entryHash,
    });
  });

  it("records EDITED for inline edits and omissions", async () => {
    const { ctx, changeSetId } = await seedOpenChangeSet();
    await editStepInline(ctx, {
      changeSetId,
      stepKey: "step_4",
      argsJson: JSON.stringify({ to: "maya@acme.co", subject: "Edited", body: "Hi" }),
      demoSessionId: "visitor-a",
    });
    await toggleOmitStep(ctx, {
      changeSetId,
      stepKey: "step_4",
      omitted: true,
      demoSessionId: "visitor-a",
    });

    expect(eventTypes(ctx, changeSetId)).toEqual(["STAGED", "EDITED", "EDITED"]);
    expect((await verify(ctx, changeSetId))?.valid).toBe(true);
  });

  it("records CONFLICT, STEP_FAILED, COMMIT_FAILED, and RECOVERY_SPAWNED", async () => {
    const drift = await seedOpenChangeSet({ simulatedDrift: true });
    const driftLock = await approve(drift.ctx, drift.changeSetId, drift.planHash);
    await executeAction(createActionHarness(drift.ctx).ctx, {
      changeSetId: drift.changeSetId,
      executionRunId: driftLock.lock.executionRunId,
    });
    expect(eventTypes(drift.ctx, drift.changeSetId)).toEqual([
      "STAGED",
      "APPROVED",
      "CONFLICT",
    ]);
    expect((await verify(drift.ctx, drift.changeSetId))?.valid).toBe(true);

    const failed = await seedOpenChangeSet({ simulatedFailure: "step_3" });
    const failedLock = await approve(failed.ctx, failed.changeSetId, failed.planHash);
    const result = await executeAction(createActionHarness(failed.ctx).ctx, {
      changeSetId: failed.changeSetId,
      executionRunId: failedLock.lock.executionRunId,
    });
    expect(eventTypes(failed.ctx, failed.changeSetId)).toEqual([
      "STAGED",
      "APPROVED",
      "STEP_SUCCEEDED",
      "STEP_SUCCEEDED",
      "STEP_FAILED",
      "COMMIT_FAILED",
      "RECOVERY_SPAWNED",
    ]);
    expect((await verify(failed.ctx, failed.changeSetId))?.valid).toBe(true);
    // The Recovery PR gets its own, independent chain.
    const childId = String(result.recoveryChangeSetId);
    expect(eventTypes(failed.ctx, childId)).toEqual(["STAGED"]);
    expect(ledgerOf(failed.ctx, childId)[0]?.prevEntryHash).toBe(AUDIT_GENESIS_HASH);
    expect((await verify(failed.ctx, childId))?.valid).toBe(true);
  });

  it("never stores step args or error text in the ledger", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet({
      simulatedFailure: "step_3",
    });
    const { lock } = await approve(ctx, changeSetId, planHash);
    await executeAction(createActionHarness(ctx).ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });
    const dump = JSON.stringify(ledgerOf(ctx, changeSetId));
    expect(dump).not.toMatch(/maya@acme\.co|Simulated failure|ch_456/);
  });

  it("detects a tampered payload hash at its position", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    await approve(ctx, changeSetId, planHash);
    const entries = ledgerOf(ctx, changeSetId);
    await ctx.db.patch(String(entries[1]?._id), { payloadHash: "f".repeat(64) });

    expect(await verify(ctx, changeSetId)).toMatchObject({
      valid: false,
      brokenAt: 1,
      reason: expect.stringMatching(/tampered/),
    });
  });

  it("detects a deleted entry as a broken link", async () => {
    const { ctx, changeSetId, planHash } = await seedOpenChangeSet();
    await approve(ctx, changeSetId, planHash);
    const entries = ledgerOf(ctx, changeSetId);
    expect(entries).toHaveLength(2);
    await ctx.db.delete(String(entries[0]?._id));

    expect(await verify(ctx, changeSetId)).toMatchObject({
      valid: false,
      brokenAt: 0,
      reason: expect.stringMatching(/predecessor/),
    });
  });

  it("keeps chains independent across change sets in the same org (no shared head)", async () => {
    const { ctx, changeSetId: firstId } = await seedOpenChangeSet();
    const secondId = await createDraft(ctx, {
      orgId: "demo-org",
      demoSessionId: "visitor-a",
      targetEnvironment: "sandbox",
      title: "Second change set",
      agentId: "agent_1",
      sessionId: "ignored",
      planHash: "initial",
      highestTier: "REVERSIBLE",
    });
    await stageDemoSteps(ctx, secondId);
    await finalizeDraftToOpen(ctx, {
      changeSetId: secondId,
      demoSessionId: "visitor-a",
    });

    expect(ledgerOf(ctx, firstId)[0]?.prevEntryHash).toBe(AUDIT_GENESIS_HASH);
    expect(ledgerOf(ctx, secondId)[0]?.prevEntryHash).toBe(AUDIT_GENESIS_HASH);

    await recordAuditEvent(ctx as never, {
      orgId: "demo-org",
      changeSetId: firstId as never,
      eventType: "EDITED",
      payload: { n: 1 },
    });
    expect(ledgerOf(ctx, firstId)).toHaveLength(2);
    expect(ledgerOf(ctx, secondId)).toHaveLength(1);
    expect((await verify(ctx, firstId))?.valid).toBe(true);
    expect((await verify(ctx, secondId))?.valid).toBe(true);
  });

  it("stays valid when the clock steps backwards", async () => {
    const { ctx, changeSetId } = await seedOpenChangeSet();
    const head = ledgerOf(ctx, changeSetId)[0];
    vi.spyOn(Date, "now").mockReturnValue(Number(head?.timestamp) - 60_000);
    await recordAuditEvent(ctx as never, {
      orgId: "demo-org",
      changeSetId: changeSetId as never,
      eventType: "EDITED",
      payload: { clock: "backwards" },
    });

    const entries = ledgerOf(ctx, changeSetId);
    expect(entries[1]?.timestamp).toBe(head?.timestamp);
    expect((await verify(ctx, changeSetId))?.valid).toBe(true);
  });

  it("enforces sandbox isolation and returns null for unknown ids", async () => {
    const { ctx, changeSetId } = await seedOpenChangeSet();
    await expect(verify(ctx, changeSetId, "visitor-b")).rejects.toThrow(
      /isolated per demoSessionId/,
    );
    expect(
      await verifyAuditLedger(createMockCtx(), {
        changeSetId: "changeSets_999",
        demoSessionId: "visitor-a",
      }),
    ).toBeNull();
  });

  it("verifies an empty chain as valid", async () => {
    const { ctx, changeSetId } = await seedOpenChangeSet();
    ctx.tables.auditLedger = [];
    expect(await verify(ctx, changeSetId)).toMatchObject({
      valid: true,
      entryCount: 0,
      headHash: null,
    });
  });
});
