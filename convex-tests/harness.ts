/**
 * Shared harness for the commit-DAG, recovery, revert, and audit tests:
 * seeds the double-billing change set into the in-memory Convex mock and
 * drives the real mutation/action handlers against it.
 */
import { getFunctionName } from "convex/server";

import * as changeSets from "../convex/changeSets.js";
import * as commitDag from "../convex/commitDag.js";
import * as commitDagState from "../convex/commitDagState.js";
import * as recovery from "../convex/recovery.js";
import { createMockCtx, handlerOf, type MockConvexCtx } from "./mockConvex.js";

export type AnyHandler = (ctx: any, args: any) => Promise<any>;

export function actionHandler(func: unknown): AnyHandler {
  return (func as { _handler: AnyHandler })._handler;
}

export const createDraft = handlerOf(changeSets.createDraft) as AnyHandler;
export const stageStep = handlerOf(changeSets.stageStep) as AnyHandler;
export const saveReadSnapshot = handlerOf(changeSets.saveReadSnapshot) as AnyHandler;
export const finalizeDraftToOpen = handlerOf(changeSets.finalizeDraftToOpen) as AnyHandler;
export const toggleSimulatedDrift = handlerOf(changeSets.toggleSimulatedDrift) as AnyHandler;
export const setSimulatedFailureStep = handlerOf(changeSets.setSimulatedFailureStep) as AnyHandler;
export const approveAndLock = handlerOf(commitDagState.approveAndLock) as AnyHandler;
export const executeAction = actionHandler(commitDag.execute);
export const reapStuckAction = actionHandler(commitDag.reapStuckCommit);

export const SIGNING_KEY = "11".repeat(32);

export const REFUND_HANDLE = "staged://stripe/refund/01J3";

export const DAG_STEPS = [
  {
    stepKey: "step_1",
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "subscriptions.update",
    reversibilityTier: "REVERSIBLE" as const,
    argsJson: JSON.stringify({ subscription: "sub_acme_pro" }),
    dependsOnStepKeys: [],
    omitted: false,
  },
  {
    stepKey: "step_2",
    connector: "linear",
    manifestVersion: "1.0.0",
    action: "issues.update",
    reversibilityTier: "REVERSIBLE" as const,
    argsJson: JSON.stringify({ id: "SUP-412", stateId: "state_done" }),
    dependsOnStepKeys: ["step_1"],
    omitted: false,
  },
  {
    stepKey: "step_3",
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX" as const,
    argsJson: JSON.stringify({ charge: "ch_456", amount: 9900 }),
    dependsOnStepKeys: ["step_1"],
    omitted: false,
  },
  {
    stepKey: "step_4",
    connector: "email",
    manifestVersion: "1.0.0",
    action: "resend.emails.send",
    reversibilityTier: "IRREVERSIBLE_OUTBOX" as const,
    argsJson: JSON.stringify({
      to: "maya@acme.co",
      subject: "Refund confirmation",
      body: "Your refund of {{step_3.id}} is on the way.",
    }),
    dependsOnStepKeys: ["step_3"],
    omitted: false,
  },
];

export function withScheduler(mock: MockConvexCtx) {
  const scheduled: Array<{ delayMs: number; name: string; args: any }> = [];
  const ctx = {
    ...mock,
    scheduler: {
      async runAfter(delayMs: number, ref: unknown, args: unknown) {
        scheduled.push({ delayMs, name: getFunctionName(ref as never), args });
        return `sched_${scheduled.length}`;
      },
    },
  };
  return { ctx, scheduled };
}

export function createActionHarness(mock: MockConvexCtx) {
  const calls: Array<{ name: string; args: any }> = [];
  const queries: Record<string, unknown> = {
    "commitDagState:getExecutionBundle": commitDagState.getExecutionBundle,
  };
  const mutations: Record<string, unknown> = {
    "commitDagState:markStepDispatching": commitDagState.markStepDispatching,
    "commitDagState:markStepSucceeded": commitDagState.markStepSucceeded,
    "commitDagState:markStepFailed": commitDagState.markStepFailed,
    "commitDagState:markStepSkipped": commitDagState.markStepSkipped,
    "commitDagState:markCommitMerged": commitDagState.markCommitMerged,
    "commitDagState:markCommitFailed": commitDagState.markCommitFailed,
    "commitDagState:markCommitConflict": commitDagState.markCommitConflict,
    "commitDagState:releaseCommitLock": commitDagState.releaseCommitLock,
    "commitDagState:markStuckStepsAmbiguous":
      commitDagState.markStuckStepsAmbiguous,
    "recovery:spawnRecoveryPr": recovery.spawnRecoveryPr,
  };
  const ctx = {
    runQuery: async (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as never);
      const fn = queries[name];
      if (!fn) throw new Error(`Unknown query ${name}`);
      return handlerOf(fn)(mock, args as never);
    },
    runMutation: async (ref: unknown, args: unknown) => {
      const name = getFunctionName(ref as never);
      calls.push({ name, args });
      const fn = mutations[name];
      if (!fn) throw new Error(`Unknown mutation ${name}`);
      return handlerOf(fn)(mock, args as never);
    },
  };
  return { ctx, calls };
}

