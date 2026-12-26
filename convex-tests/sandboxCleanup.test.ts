import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ConvexError } from "convex/values";

import crons from "../convex/crons.js";
import * as changeSets from "../convex/changeSets.js";
import * as sandbox from "../convex/sandbox.js";
import * as sandboxCleanup from "../convex/sandboxCleanup.js";
import {
  MAX_CLEANUP_CHANGE_SETS_PER_RUN,
  MAX_CLEANUP_PRODUCTION_ROWS_PER_RUN,
  MAX_SANDBOX_OPEN_CHANGE_SETS,
  MAX_SANDBOX_STEPS,
  SANDBOX_RETENTION_MS,
  SandboxLimitExceededError,
} from "../convex/sandboxCleanup.js";
import { createMockCtx, handlerOf, type MockConvexCtx } from "./mockConvex.js";

const HOUR_MS = 60 * 60 * 1000;
const NOW = new Date("2026-12-26T12:00:00.000Z").getTime();

const seedScenario = handlerOf(sandbox.seedScenario);
const createDraft = handlerOf(changeSets.createDraft);
const stageStep = handlerOf(changeSets.stageStep);
const saveReadSnapshot = handlerOf(changeSets.saveReadSnapshot);
const finalizeDraftToOpen = handlerOf(changeSets.finalizeDraftToOpen);
const editStepInline = handlerOf(changeSets.editStepInline);
const getBundle = handlerOf(changeSets.getBundle);
const cleanup = handlerOf(sandboxCleanup.cleanupExpiredSandboxData);

const WORKSPACE_IDENTITY = {
  subject: "user_1",
  org_id: "org_1",
  role: "approver",
};

function sandboxDraftArgs(demoSessionId: string) {
  return {
    orgId: "demo-org",
    demoSessionId,
    targetEnvironment: "sandbox",
    title: "Sandbox draft",
    agentId: "agent_1",
    sessionId: "ignored-agent-session",
    planHash: "initial",
    highestTier: "REVERSIBLE",
  };
}

function stepArgs(
  changeSetId: string,
  stepKey: string,
  demoSessionId?: string,
) {
  return {
    changeSetId,
    ...(demoSessionId !== undefined ? { demoSessionId } : {}),
    stepKey,
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    symbolicHandle: `staged://stripe/${stepKey}`,
    argsJson: JSON.stringify({ charge: "ch_456", amount: 100 }),
    semanticDiffJson: JSON.stringify({ summary: stepKey }),
    dependsOnStepKeys: [],
  };
}

async function seedSandboxWithChildren(
  ctx: MockConvexCtx,
  demoSessionId: string,
  createdAt: number,
) {
  const seeded = await seedScenario(ctx, {
    demoSessionId,
    scenario: "double-billing",
  });
  await editStepInline(ctx, {
    changeSetId: seeded.changeSetId,
    demoSessionId,
    stepKey: "step_4",
    argsJson: JSON.stringify({ to: "maya@acme.co", body: "Edited" }),
  });
  await ctx.db.insert("policyVerdicts", {
    changeSetId: seeded.changeSetId,
    // editStepInline bumped the change set to revision 2.
    revision: 2,
    planHash: seeded.planHash,
    provider: "deterministic",
    verdict: "ALLOW",
    reasons: ["sandbox"],
    evaluatedAt: createdAt,
  });
  if (createdAt !== NOW) {
    await ctx.db.patch(seeded.changeSetId, { createdAt });
  }
  return seeded;
}

async function seedWorkspaceWithChildren(
  ctx: MockConvexCtx,
  createdAt: number,
) {
  const changeSetId = await createDraft(ctx, {
    orgId: "org_1",
    targetEnvironment: "production",
    title: "Workspace PR",
    agentId: "agent_1",
    sessionId: "agent-session-1",
    planHash: "initial",
    highestTier: "REVERSIBLE",
  });
  await stageStep(ctx, stepArgs(changeSetId, "ws_step_1"));
  await saveReadSnapshot(ctx, {
    changeSetId,
    connector: "stripe",
    resourceType: "charge",
    resourceId: "ch_456",
    watchedFields: ["amount_refunded"],
    record: { amount_refunded: 0 },
  });
  await finalizeDraftToOpen(ctx, { changeSetId });
  await editStepInline(ctx, {
    changeSetId,
    stepKey: "ws_step_1",
    argsJson: JSON.stringify({ charge: "ch_456", amount: 200 }),
  });
  await ctx.db.patch(changeSetId, { createdAt });
  return changeSetId;
}

