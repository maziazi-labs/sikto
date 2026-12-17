/**
 * Seed the Double-Billing Incident showcase scenario into the local store.
 *
 * Uses the deterministic `@sikto/registry` simulator so `npx sikto demo` is
 * zero-key, offline, and byte-for-byte reproducible.
 */

import {
  createDoubleBillingScenario,
  DOUBLE_BILLING_CHANGE_SET_ID,
  DOUBLE_BILLING_ORG_ID,
  type ScenarioOptions,
} from "@sikto/registry";

import {
  ChangeSetExistsError,
  type ChangeSetBundle,
  type LocalStorageDriver,
} from "./storage.js";

export const DEMO_ORG_ID = DOUBLE_BILLING_ORG_ID;
export const DEMO_CHANGE_SET_ID = DOUBLE_BILLING_CHANGE_SET_ID;
export const DEMO_SESSION_ID = "demo-session";

export interface SeedDemoOptions {
  simulatedDrift?: boolean;
  simulatedFailureStepKey?: string | null;
}

export async function seedDoubleBillingDemo(
  driver: LocalStorageDriver,
  options: SeedDemoOptions = {},
): Promise<ChangeSetBundle> {
  const scenarioOptions: ScenarioOptions = {
    simulatedDrift: options.simulatedDrift ?? false,
    simulatedFailureStepKey: options.simulatedFailureStepKey ?? null,
    changeSetId: DEMO_CHANGE_SET_ID,
    orgId: DEMO_ORG_ID,
  };
  const scenario = createDoubleBillingScenario(scenarioOptions);

  try {
    await driver.createChangeSet({
      orgId: DEMO_ORG_ID,
      changeSetId: DEMO_CHANGE_SET_ID,
      kind: "NORMAL",
      targetEnvironment: "production",
      title: scenario.title,
      agentId: "agent_mastra",
      sessionId: DEMO_SESSION_ID,
      status: "OPEN",
      revision: scenario.revision,
      planHash: scenario.planHash,
      estimatedCostUsd: scenario.estimatedCostUsd,
      highestTier: scenario.highestTier,
      simulatedDrift: scenario.options.simulatedDrift,
      simulatedFailureStepKey: scenario.options.simulatedFailureStepKey,
    });
  } catch (error) {
    if (error instanceof ChangeSetExistsError) {
      return driver.getChangeSet(DEMO_CHANGE_SET_ID);
    }
    throw error;
  }

  for (const [index, step] of scenario.steps.entries()) {
    await driver.appendStep(DEMO_CHANGE_SET_ID, {
      stepKey: step.stepKey,
      orderIndex: index + 1,
      connector: step.connector,
      manifestVersion: step.manifestVersion,
      action: step.action,
      reversibilityTier: step.reversibilityTier,
      symbolicHandle: step.symbolicHandle ?? "",
      argsJson: JSON.stringify(step.args),
      beforeSnapshotJson: JSON.stringify(step.before),
      afterSnapshotJson: JSON.stringify(step.after),
      semanticDiffJson: JSON.stringify(step.diff),
      dependsOnStepKeys: step.dependsOnStepKeys,
      omitted: false,
      idempotencyKey: `sikto_${DEMO_CHANGE_SET_ID}_${step.stepKey}_v1_a1`,
      attemptNonce: 1,
      status: "STAGED",
      ...(step.editableFields !== undefined
        ? { editableFields: step.editableFields }
        : {}),
      ...(step.lossyWarning !== undefined
        ? { lossyWarning: step.lossyWarning }
        : {}),
      blastRadius: step.blastRadius,
      ...(step.inverse !== undefined ? { inverse: step.inverse } : {}),
      referencesStepKeys: step.referencesStepKeys,
    });
  }

  return driver.getChangeSet(DEMO_CHANGE_SET_ID);
}
