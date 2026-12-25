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
import { createDoubleBillingScenario } from "@sikto/registry";

import { mutation } from "./_generated/server";
import { DEMO_ORG_ID } from "./lib/auth";
import {
  createDraftCore,
  finalizeDraftToOpenCore,
  stageStepCore,
} from "./lib/changeSetOps";

export const SANDBOX_AGENT_ID = "agent_mastra";

export const sandboxScenarioValidator = v.union(v.literal("double-billing"));

function scenarioFor(scenario: "double-billing") {
  switch (scenario) {
    case "double-billing":
      return createDoubleBillingScenario({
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

    const opened = await finalizeDraftToOpenCore(ctx, {
      changeSetId,
      demoSessionId: args.demoSessionId,
    });

    return {
      changeSetId,
      demoSessionId: args.demoSessionId,
      scenario: args.scenario,
      status: opened.status,
      revision: opened.revision,
      planHash: opened.planHash,
    };
  },
});
