import { describe, expect, it } from "vitest";

import {
  DagCycleError,
  DagDependencyError,
  orderCommitDag,
  type DagStep,
} from "../kahn.js";

const DEMO_STEPS: DagStep[] = [
  {
    stepKey: "step_1",
    reversibilityTier: "REVERSIBLE",
    dependsOnStepKeys: [],
  },
  {
    stepKey: "step_2",
    reversibilityTier: "REVERSIBLE",
    dependsOnStepKeys: [],
  },
  {
    stepKey: "step_3",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    dependsOnStepKeys: [],
  },
  {
    stepKey: "step_4",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    dependsOnStepKeys: ["step_3"],
  },
];

describe("kahn topological ordering", () => {
  it("executes the reversible tier before the irreversible tier", () => {
    const result = orderCommitDag(DEMO_STEPS);
    expect(result.order).toEqual(["step_1", "step_2", "step_3", "step_4"]);
    expect(result.preBarrier).toEqual(["step_1", "step_2"]);
    expect(result.postBarrier).toEqual(["step_3", "step_4"]);
    expect(result.barrierStepKey).toBe("step_3");
    expect(result.barrierIndex).toBe(2);
    expect(result.highestTier).toBe("IRREVERSIBLE_OUTBOX");
  });

  it("keeps the original order of same-tier steps", () => {
    const result = orderCommitDag([
      { stepKey: "b", reversibilityTier: "REVERSIBLE" },
      { stepKey: "a", reversibilityTier: "REVERSIBLE" },
      { stepKey: "c", reversibilityTier: "NATIVE_DRAFT" },
    ]);
    expect(result.order).toEqual(["b", "a", "c"]);
  });

  it("respects the dependency order inside a tier", () => {
    const result = orderCommitDag([
      { stepKey: "second", reversibilityTier: "REVERSIBLE", dependsOnStepKeys: ["first"] },
      { stepKey: "first", reversibilityTier: "REVERSIBLE" },
    ]);
    expect(result.order).toEqual(["first", "second"]);
  });

  it("demotes a tier 1 step that depends on a tier 3 ancestor below the barrier", () => {
    const result = orderCommitDag([
      { stepKey: "step_1", reversibilityTier: "REVERSIBLE" },
      { stepKey: "step_3", reversibilityTier: "IRREVERSIBLE_OUTBOX" },
      {
        stepKey: "step_5",
        reversibilityTier: "REVERSIBLE",
        dependsOnStepKeys: ["step_3"],
      },
    ]);

    expect(result.order).toEqual(["step_1", "step_3", "step_5"]);
    expect(result.postBarrierFollowup).toEqual(["step_5"]);
    expect(result.postBarrier).toEqual(["step_3", "step_5"]);
    expect(result.preBarrier).toEqual(["step_1"]);
    expect(result.groups).toEqual([
      { group: "PRE_BARRIER", stepKeys: ["step_1"] },
      { group: "POST_BARRIER", stepKeys: ["step_3"] },
      { group: "POST_BARRIER_FOLLOWUP", stepKeys: ["step_5"] },
    ]);
  });

  it("detects a transitive tier 3 ancestor", () => {
    const result = orderCommitDag([
      { stepKey: "t3", reversibilityTier: "IRREVERSIBLE_OUTBOX" },
      { stepKey: "middle", reversibilityTier: "NATIVE_DRAFT", dependsOnStepKeys: ["t3"] },
      { stepKey: "late", reversibilityTier: "REVERSIBLE", dependsOnStepKeys: ["middle"] },
    ]);
    expect(result.postBarrierFollowup).toEqual(["late"]);
  });

  it("removes omitted steps from the plan", () => {
    const result = orderCommitDag([
      { stepKey: "step_1", reversibilityTier: "REVERSIBLE" },
      { stepKey: "step_2", reversibilityTier: "REVERSIBLE", omitted: true },
      { stepKey: "step_3", reversibilityTier: "IRREVERSIBLE_OUTBOX" },
    ]);
    expect(result.order).toEqual(["step_1", "step_3"]);
  });

  it("drops dependencies on omitted steps", () => {
    const result = orderCommitDag([
      { stepKey: "step_1", reversibilityTier: "REVERSIBLE", omitted: true },
      {
        stepKey: "step_2",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        dependsOnStepKeys: ["step_1"],
      },
    ]);
    expect(result.order).toEqual(["step_2"]);
  });

  it("rejects a cyclic plan deterministically", () => {
    const cyclic: DagStep[] = [
      { stepKey: "a", reversibilityTier: "REVERSIBLE", dependsOnStepKeys: ["b"] },
      { stepKey: "b", reversibilityTier: "REVERSIBLE", dependsOnStepKeys: ["a"] },
    ];
    expect(() => orderCommitDag(cyclic)).toThrow(DagCycleError);
    expect(() => orderCommitDag(cyclic)).toThrow(/Cyclic dependency detected/);
  });

  it("rejects a dependency on an unknown step", () => {
    expect(() =>
      orderCommitDag([
        {
          stepKey: "a",
          reversibilityTier: "REVERSIBLE",
          dependsOnStepKeys: ["ghost"],
        },
      ]),
    ).toThrow(DagDependencyError);
  });

  it("rejects duplicate step keys", () => {
    expect(() =>
      orderCommitDag([
        { stepKey: "a", reversibilityTier: "REVERSIBLE" },
        { stepKey: "a", reversibilityTier: "REVERSIBLE" },
      ]),
    ).toThrow(DagDependencyError);
  });
});
