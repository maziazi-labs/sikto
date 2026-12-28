import type { DagStep } from "@sikto/ui";
import { describe, expect, it } from "vitest";

import { mergedSummary } from "../merged-summary";

const step = (action: string, status: string, omitted = false) =>
  ({ action, status, omitted }) as unknown as DagStep;

const refundLeftOut = [
  step("subscriptions.update", "SUCCEEDED"),
  step("issues.update", "SUCCEEDED"),
  step("refunds.create", "SKIPPED", true),
  step("resend.emails.send", "SKIPPED", true),
];

describe("mergedSummary", () => {
  it("says that a second refund was avoided when a teammate made the first", () => {
    expect(mergedSummary(refundLeftOut, true)).toBe(
      "2 steps ran, 2 left out. The customer was not refunded twice.",
    );
  });

  it("claims nothing about a refund that nobody made", () => {
    expect(mergedSummary(refundLeftOut, false)).toBe(
      "2 steps ran, 2 left out.",
    );
  });

  it("claims nothing about a refund that failed", () => {
    expect(mergedSummary([step("refunds.create", "FAILED")], true)).toBe(
      "0 steps ran.",
    );
  });

  it("does not claim it when this pull request made the refund", () => {
    expect(mergedSummary([step("refunds.create", "SUCCEEDED")], true)).toBe(
      "1 step ran.",
    );
  });
});
