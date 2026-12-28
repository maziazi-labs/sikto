import { describe, expect, it } from "vitest";

import {
  blockedDependencies,
  blockedStepKeys,
  createStepPriceEstimator,
  dependentStepKeys,
  describeRecoveryFinished,
  describeStepSystem,
  describeStepTitle,
  editableFieldsForStep,
  estimateStepCost,
  omitStepOrder,
  presentStepValues,
  stepNumber,
  summarizePlanCost,
  type CostableStep,
} from "../lib/step-copy";

const videoArgs = {
  quality: "fast",
  duration: 4000,
  count: 5,
  prompt: "Promo video for the Sikto launch.",
};

const audioArgs = {
  quality: "standard",
  duration: 15000,
  count: 1,
  prompt: "Voice-over for the Sikto launch promo.",
};

const hedraVideo: CostableStep = {
  stepKey: "step_1",
  connector: "hedra",
  action: "hedra.video.generate",
  args: videoArgs,
};

const hedraAudio: CostableStep = {
  stepKey: "step_2",
  connector: "hedra",
  action: "hedra.audio.generate",
  args: audioArgs,
};

describe("step-copy titles", () => {
  it("turns the four double-billing actions into four distinct plain titles", () => {
    const steps = [
      { connector: "stripe", action: "subscriptions.update" },
      { connector: "linear", action: "issues.update" },
      { connector: "stripe", action: "refunds.create" },
      { connector: "email", action: "resend.emails.send" },
    ];
    const titles = steps.map(describeStepTitle);
    expect(titles).toEqual([
      "Change the subscription plan",
      "Close the tracking issue",
      "Refund the duplicate charge",
      "Send the refund email",
    ]);
    expect(new Set(titles).size).toBe(steps.length);
    expect(steps.map((step) => describeStepSystem(step.connector))).toEqual([
      "Stripe",
      "Linear",
      "Stripe",
      "Email",
    ]);
  });

  it("keeps the raw name of an unknown action", () => {
    expect(
      describeStepTitle({ connector: "acme", action: "widgets.spin" }),
    ).toBe("acme.widgets.spin");
    expect(describeStepSystem("acme")).toBe("acme");
  });

  it("reads the step number from the step key", () => {
    expect(stepNumber("step_3")).toBe(3);
    expect(stepNumber("revert_step_12")).toBe(12);
    expect(stepNumber("recovery")).toBeUndefined();
  });
});