export async function stageDemoSteps(
  ctx: MockConvexCtx,
  changeSetId: string,
  demoSessionId = "visitor-a",
) {
  const steps = [
    ["step_1", "stripe", "subscriptions.update", "REVERSIBLE", "staged://stripe/subscription/01J1", { subscription: "sub_acme_pro", proration_behavior: "none" }, []],
    ["step_2", "linear", "issues.update", "REVERSIBLE", "staged://linear/issue/01J2", { id: "SUP-412", stateId: "state_done" }, ["step_1"]],
    ["step_3", "stripe", "refunds.create", "IRREVERSIBLE_OUTBOX", REFUND_HANDLE, { charge: "ch_456", amount: 9900 }, ["step_1"]],
    ["step_4", "email", "resend.emails.send", "IRREVERSIBLE_OUTBOX", "staged://email/message/01J4", { to: "maya@acme.co", subject: "Refund confirmation", body: "Your refund of {{step_3.id}} is on the way." }, ["step_3"]],
  ] as const;
  for (const [stepKey, connector, action, tier, handle, args, deps] of steps) {
    await stageStep(ctx, {
      changeSetId,
      demoSessionId,
      stepKey,
      connector,
      manifestVersion: "1.0.0",
      action,
      reversibilityTier: tier,
      symbolicHandle: handle,
      argsJson: JSON.stringify(args),
      beforeSnapshotJson: JSON.stringify({ id: stepKey }),
      semanticDiffJson: JSON.stringify({ summary: stepKey }),
      dependsOnStepKeys: [...deps],
    });
  }
  await saveReadSnapshot(ctx, {
    changeSetId,
    demoSessionId,
    connector: "stripe",
    resourceType: "charge",
    resourceId: "ch_456",
    watchedFields: ["charge.amount_refunded"],
    record: { charge: { id: "ch_456", amount_refunded: 0 } },
  });
}

export async function seedOpenChangeSet(
  options: { simulatedDrift?: boolean; simulatedFailure?: string | null } = {},
) {
  const ctx = createMockCtx();
  const changeSetId = await createDraft(ctx, {
    orgId: "demo-org",
    demoSessionId: "visitor-a",
    targetEnvironment: "sandbox",
    title: "Double billing incident",
    agentId: "agent_1",
    sessionId: "ignored",
    planHash: "initial",
    highestTier: "REVERSIBLE",
  });
  await stageDemoSteps(ctx, changeSetId);
  const plan = await finalizeDraftToOpen(ctx, {
    changeSetId,
    demoSessionId: "visitor-a",
  });
  if (options.simulatedDrift) {
    await toggleSimulatedDrift(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      simulatedDrift: true,
    });
  }
  if (options.simulatedFailure) {
    await setSimulatedFailureStep(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: options.simulatedFailure,
    });
  }
  return { ctx, changeSetId: changeSetId as string, planHash: plan.planHash as string };
}

export async function approve(
  ctx: MockConvexCtx,
  changeSetId: string,
  planHash: string,
  demoSessionId: string | undefined = "visitor-a",
) {
  const { ctx: scheduledCtx, scheduled } = withScheduler(ctx);
  const lock = await approveAndLock(scheduledCtx, {
    changeSetId,
    expectedPlanHash: planHash,
    demoSessionId,
  });
  return { lock, scheduled };
}

export function row(ctx: MockConvexCtx, table: string, predicate: (r: any) => boolean) {
  return (ctx.tables[table] ?? []).find(predicate);
}

export function stepRow(ctx: MockConvexCtx, changeSetId: string, stepKey: string) {
  return row(
    ctx,
    "changeSetSteps",
    (r) => r.changeSetId === changeSetId && r.stepKey === stepKey,
  );
}