describe("sandboxCleanup:cleanupExpiredSandboxData", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it("deletes sandbox data older than 24 hours and keeps fresh sandbox and workspace data", async () => {
    const ctx = createMockCtx({ identity: WORKSPACE_IDENTITY });
    const expiredAt = NOW - SANDBOX_RETENTION_MS - HOUR_MS;
    const expiredSandbox = await seedSandboxWithChildren(
      ctx,
      "visitor-old",
      expiredAt,
    );
    const freshSandbox = await seedSandboxWithChildren(
      ctx,
      "visitor-new",
      NOW,
    );
    const workspace = await seedWorkspaceWithChildren(ctx, expiredAt);

    const oldProductionId = await ctx.db.insert("sandboxProduction", {
      demoSessionId: "visitor-old",
      plan: "pro",
    });
    const freshProductionId = await ctx.db.insert("sandboxProduction", {
      demoSessionId: "visitor-new",
      plan: "pro",
    });
    ctx.tables.sandboxProduction.find(
      (row) => row._id === oldProductionId,
    )!._creationTime = expiredAt;
    ctx.tables.sandboxProduction.find(
      (row) => row._id === freshProductionId,
    )!._creationTime = NOW;

    const result = await cleanup(ctx, {});

    expect(result).toEqual({
      changeSets: 1,
      steps: 4,
      readSetSnapshots: 1,
      policyVerdicts: 1,
      approvalEvents: 1,
      auditLedger: 2,
      sandboxProduction: 1,
    });

    // The expired sandbox change set and every child row are gone.
    expect(
      ctx.tables.changeSets?.some(
        (row) => row._id === expiredSandbox.changeSetId,
      ),
    ).toBe(false);
    expect(
      ctx.tables.changeSetSteps?.some(
        (row) => row.changeSetId === expiredSandbox.changeSetId,
      ),
    ).toBe(false);
    expect(
      ctx.tables.readSetSnapshots?.some(
        (row) => row.changeSetId === expiredSandbox.changeSetId,
      ),
    ).toBe(false);
    expect(
      ctx.tables.policyVerdicts?.some(
        (row) => row.changeSetId === expiredSandbox.changeSetId,
      ),
    ).toBe(false);
    expect(
      ctx.tables.approvalEvents?.some(
        (row) => row.changeSetId === expiredSandbox.changeSetId,
      ),
    ).toBe(false);
    expect(
      ctx.tables.auditLedger?.some(
        (row) => row.changeSetId === expiredSandbox.changeSetId,
      ),
    ).toBe(false);

    // The fresh sandbox change set keeps all of its rows.
    const freshBundle = await getBundle(ctx, {
      changeSetId: freshSandbox.changeSetId,
      demoSessionId: "visitor-new",
    });
    expect(freshBundle.steps).toHaveLength(4);
    expect(freshBundle.readSnapshots).toHaveLength(1);
    expect(freshBundle.verdicts).toHaveLength(1);
    expect(freshBundle.approvals).toHaveLength(1);
    expect(freshBundle.auditEntries).toHaveLength(2);

    // The workspace change set and its rows survive even though it is older
    // than 24 hours.
    const workspaceBundle = await getBundle(ctx, { changeSetId: workspace });
    expect(workspaceBundle.changeSet.orgId).toBe("org_1");
    expect(workspaceBundle.steps).toHaveLength(1);
    expect(workspaceBundle.readSnapshots).toHaveLength(1);
    expect(workspaceBundle.approvals).toHaveLength(1);
    expect(workspaceBundle.auditEntries).toHaveLength(2);

    expect(
      ctx.tables.sandboxProduction?.map((row) => row._id),
    ).toEqual([freshProductionId]);
  });

  it("never touches a workspace mode change set older than 24 hours", async () => {
    const ctx = createMockCtx({ identity: WORKSPACE_IDENTITY });
    const expiredAt = NOW - SANDBOX_RETENTION_MS - HOUR_MS;
    const workspace = await seedWorkspaceWithChildren(ctx, expiredAt);
    const snapshotRows = () =>
      ctx.tables.changeSetSteps?.filter((row) => row.changeSetId === workspace);

    const result = await cleanup(ctx, {});

    expect(result).toEqual({
      changeSets: 0,
      steps: 0,
      readSetSnapshots: 0,
      policyVerdicts: 0,
      approvalEvents: 0,
      auditLedger: 0,
      sandboxProduction: 0,
    });
    expect(ctx.tables.changeSets?.some((row) => row._id === workspace)).toBe(true);
    expect(snapshotRows()).toHaveLength(1);
    expect(
      ctx.tables.readSetSnapshots?.filter(
        (row) => row.changeSetId === workspace,
      ),
    ).toHaveLength(1);
    expect(
      ctx.tables.approvalEvents?.filter(
        (row) => row.changeSetId === workspace,
      ),
    ).toHaveLength(1);
    expect(
      ctx.tables.auditLedger?.filter((row) => row.changeSetId === workspace),
    ).toHaveLength(2);
  });

  it("does nothing for sandbox data exactly 24 hours old", async () => {
    const ctx = createMockCtx();
    await seedSandboxWithChildren(
      ctx,
      "visitor-edge",
      NOW - SANDBOX_RETENTION_MS,
    );

    const result = await cleanup(ctx, {});

    expect(result.changeSets).toBe(0);
    expect(ctx.tables.changeSets).toHaveLength(1);
  });

  it("caps deletions per run and drains the backlog on the next run", async () => {
    const ctx = createMockCtx();
    const expiredAt = NOW - SANDBOX_RETENTION_MS - HOUR_MS;
    for (let i = 0; i <= MAX_CLEANUP_CHANGE_SETS_PER_RUN; i++) {
      const changeSetId = await createDraft(
        ctx,
        sandboxDraftArgs(`visitor-batch-${i}`),
      );
      await ctx.db.patch(changeSetId, { createdAt: expiredAt + i });
    }
    for (let i = 0; i <= MAX_CLEANUP_PRODUCTION_ROWS_PER_RUN; i++) {
      const id = await ctx.db.insert("sandboxProduction", {
        demoSessionId: `visitor-batch-${i}`,
      });
      ctx.tables.sandboxProduction.find(
        (row) => row._id === id,
      )!._creationTime = expiredAt + i;
    }

    const first = await cleanup(ctx, {});
    expect(first.changeSets).toBe(MAX_CLEANUP_CHANGE_SETS_PER_RUN);
    expect(first.sandboxProduction).toBe(
      MAX_CLEANUP_PRODUCTION_ROWS_PER_RUN,
    );
    expect(ctx.tables.changeSets).toHaveLength(1);
    expect(ctx.tables.sandboxProduction).toHaveLength(1);

    const second = await cleanup(ctx, {});
    expect(second.changeSets).toBe(1);
    expect(second.sandboxProduction).toBe(1);
    expect(ctx.tables.changeSets).toHaveLength(0);
    expect(ctx.tables.sandboxProduction).toHaveLength(0);
  });
});

