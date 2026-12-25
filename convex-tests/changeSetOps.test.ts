import { describe, expect, it } from "vitest";
import {
  DagCycleError,
  OmitIntegrityError,
  computePlanHash,
  computeWatchedFieldHash,
} from "@sikto/core";

import {
  assertCanOmit,
  buildReadSnapshot,
  computeChangeSetPlan,
  parseJsonField,
  type ChangeSetPlanInput,
} from "../convex/lib/changeSetOps.js";

const STEPS: ChangeSetPlanInput["steps"] = [
  {
    stepKey: "step_1",
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "subscriptions.update",
    reversibilityTier: "REVERSIBLE",
    argsJson: JSON.stringify({ proration_behavior: "none", price: "price_29" }),
    dependsOnStepKeys: [],
    omitted: false,
  },
  {
    stepKey: "step_3",
    connector: "stripe",
    manifestVersion: "1.0.0",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    argsJson: JSON.stringify({ charge: "ch_456", amount: 9900 }),
    dependsOnStepKeys: [],
    omitted: false,
  },
  {
    stepKey: "step_4",
    connector: "email",
    manifestVersion: "1.0.0",
    action: "resend.emails.send",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    argsJson: JSON.stringify({
      to: "maya@acme.co",
      body: "Refund staged://stripe/refund/01J",
    }),
    dependsOnStepKeys: ["step_3"],
    omitted: false,
  },
];

const BASE_PLAN: ChangeSetPlanInput = {
  orgId: "demo-org",
  changeSetId: "cs_1",
  revision: 1,
  targetEnvironment: "sandbox",
  steps: STEPS,
  snapshots: [
    {
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["status", "amount_refunded"],
      watchedValuesJson: JSON.stringify({ status: "paid", amount_refunded: 0 }),
      fieldHash: "hash_1",
    },
  ],
};

describe("buildReadSnapshot", () => {
  const record = {
    id: "ch_456",
    status: "paid",
    amount_refunded: 0,
    etag: "etag-1",
    updatedAt: "2026-12-17T00:00:00Z",
  };

  it("persists watched values and the core field hash", () => {
    const snapshot = buildReadSnapshot(record, ["status", "amount_refunded"]);
    expect(JSON.parse(snapshot.watchedValuesJson)).toEqual({
      status: "paid",
      amount_refunded: 0,
    });
    expect(snapshot.fieldHash).toBe(
      computeWatchedFieldHash(record, ["status", "amount_refunded"]),
    );
    expect(snapshot.fieldHash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("ignores volatile unwatched fields and detects watched drift", () => {
    const base = buildReadSnapshot(record, ["status", "amount_refunded"]);
    const etagChanged = buildReadSnapshot(
      { ...record, etag: "etag-2", updatedAt: "later" },
      ["status", "amount_refunded"],
    );
    expect(etagChanged.fieldHash).toBe(base.fieldHash);

    const drifted = buildReadSnapshot(
      { ...record, amount_refunded: 9900 },
      ["status", "amount_refunded"],
    );
    expect(drifted.fieldHash).not.toBe(base.fieldHash);
  });
});

describe("computeChangeSetPlan", () => {
  it("uses the Kahn order and canonical @sikto/core plan hash", () => {
    const result = computeChangeSetPlan(BASE_PLAN);
    expect(result.orderedStepKeys).toEqual(["step_1", "step_3", "step_4"]);
    expect(result.highestTier).toBe("IRREVERSIBLE_OUTBOX");

    const expected = computePlanHash({
      orgId: BASE_PLAN.orgId,
      changeSetId: BASE_PLAN.changeSetId,
      revision: BASE_PLAN.revision,
      targetEnvironment: BASE_PLAN.targetEnvironment,
      steps: STEPS.map((step) => ({
        stepKey: step.stepKey,
        connector: step.connector,
        manifestVersion: step.manifestVersion,
        action: step.action,
        args: JSON.parse(step.argsJson),
        dependsOnStepKeys: step.dependsOnStepKeys,
        reversibilityTier: step.reversibilityTier,
      })),
      preconditions: [
        {
          connector: "stripe",
          resourceType: "charge",
          resourceId: "ch_456",
          watchedFields: ["amount_refunded", "status"],
          watchedValues: { status: "paid", amount_refunded: 0 },
          fieldHash: "hash_1",
        },
      ],
    });
    expect(result.planHash).toBe(expected);
  });

  it("changes the plan hash when an argument or the revision changes", () => {
    const v1 = computeChangeSetPlan(BASE_PLAN);
    const edited = computeChangeSetPlan({
      ...BASE_PLAN,
      steps: STEPS.map((step) =>
        step.stepKey === "step_4"
          ? { ...step, argsJson: JSON.stringify({ to: "maya@acme.co", body: "Refund fixed" }) }
          : step,
      ),
    });
    expect(edited.planHash).not.toBe(v1.planHash);

    const v2 = computeChangeSetPlan({ ...BASE_PLAN, revision: 2 });
    expect(v2.planHash).not.toBe(v1.planHash);
  });

  it("excludes omitted steps from the canonical plan and recomputes highestTier", () => {
    const omitted = computeChangeSetPlan({
      ...BASE_PLAN,
      steps: STEPS.map((step) =>
        step.stepKey === "step_3" || step.stepKey === "step_4"
          ? { ...step, omitted: true }
          : step,
      ),
    });
    expect(omitted.orderedStepKeys).toEqual(["step_1"]);
    expect(omitted.highestTier).toBe("REVERSIBLE");
    expect(omitted.planHash).not.toBe(computeChangeSetPlan(BASE_PLAN).planHash);
  });

  it("rejects cyclic DAGs", () => {
    expect(() =>
      computeChangeSetPlan({
        ...BASE_PLAN,
        steps: [
          STEPS[0],
          { ...STEPS[1], dependsOnStepKeys: ["step_4"] },
          STEPS[2],
        ],
      }),
    ).toThrow(DagCycleError);
  });
});

describe("omit integrity", () => {
  it("blocks omitting a step with an active downstream dependent", () => {
    expect(() => assertCanOmit(STEPS, "step_3")).toThrow(OmitIntegrityError);
    expect(() => assertCanOmit(STEPS, "step_1")).not.toThrow();
  });

  it("allows omitting a dependency once its dependents are omitted", () => {
    const steps = STEPS.map((step) =>
      step.stepKey === "step_4" ? { ...step, omitted: true } : step,
    );
    expect(() => assertCanOmit(steps, "step_3")).not.toThrow();
  });
});

describe("parseJsonField", () => {
  it("throws a descriptive error for invalid JSON", () => {
    expect(() => parseJsonField("{not json", "argsJson")).toThrow(
      /Invalid argsJson/,
    );
    expect(parseJsonField('{"ok":true}', "argsJson")).toEqual({ ok: true });
  });
});
