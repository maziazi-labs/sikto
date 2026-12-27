import { describe, expect, it } from "vitest";

import {
  AMOUNT_FIELD,
  BALANCE_FIELD,
  STATUS_FIELD,
  differsFromAgent,
  initialDraft,
  parseUsd,
  toProductionValues,
} from "../production-form";

const baseline = { [STATUS_FIELD]: "succeeded", [AMOUNT_FIELD]: 0 };

describe("production form", () => {
  it("reads dollars and refuses anything that is not an amount", () => {
    expect(parseUsd("99")).toBe(99);
    expect(parseUsd(" $1.50 ")).toBe(1.5);
    expect(parseUsd("0.00")).toBe(0);
    for (const text of ["", "  ", "-1", "abc", "1.234", "1e3"]) {
      expect(parseUsd(text)).toBeNull();
    }
  });

  it("stores the refund in cents and the wallet in dollars", () => {
    const draft = { status: "refunded", amount: "19.99" };
    expect(toProductionValues(draft, AMOUNT_FIELD)).toEqual({
      [STATUS_FIELD]: "refunded",
      [AMOUNT_FIELD]: 1999,
    });
    expect(toProductionValues(draft, BALANCE_FIELD)).toEqual({
      [BALANCE_FIELD]: 19.99,
    });
    expect(toProductionValues({ status: "", amount: "" }, AMOUNT_FIELD)).toBeNull();
  });

  it("suggests the change until production has changed, then shows production", () => {
    expect(initialDraft({ fields: baseline, baseline })).toEqual({
      status: "refunded",
      amount: "99.00",
    });
    expect(
      initialDraft({ fields: { ...baseline, [AMOUNT_FIELD]: 500 }, baseline }),
    ).toEqual({ status: "succeeded", amount: "5.00" });
    expect(
      initialDraft({
        fields: { [BALANCE_FIELD]: 20 },
        baseline: { [BALANCE_FIELD]: 20 },
      }),
    ).toEqual({ status: "", amount: "1.50" });
  });

  it("knows when production matches what the agent saw", () => {
    expect(differsFromAgent({ [AMOUNT_FIELD]: 0 }, baseline)).toBe(false);
    expect(differsFromAgent({ [AMOUNT_FIELD]: 9900 }, baseline)).toBe(true);
  });
});
