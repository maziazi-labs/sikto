import { describe, expect, it, vi } from "vitest";

import {
  createSiktoSession,
  DEFAULT_SIKTO_IDLE_MS,
  deriveResourceType,
  resolveSiktoTool,
  siktoWrap,
} from "../index.js";

const NOW = 1_767_000_000_000;
const STAGED_ID = "01JSDKTESTSTAGEDID00001";

function deterministicOptions(overrides: Record<string, unknown> = {}) {
  return {
    orgId: "demo-org",
    changeSetId: "cs_sdk_test",
    now: () => NOW,
    generateStagedId: () => STAGED_ID,
    ...overrides,
  };
}

describe("SiktoStagingSession (registry-driven CoW staging)", () => {
  it("passes reads through, captures watched snapshots, and keeps fail-safe defaults", async () => {
    const session = createSiktoSession(deterministicOptions());
    const invoke = vi.fn(async (name: string, args: Record<string, unknown>) => ({
      charge: { id: args.charge_id, status: "succeeded", amount_refunded: 0 },
    }));

    const read = await session.callTool(
      "stripe_charges_retrieve",
      { charge_id: "ch_456" },
      { invoke },
    );
    expect(read.outcome).toBe("passthrough");
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(invoke).toHaveBeenCalledWith("stripe_charges_retrieve", {
      charge_id: "ch_456",
    });
    expect(read.result).toEqual({
      charge: { id: "ch_456", status: "succeeded", amount_refunded: 0 },
    });

    const snapshot = session.getSnapshot();
    expect(snapshot.status).toBe("DRAFTING");
    expect(snapshot.readSetSnapshots).toHaveLength(1);
    expect(snapshot.readSetSnapshots[0]).toMatchObject({
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["charge.status", "charge.amount_refunded"],
      watchedValues: {
        "charge.status": "succeeded",
        "charge.amount_refunded": 0,
      },
    });
    expect(snapshot.readSetSnapshots[0]!.fieldHash).toMatch(/^[0-9a-f]{64}$/);

    // Registered fail-safe resolution for unknown tools.
    expect(resolveSiktoTool("stripe_unknown_delete", {}).failSafe).toBe(true);
    expect(deriveResourceType("stripe", "refunds.create")).toBe("refund");
    expect(deriveResourceType("email", "resend.emails.send")).toBe("email");
    expect(deriveResourceType("github", "pulls.merge")).toBe("pull");
  });

  it("maps raw MCP tool args through mcpToolBindings and stages writes with symbolic handles", async () => {
    const session = createSiktoSession(deterministicOptions());
    const invoke = vi.fn();

    const refund = await session.callTool(
      "stripe_refunds_create",
      { charge_id: "ch_456", amount_cents: 9900 },
      { invoke },
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(refund.outcome).toBe("staged");
    expect(refund.result).toMatchObject({
      status: "staged",
      stepKey: "step_1",
      action: "refunds.create",
      connector: "stripe",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      id: refund.stagedResponse?.id,
    });
    expect(refund.stagedResponse?.id).toMatch(
      /^staged:\/\/stripe\/refund\/01JSDKTESTSTAGEDID00001$/,
    );
    expect(refund.step).toMatchObject({
      action: "refunds.create",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      idempotencyStrategy: "HEADER_KEY",
      args: { charge: "ch_456", amount: 9900 },
      dependsOnStepKeys: [],
      failSafe: false,
    });
    expect(refund.step?.lossyWarning).toContain("2.9% + $0.30");
    expect(refund.step?.blastRadius.estimatedCostUsd).toBe(3.17);
    expect(refund.step?.diff).toEqual([
      { path: "charge", before: undefined, after: "ch_456", change: "added" },
      { path: "amount", before: undefined, after: 9900, change: "added" },
      {
        path: "id",
        before: undefined,
        after: STAGED_ID,
        change: "added",
      },
      { path: "status", before: undefined, after: "staged", change: "added" },
    ]);
    expect(session.getSnapshot().highestTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(session.getSnapshot().estimatedCostUsd).toBe(3.17);
    expect(session.currentPlanHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("serves CoW read-after-write from the overlay without hitting upstream", async () => {
    const session = createSiktoSession(deterministicOptions());

    const write = await session.callTool(
      "linear_issues_update",
      { issue_id: "SUP-412", stateId: "state_done" },
      { invoke: vi.fn() },
    );
    expect(write.outcome).toBe("staged");
    expect(write.step?.args).toEqual({ id: "SUP-412", stateId: "state_done" });

    const invoke = vi.fn(async () => ({
      id: "SUP-412",
      stateId: "state_todo",
      title: "stale upstream",
    }));
    const read = await session.callTool(
      "linear_issues_get",
      { issue_id: "SUP-412" },
      { invoke },
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(read.outcome).toBe("overlay");
    expect(read.result).toMatchObject({
      id: "SUP-412",
      stateId: "state_done",
    });
  });

  it("resolves a created staged handle on subsequent reads and rejects spoofed handles", async () => {
    const session = createSiktoSession(deterministicOptions());
    const create = await session.callTool(
      "linear_issues_create",
      { title: "New issue", teamId: "team_core" },
      { invoke: vi.fn() },
    );
    expect(create.outcome).toBe("staged");
    expect(create.stagedResponse?.id).toBe(
      `staged://linear/issue/${STAGED_ID}`,
    );

    const invoke = vi.fn(async () => ({ id: "upstream", title: "live" }));
    const read = await session.callTool(
      "linear_issues_get",
      { id: create.stagedResponse?.id },
      { invoke },
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(read.outcome).toBe("overlay");
    expect(read.result).toMatchObject({
      id: STAGED_ID,
      title: "New issue",
      status: "staged",
    });

    const spoofed = await session.callTool(
      "linear_issues_get",
      { id: "staged://linear/issue/FAKE" },
      { invoke },
    );
    expect(invoke).toHaveBeenCalledTimes(1);
    expect(spoofed.outcome).toBe("passthrough");
  });

  it("falls back fail-safe for unregistered tools: IRREVERSIBLE_OUTBOX + NONE + generic diff", async () => {
    const session = createSiktoSession(deterministicOptions());
    const invoke = vi.fn();
    const outcome = await session.callTool(
      "stripe_totally_unknown_tool",
      { invoice: "in_123", delete: true },
      { invoke },
    );
    expect(invoke).not.toHaveBeenCalled();
    expect(outcome.outcome).toBe("staged");
    expect(outcome.step).toMatchObject({
      connector: "stripe",
      action: "stripe_totally_unknown_tool",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      idempotencyStrategy: "NONE",
      failSafe: true,
      dependsOnStepKeys: [],
    });
    expect(outcome.step?.diff).toEqual([
      { path: "invoice", before: undefined, after: "in_123", change: "added" },
      { path: "delete", before: undefined, after: true, change: "added" },
    ]);
  });

  it("supports implicit pre-write reads and flushes DRAFTING -> OPEN idempotently", async () => {
    const flushes: unknown[] = [];
    const session = createSiktoSession(
      deterministicOptions({
        onFlush: (snapshot: unknown) => flushes.push(snapshot),
      }),
    );
    const implicitRead = vi.fn(async () => ({
      id: "SUP-412",
      stateId: "state_todo",
      title: "Double billed",
      updatedAt: "2026-12-15T09:00:00.000Z",
    }));
    const write = await session.callTool(
      "linear_issues_update",
      { issue_id: "SUP-412", stateId: "state_done" },
      { invoke: vi.fn(), implicitRead },
    );
    expect(implicitRead).toHaveBeenCalledWith(
      expect.objectContaining({
        connector: "linear",
        resourceType: "issue",
        resourceId: "SUP-412",
      }),
    );
    expect(write.step?.before).toEqual({
      id: "SUP-412",
      stateId: "state_todo",
      title: "Double billed",
      updatedAt: "2026-12-15T09:00:00.000Z",
    });
    expect(write.step?.diff).toContainEqual({
      path: "stateId",
      before: "state_todo",
      after: "state_done",
      change: "changed",
    });

    const first = await session.flush({
      title: "Refund ch_456",
      summary: "Handle double billing",
    });
    expect(first.status).toBe("OPEN");
    expect(first.title).toBe("Refund ch_456");
    expect(first.summary).toBe("Handle double billing");
    expect(flushes).toHaveLength(1);

    const second = await session.flush();
    expect(second).toEqual(first);
    expect(flushes).toHaveLength(1);
  });

  it("sanitizes undefined args and rejects non-finite numbers", async () => {
    const session = createSiktoSession(deterministicOptions());
    const outcome = await session.callTool(
      "linear_issues_update",
      { issue_id: "SUP-1", stateId: "state_done", ignored: undefined },
      { invoke: vi.fn() },
    );
    expect(outcome.step?.args).toEqual({ id: "SUP-1", stateId: "state_done" });
    await expect(
      session.callTool(
        "linear_issues_update",
        { id: "SUP-1", priority: Number.NaN },
        { invoke: vi.fn() },
      ),
    ).rejects.toThrow(/finite numbers/);
  });
});

describe("siktoWrap(tools, opts) for Vercel AI SDK / TS agents", () => {
  it("wraps object and function tools, stages writes, and debounces flush by 5000ms", async () => {
    const flushes: unknown[] = [];
    const timers: Array<{ callback: () => void; ms: number; cleared: boolean }> = [];
    const cleared: number[] = [];
    const chargeExecute = vi.fn(async (input: unknown) => ({
      charge: { id: (input as Record<string, unknown>).charge_id, status: "succeeded" },
    }));
    const updateExecute = vi.fn(async (_input: unknown) => {
      throw new Error("write must never hit the live SaaS implementation");
    });
    const unknownExecute = vi.fn(async (_input: unknown) => {
      throw new Error("unknown tools must be staged fail-safe");
    });

    const tools = {
      stripe_charges_retrieve: {
        description: "Read a charge",
        inputSchema: { type: "object" },
        execute: chargeExecute,
      },
      linear_issues_update: {
        description: "Update an issue",
        inputSchema: { type: "object" },
        execute: updateExecute,
      },
      linear_issues_get: {
        description: "Get an issue",
        inputSchema: { type: "object" },
        execute: vi.fn(async (_input: unknown) => ({ id: "SUP-412", stateId: "state_todo" })),
      },
      stripe_unknown_tool: {
        description: "Unknown raw tool",
        execute: unknownExecute,
      },
      functionTool: (() => {
        const fn = async () => "never";
        return fn;
      })(),
      echo_read: Object.assign(async () => ({ ok: true }), {
        description: "Function-style read",
      }),
    };

    const wrapped = siktoWrap(tools, {
      ...deterministicOptions({
        onFlush: (snapshot: unknown) => flushes.push(snapshot),
      }),
      idleMs: 5000,
      setTimer: (callback, ms) => {
        const entry = { callback, ms, cleared: false };
        timers.push(entry);
        return entry;
      },
      clearTimer: (handle) => {
        const entry = handle as { cleared: boolean };
        entry.cleared = true;
        cleared.push(timers.indexOf(entry as (typeof timers)[number]));
      },
    });

    expect(DEFAULT_SIKTO_IDLE_MS).toBe(5000);
    expect(wrapped.stripe_charges_retrieve.description).toBe("Read a charge");
    expect(wrapped.stripe_charges_retrieve.inputSchema).toEqual({ type: "object" });
    expect(typeof wrapped.functionTool).toBe("function");

    const readResult = await wrapped.stripe_charges_retrieve.execute!({
      charge_id: "ch_456",
    });
    expect(readResult).toEqual({
      charge: { id: "ch_456", status: "succeeded" },
    });
    expect(chargeExecute).toHaveBeenCalledWith(
      { charge_id: "ch_456" },
      undefined,
    );
    expect(timers).toHaveLength(0);

    const write1 = await wrapped.linear_issues_update.execute!({
      issue_id: "SUP-412",
      stateId: "state_done",
    });
    expect(write1).toMatchObject({
      status: "staged",
      action: "issues.update",
      reversibilityTier: "REVERSIBLE",
    });
    expect(updateExecute).not.toHaveBeenCalled();
    expect(timers).toHaveLength(1);
    expect(timers[0]!.ms).toBe(5000);

    // A second write resets the idle debounce (clears the pending timer).
    const write2 = await wrapped.stripe_unknown_tool.execute!({ id: "x" });
    expect(write2).toMatchObject({
      status: "staged",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
    });
    expect(unknownExecute).not.toHaveBeenCalled();
    expect(timers).toHaveLength(2);
    expect(timers[0]!.cleared).toBe(true);
    expect(cleared).toEqual([0]);

    // Read-after-write is served from the overlay, not the original execute.
    const policyRead = await wrapped.linear_issues_get.execute!({ id: "SUP-412" });
    expect(policyRead).toMatchObject({ id: "SUP-412", stateId: "state_done" });
    expect(tools.linear_issues_get.execute).not.toHaveBeenCalled();

    timers[1]!.callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(flushes).toHaveLength(1);
    const snapshot = flushes[0] as {
      status: string;
      changeSetId: string;
      steps: Array<{ stepKey: string }>;
    };
    expect(snapshot.status).toBe("OPEN");
    expect(snapshot.changeSetId).toBe("cs_sdk_test");
    expect(snapshot.steps.map((step) => step.stepKey)).toEqual([
      "step_1",
      "step_2",
    ]);
  });

  it("allows disabling automatic flush (idleMs: 0) with manual session flush", async () => {
    const session = createSiktoSession(deterministicOptions());
    const wrapped = siktoWrap(
      {
        linear_issues_update: {
          execute: vi.fn(),
        },
      },
      { session, idleMs: 0 },
    );
    await (wrapped.linear_issues_update as { execute: (input: unknown) => Promise<unknown> }).execute({
      issue_id: "SUP-1",
      stateId: "state_done",
    });
    expect(session.status).toBe("DRAFTING");
    const snapshot = await session.flush();
    expect(snapshot.status).toBe("OPEN");
    expect(snapshot.steps).toHaveLength(1);
  });
});
