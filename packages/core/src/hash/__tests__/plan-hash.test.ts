import { describe, expect, it } from "vitest";

import {
  buildPlanHashPayload,
  canonicalizePlan,
  computePlanHash,
  type PlanHashInput,
} from "../plan-hash.js";
import { StrictJsonError, assertStrictJson } from "../strict-json.js";

const BASE_PLAN: PlanHashInput = {
  orgId: "org_1",
  changeSetId: "cs_1",
  revision: 1,
  targetEnvironment: "sandbox",
  steps: [
    {
      stepKey: "step_1",
      connector: "stripe",
      manifestVersion: "1.0.0",
      action: "subscriptions.update",
      args: { proration_behavior: "none", price: "price_123" },
      dependsOnStepKeys: [],
      reversibilityTier: "REVERSIBLE",
    },
    {
      stepKey: "step_3",
      connector: "stripe",
      manifestVersion: "1.0.0",
      action: "refunds.create",
      args: { charge: "ch_456", amount: 9900 },
      dependsOnStepKeys: [],
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
    },
  ],
  preconditions: [
    {
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["status", "amount_refunded"],
      watchedValues: { status: "paid", amount_refunded: 0 },
    },
  ],
};

describe("canonical plan hash", () => {
  it("is a lower-case hex sha-256", () => {
    const hash = computePlanHash(BASE_PLAN);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
  });

  it("is identical for equivalent payloads with a different key order", () => {
    const reordered = {
      ...BASE_PLAN,
      steps: BASE_PLAN.steps.map((step) => ({
        reversibilityTier: step.reversibilityTier,
        dependsOnStepKeys: step.dependsOnStepKeys,
        args: step.args,
        action: step.action,
        manifestVersion: step.manifestVersion,
        connector: step.connector,
        stepKey: step.stepKey,
      })),
    };
    expect(computePlanHash(reordered)).toBe(computePlanHash(BASE_PLAN));
  });

  it("is stable across repeated computations", () => {
    expect(computePlanHash(BASE_PLAN)).toBe(computePlanHash(BASE_PLAN));
  });

  it("changes when the revision is bumped (v1 -> v2)", () => {
    const v1 = computePlanHash(BASE_PLAN);
    const v2 = computePlanHash({ ...BASE_PLAN, revision: 2 });
    expect(v2).not.toBe(v1);
  });

  it("changes when a single character of an argument changes", () => {
    const mutated = computePlanHash({
      ...BASE_PLAN,
      steps: [
        {
          ...BASE_PLAN.steps[0]!,
          args: { proration_behavior: "none", price: "price_124" },
        },
        BASE_PLAN.steps[1]!,
      ],
    });
    expect(mutated).not.toBe(computePlanHash(BASE_PLAN));
  });

  it("is insensitive to the order of the dependency set", () => {
    const withDeps = computePlanHash({
      ...BASE_PLAN,
      steps: [
        { ...BASE_PLAN.steps[0]!, dependsOnStepKeys: ["step_2", "step_1"] },
        { ...BASE_PLAN.steps[1]!, stepKey: "step_1", dependsOnStepKeys: [] },
      ],
    });
    const withDepsSorted = computePlanHash({
      ...BASE_PLAN,
      steps: [
        { ...BASE_PLAN.steps[0]!, dependsOnStepKeys: ["step_1", "step_2"] },
        { ...BASE_PLAN.steps[1]!, stepKey: "step_1", dependsOnStepKeys: [] },
      ],
    });
    expect(withDeps).toBe(withDepsSorted);
  });

  it("canonicalizes with RFC 8785 (sorted keys, no whitespace)", () => {
    const canonical = canonicalizePlan(BASE_PLAN);
    expect(canonical.startsWith('{"changeSetId":"cs_1"')).toBe(true);
    expect(canonical).not.toContain(" ");
  });

  it("exposes the exact hashed payload", () => {
    const payload = buildPlanHashPayload(BASE_PLAN);
    expect(payload).toMatchObject({
      orgId: "org_1",
      changeSetId: "cs_1",
      revision: 1,
      targetEnvironment: "sandbox",
    });
    expect((payload.steps as Record<string, unknown>[])[0]).toMatchObject({
      stepKey: "step_1",
      connector: "stripe",
      manifestVersion: "1.0.0",
      action: "subscriptions.update",
      reversibilityTier: "REVERSIBLE",
    });
  });
});