describe("step-copy values", () => {
  it("turns a known field into a plain label and a dollar value", () => {
    const lines = presentStepValues({
      stepKey: "step_1",
      connector: "stripe",
      action: "subscriptions.update",
      diff: [
        { path: "items.data[0].price.id", before: "price_pro", after: "price_starter" },
        {
          path: "items.data[0].price.unit_amount",
          before: 9900,
          after: 2900,
        },
      ],
    });

    expect(lines).toEqual([
      expect.objectContaining({
        path: "items.data[0].price.id",
        label: "Price",
        before: "Pro plan",
        after: "Starter plan",
        known: true,
      }),
      expect.objectContaining({
        path: "items.data[0].price.unit_amount",
        label: "Monthly price",
        before: "$99.00",
        after: "$29.00",
        known: true,
      }),
    ]);
  });

  it("shows an unknown field with its raw path and raw values", () => {
    const lines = presentStepValues({
      stepKey: "step_1",
      connector: "stripe",
      action: "widgets.spin",
      diff: [{ path: "widgets[0].colour", before: "red", after: "blue" }],
    });

    expect(lines).toEqual([
      expect.objectContaining({
        path: "widgets[0].colour",
        label: "widgets[0].colour",
        before: "red",
        after: "blue",
        known: false,
      }),
    ]);
  });

  it("does not show the volatile updatedAt field", () => {
    const lines = presentStepValues({
      stepKey: "step_2",
      connector: "linear",
      action: "issues.update",
      diff: [
        { path: "stateId", before: "state_in_progress", after: "state_done" },
        {
          path: "updatedAt",
          before: "2026-12-15T09:00:00.000Z",
          after: "2026-12-15T09:05:00.000Z",
        },
      ],
    });

    expect(lines).toHaveLength(1);
    expect(lines[0]).toMatchObject({
      label: "Issue status",
      before: "In progress",
      after: "Done",
    });
  });

  it("prefers the read snapshot for the old value (F3)", () => {
    const lines = presentStepValues({
      stepKey: "step_3",
      connector: "stripe",
      action: "refunds.create",
      diff: [{ path: "charge.amount_refunded", before: 1234, after: 9900 }],
      readSnapshots: [
        {
          connector: "stripe",
          resourceType: "charge",
          resourceId: "ch_456",
          watchedFields: ["charge.amount_refunded"],
          watchedValuesJson: JSON.stringify({ "charge.amount_refunded": 0 }),
          fieldHash: "hash",
          capturedAt: 1_767_000_000_000,
        },
      ],
    });

    expect(lines[0]).toMatchObject({
      label: "Amount refunded",
      before: "$0.00",
      after: "$99.00",
    });
  });

  it("resolves {{step_3.id}} from the step result after a merge (F5)", () => {
    const emailStep = {
      stepKey: "step_4",
      connector: "email",
      action: "resend.emails.send",
      status: "STAGED" as const,
      diff: [
        {
          path: "body",
          before: "Your refund is on the way.",
          after: "Your refund of {{step_3.id}} is on the way.",
        },
      ],
    };
    const refundStep = {
      stepKey: "step_3",
      connector: "stripe",
      action: "refunds.create",
      status: "SUCCEEDED" as const,
      productionResourceId: "re_live_9918",
    };

    const beforeMerge = presentStepValues({
      ...emailStep,
      steps: [refundStep, emailStep],
    });
    expect(beforeMerge[0]?.after).toBe(
      "Your refund of re_live_9918 is on the way.",
    );

    const pending = presentStepValues({
      ...emailStep,
      steps: [{ ...refundStep, status: "STAGED", productionResourceId: undefined }, emailStep],
    });
    expect(pending[0]?.after).toBe(
      "Your refund of {{step_3.id}} is on the way.",
    );
  });
});

describe("step-copy cost", () => {
  it("prices a Hedra step in USD and labels it Simulated", () => {
    expect(estimateStepCost(hedraVideo)).toEqual({
      costUsd: 3,
      label: "Simulated",
    });
    expect(estimateStepCost(hedraAudio)).toEqual({
      costUsd: 0.02,
      label: "Simulated",
    });
  });

  it("updates the step and total cost when count or quality changes", () => {
    expect(summarizePlanCost([hedraVideo, hedraAudio])).toEqual({
      totalUsd: 3.02,
      label: "Simulated",
    });

    const edited: CostableStep = {
      ...hedraVideo,
      args: { ...videoArgs, count: 2 },
    };
    expect(estimateStepCost(edited)).toEqual({
      costUsd: 1.2,
      label: "Simulated",
    });
    expect(summarizePlanCost([edited, hedraAudio])).toEqual({
      totalUsd: 1.22,
      label: "Simulated",
    });

    const higherQuality: CostableStep = {
      ...hedraVideo,
      args: { ...videoArgs, quality: "standard" },
    };
    expect(summarizePlanCost([higherQuality, hedraAudio])).toEqual({
      totalUsd: 8.02,
      label: "Simulated",
    });
  });

  it("drops a left-out step from the total", () => {
    const leftOut: CostableStep = { ...hedraVideo, omitted: true };
    expect(summarizePlanCost([leftOut, hedraAudio])).toEqual({
      totalUsd: 0.02,
      label: "Simulated",
    });
  });

  it("does not charge a step that waits for a left-out step", () => {
    const leftOut: CostableStep = { ...hedraVideo, omitted: true };
    const waiting: CostableStep = {
      ...hedraAudio,
      dependsOnStepKeys: ["step_1"],
    };
    expect(blockedStepKeys([leftOut, waiting]).has("step_2")).toBe(true);
    expect(blockedDependencies([leftOut, waiting], "step_2")).toEqual([
      "step_1",
    ]);
    expect(summarizePlanCost([leftOut, waiting])).toEqual({
      totalUsd: 0,
      label: "Simulated",
    });
  });

  it("labels a live Hedra price source Hedra estimate", () => {
    const estimator = createStepPriceEstimator({
      source: "live",
      estimate: (request) => ({
        totalCostUsd: (request.count ?? 1) * 2.15,
      }),
    });
    expect(estimateStepCost(hedraVideo, estimator)).toEqual({
      costUsd: 10.75,
      label: "Hedra estimate",
    });
    expect(summarizePlanCost([hedraVideo], estimator)).toEqual({
      totalUsd: 10.75,
      label: "Hedra estimate",
    });
  });

  it("prices a Stripe refund from its amount when no stored estimate exists", () => {
    expect(
      estimateStepCost({
        stepKey: "step_3",
        connector: "stripe",
        action: "refunds.create",
        args: { amount: 9900 },
      }),
    ).toEqual({ costUsd: 3.17, label: "Simulated" });
  });
});