describe("per-session sandbox limits", () => {
  it("rejects the 6th open change set in one session", async () => {
    const ctx = createMockCtx();
    for (let i = 0; i < MAX_SANDBOX_OPEN_CHANGE_SETS; i++) {
      const seeded = await seedScenario(ctx, {
        demoSessionId: "visitor-a",
        scenario: "double-billing",
      });
      expect(seeded.status).toBe("OPEN");
    }

    const sixth = seedScenario(ctx, {
      demoSessionId: "visitor-a",
      scenario: "double-billing",
    });
    await expect(sixth).rejects.toBeInstanceOf(SandboxLimitExceededError);
    await expect(sixth).rejects.toBeInstanceOf(ConvexError);
    await expect(
      seedScenario(ctx, {
        demoSessionId: "visitor-a",
        scenario: "double-billing",
      }),
    ).rejects.toThrow(/Reset your sandbox/);

    expect(
      ctx.tables.changeSets?.filter((row) => row.sessionId === "visitor-a"),
    ).toHaveLength(MAX_SANDBOX_OPEN_CHANGE_SETS);

    // Another session keeps its own budget.
    await expect(
      seedScenario(ctx, {
        demoSessionId: "visitor-b",
        scenario: "double-billing",
      }),
    ).resolves.toMatchObject({ status: "OPEN" });
  });

  it("rejects the 6th open change set created through changeSets:createDraft", async () => {
    const ctx = createMockCtx();
    for (let i = 0; i < MAX_SANDBOX_OPEN_CHANGE_SETS; i++) {
      await createDraft(ctx, sandboxDraftArgs("visitor-a"));
    }

    await expect(
      createDraft(ctx, sandboxDraftArgs("visitor-a")),
    ).rejects.toBeInstanceOf(SandboxLimitExceededError);
    expect(
      ctx.tables.changeSets?.filter((row) => row.sessionId === "visitor-a"),
    ).toHaveLength(MAX_SANDBOX_OPEN_CHANGE_SETS);
  });

  it("does not count merged or rejected change sets as open", async () => {
    const ctx = createMockCtx();
    const mergedId = await createDraft(ctx, sandboxDraftArgs("visitor-a"));
    await ctx.db.patch(mergedId, { status: "MERGED" });
    for (let i = 0; i < MAX_SANDBOX_OPEN_CHANGE_SETS; i++) {
      await seedScenario(ctx, {
        demoSessionId: "visitor-a",
        scenario: "double-billing",
      });
    }

    await expect(
      seedScenario(ctx, {
        demoSessionId: "visitor-a",
        scenario: "double-billing",
      }),
    ).rejects.toBeInstanceOf(SandboxLimitExceededError);
  });

  it("rejects the 31st step in one session", async () => {
    const ctx = createMockCtx();
    const changeSetId = await createDraft(ctx, sandboxDraftArgs("visitor-a"));
    for (let i = 0; i < MAX_SANDBOX_STEPS; i++) {
      await stageStep(ctx, stepArgs(changeSetId, `step_${i}`, "visitor-a"));
    }

    await expect(
      stageStep(ctx, stepArgs(changeSetId, "step_over", "visitor-a")),
    ).rejects.toBeInstanceOf(SandboxLimitExceededError);
    await expect(
      stageStep(ctx, stepArgs(changeSetId, "step_over_2", "visitor-a")),
    ).rejects.toThrow(/Reset your sandbox/);
    expect(ctx.tables.changeSetSteps).toHaveLength(MAX_SANDBOX_STEPS);
  });

  it("rejects a scenario seed that would go past 30 steps and creates nothing", async () => {
    const ctx = createMockCtx();
    const changeSetId = await createDraft(ctx, sandboxDraftArgs("visitor-a"));
    for (let i = 0; i < MAX_SANDBOX_STEPS - 3; i++) {
      await stageStep(ctx, stepArgs(changeSetId, `step_${i}`, "visitor-a"));
    }

    await expect(
      seedScenario(ctx, {
        demoSessionId: "visitor-a",
        scenario: "double-billing",
      }),
    ).rejects.toBeInstanceOf(SandboxLimitExceededError);

    expect(ctx.tables.changeSets).toHaveLength(1);
    expect(ctx.tables.changeSetSteps).toHaveLength(MAX_SANDBOX_STEPS - 3);
  });

  it("does not limit workspace mode mutations", async () => {
    const ctx = createMockCtx({ identity: WORKSPACE_IDENTITY });
    for (let i = 0; i < MAX_SANDBOX_OPEN_CHANGE_SETS + 2; i++) {
      const changeSetId = await createDraft(ctx, {
        orgId: "org_1",
        targetEnvironment: "production",
        title: `Workspace PR ${i}`,
        agentId: "agent_1",
        sessionId: "visitor-a",
        planHash: "initial",
        highestTier: "REVERSIBLE",
      });
      await stageStep(ctx, stepArgs(changeSetId, `ws_step_${i}`));
    }

    expect(
      ctx.tables.changeSets?.filter((row) => row.orgId === "org_1"),
    ).toHaveLength(MAX_SANDBOX_OPEN_CHANGE_SETS + 2);
  });
});

describe("sandbox cleanup cron", () => {
  it("schedules the sandbox cleanup hourly", () => {
    const jobs = Object.values(crons.crons);
    expect(jobs).toHaveLength(1);
    expect(jobs[0]).toMatchObject({
      name: "sandboxCleanup:cleanupExpiredSandboxData",
      schedule: { type: "hourly" },
    });
  });
});