describe("strict json validation", () => {
  it("rejects undefined", () => {
    expect(() => assertStrictJson({ a: undefined })).toThrow(StrictJsonError);
    expect(() => assertStrictJson([1, undefined])).toThrow(StrictJsonError);
  });

  it("rejects NaN and Infinity", () => {
    expect(() => assertStrictJson({ a: Number.NaN })).toThrow(/NaN/);
    expect(() => assertStrictJson({ a: Number.POSITIVE_INFINITY })).toThrow(
      /Infinity/,
    );
  });

  it("rejects Date objects", () => {
    expect(() => assertStrictJson({ at: new Date() })).toThrow(/Date objects/);
    expect(() =>
      assertStrictJson({ at: new Date().toISOString() }),
    ).not.toThrow();
  });

  it("rejects functions, symbols and bigints", () => {
    expect(() => assertStrictJson({ a: () => 1 })).toThrow(StrictJsonError);
    expect(() => assertStrictJson({ a: Symbol("x") })).toThrow(StrictJsonError);
    expect(() => assertStrictJson({ a: 1n })).toThrow(StrictJsonError);
  });

  it("requires monetary amounts to be integer cents", () => {
    expect(() => assertStrictJson({ amount: 9900 })).not.toThrow();
    expect(() => assertStrictJson({ amount: 99.5 })).toThrow(/integer cents/);
    expect(() => assertStrictJson({ amount: "99.00" })).toThrow(/integer cents/);
    expect(() =>
      assertStrictJson({ nested: { amount_refunded: 12.5 } }),
    ).toThrow(/integer cents/);
  });

  it("allows additional money fields to be declared", () => {
    expect(() =>
      assertStrictJson({ fee: 1.5 }, { moneyCentsFields: ["fee"] }),
    ).toThrow(/integer cents/);
  });

  it("propagates the validation error through the plan hash", () => {
    expect(() =>
      computePlanHash({
        ...BASE_PLAN,
        steps: [
          {
            ...BASE_PLAN.steps[0]!,
            args: { amount: 99.5 },
          },
          BASE_PLAN.steps[1]!,
        ],
      }),
    ).toThrow(StrictJsonError);
  });
});

describe("plan hash hardening", () => {
  it("hashes equivalent dependency sets identically", () => {
    const duplicated = computePlanHash({
      ...BASE_PLAN,
      steps: [
        { ...BASE_PLAN.steps[0]!, dependsOnStepKeys: ["step_2", "step_2"] },
        { ...BASE_PLAN.steps[1]!, stepKey: "step_2", dependsOnStepKeys: [] },
      ],
    });
    const single = computePlanHash({
      ...BASE_PLAN,
      steps: [
        { ...BASE_PLAN.steps[0]!, dependsOnStepKeys: ["step_2"] },
        { ...BASE_PLAN.steps[1]!, stepKey: "step_2", dependsOnStepKeys: [] },
      ],
    });
    expect(duplicated).toBe(single);
  });

  it("rejects a circular payload", () => {
    const circular: Record<string, unknown> = { a: 1 };
    circular.self = circular;
    expect(() => assertStrictJson(circular)).toThrow(/circular reference/);
  });

  it("rejects a sparse array", () => {
    const sparse = new Array(3);
    sparse[0] = 1;
    expect(() => assertStrictJson(sparse)).toThrow(/sparse arrays/);
  });

  it("rejects an unknown target environment", () => {
    expect(() =>
      computePlanHash({ ...BASE_PLAN, targetEnvironment: "prod" }),
    ).toThrow(/unknown target environment/);
  });

  it("rejects an unknown reversibility tier", () => {
    expect(() =>
      computePlanHash({
        ...BASE_PLAN,
        steps: [
          { ...BASE_PLAN.steps[0]!, reversibilityTier: "IRREVERSIBLE" as never },
          BASE_PLAN.steps[1]!,
        ],
      }),
    ).toThrow(/unknown reversibility tier/);
  });
});
