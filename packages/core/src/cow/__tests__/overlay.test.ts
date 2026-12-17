import { describe, expect, it, vi } from "vitest";

import { SessionCowOverlay } from "../overlay.js";

const REFUND_ULID = "01J8ZQ9K3M4N5P6R7S8T9V0WX";
const ISSUE_ULID = "01J8ZQ9K3M4N5P6R7S8T9V0WY";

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

  it("serves a read that addresses a staged resource by its symbolic handle", async () => {
    const overlay = new SessionCowOverlay();
    const passthrough = vi.fn(async () => {
      throw new Error("passthrough must not be called");
    });

    overlay.stageWrite({
      stepKey: "step_1",
      connector: "github",
      resourceType: "issue",
      action: "issues.create",
      args: { title: "Bug" },
      mode: "create",
      stagedId: ISSUE_ULID,
      stagedValue: { id: ISSUE_ULID, number: 42 },
    });

    const result = await overlay.readThrough(
      {
        connector: "github",
        resourceType: "issue",
        resourceId: `staged://github/issue/${ISSUE_ULID}`,
      },
      passthrough,
    );

    expect(passthrough).not.toHaveBeenCalled();
    expect(result.source).toBe("overlay");
    expect(result.value).toEqual({ id: ISSUE_ULID, number: 42 });
  });

  it("serves a read that addresses a staged resource by its integer sentinel", async () => {
    const overlay = new SessionCowOverlay();
    const passthrough = vi.fn(async () => {
      throw new Error("passthrough must not be called");
    });

    const { step } = overlay.stageWrite({
      stepKey: "step_1",
      connector: "github",
      resourceType: "issue",
      action: "issues.create",
      args: { title: "Bug" },
      mode: "create",
      stagedId: ISSUE_ULID,
      strictIntegerIdentity: true,
    });

    expect(step.stagedValue).toBe(-900001);

    const result = await overlay.readThrough(
      {
        connector: "github",
        resourceType: "issue",
        resourceId: "-900001",
      },
      passthrough,
    );

    expect(passthrough).not.toHaveBeenCalled();
    expect(result.source).toBe("overlay");
    expect(result.value).toBe(-900001);
  });

  it("allocates a distinct sentinel per staged resource", () => {
    const overlay = new SessionCowOverlay();
    const first = overlay.stageWrite({
      stepKey: "step_1",
      connector: "github",
      resourceType: "issue",
      action: "issues.create",
      args: {},
      mode: "create",
      stagedId: ISSUE_ULID,
      strictIntegerIdentity: true,
    });
    const second = overlay.stageWrite({
      stepKey: "step_2",
      connector: "github",
      resourceType: "pull_request",
      action: "pulls.create",
      args: {},
      mode: "create",
      stagedId: "01J8ZQ9K3M4N5P6R7S8T9V0WZ",
      strictIntegerIdentity: true,
    });

    expect(first.step.stagedValue).toBe(-900001);
    expect(second.step.stagedValue).toBe(-900002);
  });

  it("records a causal edge when a later step references a sentinel", () => {
    const overlay = new SessionCowOverlay();
    overlay.stageWrite({
      stepKey: "step_1",
      connector: "github",
      resourceType: "issue",
      action: "issues.create",
      args: {},
      mode: "create",
      stagedId: ISSUE_ULID,
      strictIntegerIdentity: true,
    });

    const { step, dependsOnStepKeys } = overlay.stageWrite({
      stepKey: "step_2",
      connector: "github",
      resourceType: "pull_request",
      action: "pulls.create",
      args: { issue_number: -900001 },
      mode: "create",
      stagedId: "01J8ZQ9K3M4N5P6R7S8T9V0WZ",
    });

    expect(dependsOnStepKeys).toEqual(["step_1"]);
    expect(step.dependsOnStepKeys).toEqual(["step_1"]);
  });

  it("substitutes the real integer at commit time", () => {
    const overlay = new SessionCowOverlay();
    overlay.stageWrite({
      stepKey: "step_1",
      connector: "github",
      resourceType: "issue",
      action: "issues.create",
      args: {},
      mode: "create",
      stagedId: ISSUE_ULID,
      strictIntegerIdentity: true,
    });

    const result = overlay.substituteForCommit(
      { issue_number: -900001 },
      new Map([[`staged://github/issue/${ISSUE_ULID}`, 4711]]),
    );

    expect(result.value).toEqual({ issue_number: 4711 });
  });

  it("merges an update into the value it already holds", async () => {
    const overlay = new SessionCowOverlay();
    await overlay.readThrough(
      { connector: "linear", resourceType: "issue", resourceId: "SUP-412" },
      async () => ({ id: "SUP-412", title: "Bug", state: "open" }),
    );

    overlay.stageWrite({
      stepKey: "step_1",
      connector: "linear",
      resourceType: "issue",
      action: "issues.update",
      args: { state: "closed" },
      mode: "update",
      resourceId: "SUP-412",
    });

    const result = await overlay.readThrough(
      { connector: "linear", resourceType: "issue", resourceId: "SUP-412" },
      async () => {
        throw new Error("passthrough must not be called");
      },
    );

    expect(result.value).toEqual({ id: "SUP-412", title: "Bug", state: "closed" });
  });

  it("accumulates consecutive updates", async () => {
    const overlay = new SessionCowOverlay();
    await overlay.readThrough(
      { connector: "linear", resourceType: "issue", resourceId: "SUP-412" },
      async () => ({ id: "SUP-412", title: "Bug", state: "open" }),
    );

    overlay.stageWrite({
      stepKey: "step_1",
      connector: "linear",
      resourceType: "issue",
      action: "issues.update",
      args: { state: "closed" },
      mode: "update",
      resourceId: "SUP-412",
    });
    overlay.stageWrite({
      stepKey: "step_2",
      connector: "linear",
      resourceType: "issue",
      action: "issues.update",
      args: { title: "Bug (fixed)" },
      mode: "update",
      resourceId: "SUP-412",
    });

    const result = await overlay.readThrough(
      { connector: "linear", resourceType: "issue", resourceId: "SUP-412" },
      async () => {
        throw new Error("passthrough must not be called");
      },
    );

    expect(result.value).toEqual({
      id: "SUP-412",
      title: "Bug (fixed)",
      state: "closed",
    });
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
