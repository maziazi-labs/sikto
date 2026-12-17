import { describe, expect, it } from "vitest";

import {
  OmitIntegrityError,
  applyOmission,
  assertCanOmit,
  findOmissionConflicts,
  type OmittableStep,
} from "../omission.js";

const STEPS: OmittableStep[] = [
  { stepKey: "step_1", dependsOnStepKeys: [] },
  { stepKey: "step_2", dependsOnStepKeys: [] },
  { stepKey: "step_3", dependsOnStepKeys: [] },
  { stepKey: "step_4", dependsOnStepKeys: ["step_3"] },
];

describe("dag omit integrity", () => {
  it("rejects omitting a step that still has an active dependent", () => {
    expect(() => assertCanOmit(STEPS, "step_3")).toThrow(OmitIntegrityError);
    expect(findOmissionConflicts(STEPS, "step_3")).toEqual([
      { stepKey: "step_3", dependentStepKey: "step_4" },
    ]);
  });

  it("allows omitting a step without active dependents", () => {
    expect(() => assertCanOmit(STEPS, "step_1")).not.toThrow();
    expect(findOmissionConflicts(STEPS, "step_1")).toEqual([]);
  });

  it("allows omitting a step once every dependent is omitted too", () => {
    const omitted = applyOmission(STEPS, "step_4");
    expect(() => assertCanOmit(omitted, "step_3")).not.toThrow();
    expect(applyOmission(omitted, "step_3")[2].omitted).toBe(true);
  });

  it("does not treat an omitted dependent as a blocker", () => {
    const omitted = applyOmission(STEPS, "step_4");
    const result = applyOmission(omitted, "step_3");
    expect(result.find((s) => s.stepKey === "step_3")?.omitted).toBe(true);
    expect(result.find((s) => s.stepKey === "step_1")?.omitted).toBeUndefined();
  });
});
