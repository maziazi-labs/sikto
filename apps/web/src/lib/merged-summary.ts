import type { DagStep } from "@sikto/ui";

/** What a merged pull request did, in one line. */
export function mergedSummary(
  steps: readonly DagStep[],
  alreadyRefunded: boolean,
): string {
  const ran = steps.filter((step) => step.status === "SUCCEEDED").length;
  const leftOut = steps.filter((step) => step.omitted).length;
  // Only true when someone else made the refund that this plan left out.
  const secondRefundAvoided =
    alreadyRefunded &&
    steps.some((step) => step.action === "refunds.create" && step.omitted);
  return [
    `${ran} ${ran === 1 ? "step" : "steps"} ran${leftOut > 0 ? `, ${leftOut} left out` : ""}.`,
    ...(secondRefundAvoided ? ["The customer was not refunded twice."] : []),
  ].join(" ");
}
