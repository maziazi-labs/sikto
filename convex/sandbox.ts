/**
 * Public Sandbox Mode entry point.
 *
 * `seedScenario` boots a visitor's Convex-backed sandbox: it creates a change
 * set under `orgId: "demo-org"` stamped with `sessionId: demoSessionId`
 * (actor `sandbox:<demoSessionId>`), stages the scenario's steps, and opens
 * it. Staging goes through the same mutation cores as
 * `changeSets:stageStep` / `changeSets:finalizeDraftToOpen`, so the sandbox
 * and a live agent share one plan hash and audit path.
 */

import { v } from "convex/values";
import {
  createDoubleBillingScenario,
  createHedraCampaignScenario,
} from "@sikto/registry";

import { mutation } from "./_generated/server";
import { DEMO_ORG_ID } from "./lib/auth";
import {
  HEDRA_WALLET_CONNECTOR,
  HEDRA_WALLET_FIELD,
  HEDRA_WALLET_RESOURCE_ID,
  HEDRA_WALLET_RESOURCE_TYPE,
  hedraWalletSnapshotRecord,
} from "./lib/commitDagOps";
import {
  ensureProductionSeeded,
  loadHedraWalletBalance,
} from "./sandboxProduction";
import {
  createDraftCore,
  finalizeDraftToOpenCore,
  saveReadSnapshotCore,
  stageStepCore,
} from "./lib/changeSetOps";
import {
  assertSandboxChangeSetLimit,
  assertSandboxStepLimit,
} from "./sandboxCleanup";

export const SANDBOX_AGENT_ID = "agent_mastra";

/**
 * CAS read-set captured by the seeded scenario: the charge the refund step
 * mutates. Without it, "Simulate Production Drift" would abort the merge to
 * CONFLICT with zero conflict rows and nothing for the modal to show.
 */
const SANDBOX_CAS_SNAPSHOT = {
  connector: "stripe",
  resourceType: "charge",
  resourceId: "ch_456",
  watchedFields: ["charge.amount_refunded"],
} as const;

export const sandboxScenarioValidator = v.union(
  v.literal("double-billing"),
  v.literal("hedra-campaign"),
);

export type SandboxScenario = "double-billing" | "hedra-campaign";

function scenarioFor(scenario: SandboxScenario) {
  switch (scenario) {
    case "double-billing":
      return createDoubleBillingScenario({
        orgId: DEMO_ORG_ID,
        targetEnvironment: "sandbox",
      });
    case "hedra-campaign":
      return createHedraCampaignScenario({
        orgId: DEMO_ORG_ID,
        targetEnvironment: "sandbox",
      });
  }
}

export const seedScenario = mutation({
  args: {
    demoSessionId: v.string(),
    scenario: sandboxScenarioValidator,
  },
  handler: async (ctx, args) => {
    const scenario = scenarioFor(args.scenario);
    await assertSandboxChangeSetLimit(ctx, args.demoSessionId);
    await assertSandboxStepLimit(ctx, args.demoSessionId, scenario.steps.length);
    const demoSessionId = args.demoSessionId.trim();
    const changeSetId = await createDraftCore(ctx, {
      orgId: DEMO_ORG_ID,
      targetEnvironment: "sandbox",
      title: scenario.title,
      agentId: SANDBOX_AGENT_ID,
      sessionId: args.demoSessionId,
      planHash: scenario.planHash,
      highestTier: scenario.highestTier,
      demoSessionId: args.demoSessionId,
    });

    for (const [index, step] of scenario.steps.entries()) {
      await stageStepCore(ctx, {
        changeSetId,
        stepKey: step.stepKey,
        connector: step.connector,
        manifestVersion: step.manifestVersion,
        action: step.action,
        reversibilityTier: step.reversibilityTier,
        symbolicHandle:
          step.symbolicHandle ??
          `staged://${step.connector}/step/${step.stepKey}`,
        argsJson: JSON.stringify(step.args),
        beforeSnapshotJson: JSON.stringify(step.before),
        semanticDiffJson: JSON.stringify(step.diff),
        dependsOnStepKeys: step.dependsOnStepKeys,
        orderIndex: index,
        demoSessionId: args.demoSessionId,
      });
    }

    const refundStep = scenario.steps.find(
      (step) => step.connector === "stripe" && step.action === "refunds.create",
    );
    if (refundStep) {
      await saveReadSnapshotCore(ctx, {
        changeSetId,
        ...SANDBOX_CAS_SNAPSHOT,
        record: refundStep.before,
        demoSessionId: args.demoSessionId,
      });
    }
    if (args.scenario === "hedra-campaign") {
      // The wallet record must exist before the PR captures its read snapshot.
      await ensureProductionSeeded(ctx, demoSessionId);
      const balanceUsd = await loadHedraWalletBalance(ctx, demoSessionId);
      await saveReadSnapshotCore(ctx, {
        changeSetId,
        connector: HEDRA_WALLET_CONNECTOR,
        resourceType: HEDRA_WALLET_RESOURCE_TYPE,
        resourceId: HEDRA_WALLET_RESOURCE_ID,
        watchedFields: [HEDRA_WALLET_FIELD],
        record: hedraWalletSnapshotRecord(balanceUsd),
        demoSessionId: args.demoSessionId,
      });
    }

    const opened = await finalizeDraftToOpenCore(ctx, {
      changeSetId,
      demoSessionId: args.demoSessionId,
    });

    return {
      changeSetId,
      demoSessionId: args.demoSessionId.trim(),
      scenario: args.scenario,
      status: opened.status,
      revision: opened.revision,
      planHash: opened.planHash,
    };
  },
});
