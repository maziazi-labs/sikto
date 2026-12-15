import { describe, expect, it, vi } from "vitest";

import { SessionCowOverlay } from "../overlay.js";

const REFUND_ULID = "01J8ZQ9K3M4N5P6R7S8T9V0WX";

describe("session cow overlay", () => {
  it("forwards a read that misses the overlay and records a snapshot", async () => {
    const overlay = new SessionCowOverlay({ now: () => 1_700_000_000_000 });
    const passthrough = vi.fn(async () => ({ id: "ch_456", status: "paid" }));

    const result = await overlay.readThrough(
      { connector: "stripe", resourceType: "charge", resourceId: "ch_456" },
      passthrough,
      { watchedFields: ["status"], etagOrUpdatedAt: "2026-01-01T00:00:00Z" },
    );

    expect(passthrough).toHaveBeenCalledTimes(1);
    expect(result.source).toBe("passthrough");
    expect(result.value).toEqual({ id: "ch_456", status: "paid" });
    expect(result.snapshot?.watchedFields).toEqual(["status"]);
    expect(result.snapshot?.watchedValues).toEqual({ status: "paid" });
    expect(result.snapshot?.etagOrUpdatedAt).toBe("2026-01-01T00:00:00Z");
    expect(result.snapshot?.capturedAt).toBe(1_700_000_000_000);
  });

  it("reads its own staged writes instead of hitting the SaaS again", async () => {
    const overlay = new SessionCowOverlay();
    const passthrough = vi.fn(async () => {
      throw new Error("passthrough must not be called");
    });

    overlay.stageWrite({
      stepKey: "step_1",
      connector: "stripe",
      resourceType: "charge",
      action: "charges.update",
      args: { status: "refunded" },
      mode: "update",
      resourceId: "ch_456",
      stagedValue: { id: "ch_456", status: "refunded" },
    });

    const result = await overlay.readThrough(
      { connector: "stripe", resourceType: "charge", resourceId: "ch_456" },
      passthrough,
    );

    expect(passthrough).not.toHaveBeenCalled();
    expect(result.source).toBe("overlay");
    expect(result.value).toEqual({ id: "ch_456", status: "refunded" });
  });

  it("returns a canonical handle for a staged create", () => {
    const overlay = new SessionCowOverlay();
    const { step, handle } = overlay.stageWrite({
      stepKey: "step_3",
      connector: "stripe",
      resourceType: "refund",
      action: "refunds.create",
      args: { charge: "ch_456", amount: 9900 },
      mode: "create",
      stagedId: REFUND_ULID,
    });

    expect(handle?.raw).toBe(`staged://stripe/refund/${REFUND_ULID}`);
    expect(step.handle?.raw).toBe(`staged://stripe/refund/${REFUND_ULID}`);
    expect(step.status).toBe("STAGED");
    expect(step.dependsOnStepKeys).toEqual([]);
    expect(overlay.listHandles()).toHaveLength(1);
  });

  it("extracts causal edges from a later write that references a staged handle", () => {
    const overlay = new SessionCowOverlay();
    overlay.stageWrite({
      stepKey: "step_3",
      connector: "stripe",
      resourceType: "refund",
      action: "refunds.create",
      args: { charge: "ch_456" },
      mode: "create",
      stagedId: REFUND_ULID,
    });

    const { step, dependsOnStepKeys } = overlay.stageWrite({
      stepKey: "step_4",
      connector: "resend",
      resourceType: "email",
      action: "emails.send",
      args: { body: `Refund staged://stripe/refund/${REFUND_ULID} issued` },
      mode: "create",
      stagedId: "01J8ZQ9K3M4N5P6R7S8T9V0WY",
    });

    expect(dependsOnStepKeys).toEqual(["step_3"]);
    expect(step.dependsOnStepKeys).toEqual(["step_3"]);
  });

  it("captures the before snapshot of a mutated resource", async () => {
    const overlay = new SessionCowOverlay();
    await overlay.readThrough(
      { connector: "stripe", resourceType: "charge", resourceId: "ch_456" },
      async () => ({ id: "ch_456", status: "paid", amount_refunded: 0 }),
      { watchedFields: ["status", "amount_refunded"] },
    );

    const { step } = overlay.stageWrite({
      stepKey: "step_3",
      connector: "stripe",
      resourceType: "charge",
      action: "charges.update",
      args: { amount_refunded: 9900 },
      mode: "update",
      resourceId: "ch_456",
      stagedValue: { id: "ch_456", status: "paid", amount_refunded: 9900 },
    });

    expect(step.beforeSnapshot?.watchedValues).toEqual({
      status: "paid",
      amount_refunded: 0,
    });
  });

  it("rejects an incomplete stage write", () => {
    const overlay = new SessionCowOverlay();
    expect(() =>
      overlay.stageWrite({
        stepKey: "step_1",
        connector: "stripe",
        resourceType: "refund",
        action: "refunds.create",
        args: {},
        mode: "create",
      }),
    ).toThrow(/requires a stagedId/);
    expect(() =>
      overlay.stageWrite({
        stepKey: "step_1",
        connector: "stripe",
        resourceType: "charge",
        action: "charges.update",
        args: {},
        mode: "update",
      }),
    ).toThrow(/requires the resourceId/);
  });

  it("substitutes production bindings at commit time", () => {
    const overlay = new SessionCowOverlay();
    overlay.stageWrite({
      stepKey: "step_3",
      connector: "stripe",
      resourceType: "refund",
      action: "refunds.create",
      args: { charge: "ch_456" },
      mode: "create",
      stagedId: REFUND_ULID,
    });

    const raw = `staged://stripe/refund/${REFUND_ULID}`;
    const result = overlay.substituteForCommit(
      { body: `Refund ${raw}` },
      new Map([[raw, "re_live_9918"]]),
    );

    expect(result.value).toEqual({ body: "Refund re_live_9918" });
  });
});
