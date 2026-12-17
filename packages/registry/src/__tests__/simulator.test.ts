import { describe, expect, it } from "vitest";

import {
  createDoubleBillingScenario,
  DOUBLE_BILLING_CHANGE_SET_ID,
  DOUBLE_BILLING_REFUND_HANDLE,
  DOUBLE_BILLING_REFUND_LIVE_ID,
  DOUBLE_BILLING_SENTRY_ISSUE_URL,
  runDoubleBillingSimulation,
} from "@sikto/registry";

describe("Double-Billing Incident deterministic simulator", () => {
  it("builds the 4 deterministic steps with the documented actions and tiers", () => {
    const simulation = createDoubleBillingScenario();
    expect(simulation.scenarioId).toBe("double-billing-incident");
    expect(simulation.changeSetId).toBe(DOUBLE_BILLING_CHANGE_SET_ID);
    expect(simulation.steps.map((step) => step.stepKey)).toEqual([
      "step_1",
      "step_2",
      "step_3",
      "step_4",
    ]);
    expect(simulation.steps.map((step) => `${step.connector}.${step.action}`)).toEqual([
      "stripe.subscriptions.update",
      "linear.issues.update",
      "stripe.refunds.create",
      "email.resend.emails.send",
    ]);
    expect(simulation.steps.map((step) => step.reversibilityTier)).toEqual([
      "REVERSIBLE",
      "REVERSIBLE",
      "IRREVERSIBLE_OUTBOX",
      "IRREVERSIBLE_OUTBOX",
    ]);
    expect(simulation.highestTier).toBe("IRREVERSIBLE_OUTBOX");

    const [step1, step2, step3, step4] = simulation.steps;
    expect(step1!.args).toMatchObject({ proration_behavior: "none" });
    expect(step1!.diff).toContainEqual({
      path: "items.data[0].price.id",
      before: "price_pro",
      after: "price_starter",
      change: "changed",
    });
    expect(step2!.diff).toEqual([
      {
        path: "stateId",
        before: "state_in_progress",
        after: "state_done",
        change: "changed",
      },
      {
        path: "updatedAt",
        before: "2026-12-15T09:00:00.000Z",
        after: "2026-12-15T09:05:00.000Z",
        change: "changed",
      },
    ]);
    expect(step3!.symbolicHandle).toBe(DOUBLE_BILLING_REFUND_HANDLE);
    expect(DOUBLE_BILLING_REFUND_HANDLE).toMatch(/^staged:\/\/stripe\/refund\//);
    expect(step3!.lossyWarning).toContain("2.9% + $0.30");
    expect(step3!.blastRadius.estimatedCostUsd).toBe(3.17);
    expect(simulation.estimatedCostUsd).toBe(3.17);
    expect(step4!.dependsOnStepKeys).toEqual(["step_3"]);
    expect(step4!.args.body).toContain("{{step_3.id}}");
    expect(step4!.editableFields).toEqual(["to", "subject", "body"]);
    expect(simulation.planHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is fully deterministic and the planHash tracks the revision", () => {
    const first = createDoubleBillingScenario();
    const second = runDoubleBillingSimulation();
    expect(second).toEqual(first);
    const edited = createDoubleBillingScenario({ revision: 2 });
    expect(edited.planHash).not.toBe(first.planHash);
    expect(edited.revision).toBe(2);
  });

  it("normal merge resolves the staged handle, sends one email, and synthesizes the Revert PR", () => {
    const simulation = createDoubleBillingScenario();
    expect(simulation.status).toBe("MERGED");
    expect(simulation.conflicts).toEqual([]);
    expect(simulation.execution.map((entry) => entry.status)).toEqual([
      "SUCCEEDED",
      "SUCCEEDED",
      "SUCCEEDED",
      "SUCCEEDED",
    ]);
    expect(simulation.execution.find((e) => e.stepKey === "step_3")?.resolvedHandle).toBe(
      DOUBLE_BILLING_REFUND_LIVE_ID,
    );
    expect(simulation.resolvedHandles).toEqual({
      [DOUBLE_BILLING_REFUND_HANDLE]: DOUBLE_BILLING_REFUND_LIVE_ID,
    });
    expect(simulation.sentEmails).toHaveLength(1);
    expect(simulation.sentEmails[0]).toMatchObject({ to: "maya@acme.co" });
    expect(simulation.sentEmails[0]!.body).toBe(
      "Your refund of re_live_9918 is on the way.",
    );
    expect(simulation.sentEmails[0]!.body).not.toContain("{{step_3.id}}");
    expect(simulation.duplicateEmails).toBe(0);

    const revert = simulation.revertPr!;
    expect(revert.kind).toBe("REVERT");
    expect(revert.parentChangeSetId).toBe(DOUBLE_BILLING_CHANGE_SET_ID);
    expect(revert.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(revert.steps.map((step) => step.revertsStepKey)).toEqual([
      "step_2",
      "step_1",
    ]);

    const [revertIssue, revertSubscription] = revert.steps;
    expect(revertIssue).toMatchObject({
      stepKey: "revert_step_2",
      connector: "linear",
      action: "issues.update",
      reversibilityTier: "REVERSIBLE",
      dependsOnStepKeys: [],
    });
    expect(revertIssue!.args).toEqual({
      id: "SUP-412",
      title: "Double charged after downgrade",
      stateId: "state_in_progress",
      assigneeId: "user_maya",
      priority: 2,
    });
    expect(revertIssue!.postCommitCasPreconditions).toContainEqual({
      field: "stateId",
      expected: "state_done",
    });

    expect(revertSubscription).toMatchObject({
      stepKey: "revert_step_1",
      connector: "stripe",
      action: "subscriptions.update",
      reversibilityTier: "REVERSIBLE",
      dependsOnStepKeys: ["revert_step_2"],
    });
    expect(revertSubscription!.args).toEqual({
      items: [{ id: "si_pro", price: "price_pro" }],
      proration_behavior: "none",
      subscription: "sub_acme_pro",
    });
    expect(revertSubscription!.postCommitCasPreconditions).toContainEqual({
      field: "items.data[0].price.id",
      expected: "price_starter",
    });
  });

  it("simulatedDrift blocks the merge with a $0.00 vs $99.00 three-way conflict and executes nothing", () => {
    const simulation = createDoubleBillingScenario({ simulatedDrift: true });
    expect(simulation.status).toBe("CONFLICT");
    expect(simulation.conflicts).toEqual([
      {
        stepKey: "step_3",
        field: "charge.amount_refunded",
        snapshotAgentValue: "$0.00",
        productionValue: "$99.00",
        agentPlanValue: "Refund $99.00",
      },
    ]);
    expect(simulation.execution.map((entry) => entry.status)).toEqual([
      "STAGED",
      "STAGED",
      "STAGED",
      "STAGED",
    ]);
    expect(simulation.sentEmails).toEqual([]);
    expect(simulation.duplicateEmails).toBe(0);
    expect(simulation.revertPr).toBeUndefined();
    expect(simulation.recoveryPr).toBeUndefined();
  });

  it("simulatedFailureStepKey=step_3 fails step_3, skips step_4 (0 emails), and emits a Recovery PR", () => {
    const simulation = createDoubleBillingScenario({
      simulatedFailureStepKey: "step_3",
    });
    expect(simulation.status).toBe("PARTIAL_FAILED");
    expect(
      Object.fromEntries(simulation.execution.map((e) => [e.stepKey, e.status])),
    ).toEqual({
      step_1: "SUCCEEDED",
      step_2: "SUCCEEDED",
      step_3: "FAILED",
      step_4: "SKIPPED",
    });
    const failed = simulation.execution.find((e) => e.stepKey === "step_3")!;
    expect(failed.error?.sentryEventId).toBe("sentry-event-step_3");
    expect(simulation.sentEmails).toEqual([]);
    expect(simulation.duplicateEmails).toBe(0);
    expect(simulation.recoveryPr).toEqual({
      kind: "RECOVERY",
      parentChangeSetId: DOUBLE_BILLING_CHANGE_SET_ID,
      title: 'Recovery: step_3 failed while committing "Downgrade Pro → Starter after double billing"',
      failedStepKey: "step_3",
      sentryIssueUrl: DOUBLE_BILLING_SENTRY_ISSUE_URL,
      sentryEventId: "sentry-event-step_3",
    });
    expect(simulation.revertPr).toBeUndefined();
  });

  it("simulatedFailureStepKey=step_1 cascades to every dependent step", () => {
    const simulation = createDoubleBillingScenario({
      simulatedFailureStepKey: "step_1",
    });
    expect(simulation.status).toBe("PARTIAL_FAILED");
    expect(
      Object.fromEntries(simulation.execution.map((e) => [e.stepKey, e.status])),
    ).toEqual({
      step_1: "FAILED",
      step_2: "SKIPPED",
      step_3: "SKIPPED",
      step_4: "SKIPPED",
    });
    expect(simulation.sentEmails).toEqual([]);
    expect(simulation.recoveryPr?.failedStepKey).toBe("step_1");
  });

  it("simulatedFailureStepKey=step_4 fails only the email dispatch", () => {
    const simulation = createDoubleBillingScenario({
      simulatedFailureStepKey: "step_4",
    });
    expect(simulation.status).toBe("PARTIAL_FAILED");
    expect(
      Object.fromEntries(simulation.execution.map((e) => [e.stepKey, e.status])),
    ).toEqual({
      step_1: "SUCCEEDED",
      step_2: "SUCCEEDED",
      step_3: "SUCCEEDED",
      step_4: "FAILED",
    });
    expect(simulation.sentEmails).toEqual([]);
    expect(simulation.duplicateEmails).toBe(0);
  });

  it("rejects an unknown simulatedFailureStepKey", () => {
    expect(() =>
      createDoubleBillingScenario({ simulatedFailureStepKey: "step_9" }),
    ).toThrow(/Unknown simulatedFailureStepKey "step_9"/);
  });

  it("simulatedDrift takes precedence over simulatedFailureStepKey", () => {
    const simulation = createDoubleBillingScenario({
      simulatedDrift: true,
      simulatedFailureStepKey: "step_3",
    });
    expect(simulation.status).toBe("CONFLICT");
    expect(simulation.recoveryPr).toBeUndefined();
  });
});