describe("step-copy dependencies (F4)", () => {
  const steps = [
    { stepKey: "step_1", orderIndex: 1, dependsOnStepKeys: [] },
    { stepKey: "step_2", orderIndex: 2, dependsOnStepKeys: ["step_1"] },
    { stepKey: "step_3", orderIndex: 3, dependsOnStepKeys: ["step_1"] },
    { stepKey: "step_4", orderIndex: 4, dependsOnStepKeys: ["step_3"] },
  ];

  it("lists the steps that wait for a step, leaves first", () => {
    expect(dependentStepKeys(steps, "step_1")).toEqual([
      "step_4",
      "step_3",
      "step_2",
    ]);
    expect(dependentStepKeys(steps, "step_3")).toEqual(["step_4"]);
    expect(dependentStepKeys(steps, "step_4")).toEqual([]);
  });

  it("orders the leave-out calls leaves first, the chosen step last", () => {
    expect(omitStepOrder(steps, "step_1")).toEqual([
      "step_4",
      "step_3",
      "step_2",
      "step_1",
    ]);
  });
});

describe("step-copy editing and recovery", () => {
  it("offers quality, count and prompt on a Hedra step", () => {
    expect(
      editableFieldsForStep({
        connector: "hedra",
        action: "hedra.video.generate",
        args: videoArgs,
      }),
    ).toEqual(["quality", "count", "prompt"]);
    expect(
      editableFieldsForStep({
        connector: "email",
        action: "resend.emails.send",
        args: { to: "maya@acme.co", subject: "Hi", body: "Hello" },
      }),
    ).toEqual(["to", "subject", "body"]);
    expect(
      editableFieldsForStep({
        connector: "stripe",
        action: "subscriptions.update",
        args: { subscription: "sub_acme_pro" },
      }),
    ).toEqual([]);
  });

  it("names the finished steps a recovery does not pay for again", () => {
    expect(
      describeRecoveryFinished([
        { stepKey: "step_1", status: "SUCCEEDED" },
        { stepKey: "step_2", status: "SUCCEEDED" },
        { stepKey: "step_3", status: "FAILED" },
        { stepKey: "step_4", status: "SKIPPED" },
      ]),
    ).toBe("Steps 1 and 2 are finished and will not be paid for again.");
    expect(
      describeRecoveryFinished([{ stepKey: "step_1", status: "SUCCEEDED" }]),
    ).toBe("Step 1 is finished and will not be paid for again.");
    expect(
      describeRecoveryFinished([{ stepKey: "step_1", status: "FAILED" }]),
    ).toBeNull();
  });
});
