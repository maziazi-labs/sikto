import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { RecoveryPrBanner } from "../components/RecoveryPrBanner";

const ambiguousSteps = [
  {
    stepKey: "step_3",
    errorSummary: "504 Gateway Timeout while dispatching the refund",
    sentryIssueUrl: "https://sentry.io/organizations/sikto/issues/12345/",
  },
];

describe("RecoveryPrBanner", () => {
  it("links straight to the Sentry issue of the ambiguous step", () => {
    render(
      <RecoveryPrBanner
        changeSetId="cs_recovery"
        parentChangeSetId="cs_1"
        ambiguousSteps={ambiguousSteps}
      />,
    );

    const link = screen.getByRole("link", { name: /Sentry issue/i });
    expect(link).toHaveAttribute("href", "https://sentry.io/organizations/sikto/issues/12345/");
    expect(link).toHaveAttribute("target", "_blank");
  });

  it("renders the reconciliation decisions", async () => {
    const user = userEvent.setup();
    const onReconcile = vi.fn();
    render(
      <RecoveryPrBanner
        changeSetId="cs_recovery"
        ambiguousSteps={ambiguousSteps}
        onReconcile={onReconcile}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Run Reconcile Check" }));
    expect(onReconcile).toHaveBeenCalledWith("step_3", "RECONCILE_CHECK");

    await user.click(screen.getByRole("button", { name: "Confirm Already Applied" }));
    expect(onReconcile).toHaveBeenCalledWith("step_3", "CONFIRM_ALREADY_APPLIED");

    await user.click(screen.getByRole("button", { name: /Confirm Not Applied/i }));
    expect(onReconcile).toHaveBeenCalledWith("step_3", "CONFIRM_NOT_APPLIED");

    await user.click(screen.getByRole("button", { name: "Skip Step" }));
    expect(onReconcile).toHaveBeenCalledWith("step_3", "SKIP_STEP");
  });

  it("offers resume and revert actions", async () => {
    const user = userEvent.setup();
    const onResume = vi.fn();
    const onRevert = vi.fn();
    render(
      <RecoveryPrBanner
        changeSetId="cs_recovery"
        ambiguousSteps={ambiguousSteps}
        onResume={onResume}
        onRevert={onRevert}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Resume" }));
    expect(onResume).toHaveBeenCalled();

    await user.click(screen.getByRole("button", { name: "Revert PR" }));
    expect(onRevert).toHaveBeenCalled();
  });

  it("falls back to a Sentry issue URL built from the event id", () => {
    render(
      <RecoveryPrBanner
        changeSetId="cs_recovery"
        ambiguousSteps={[{ stepKey: "step_3", sentryEventId: "abc123" }]}
      />,
    );

    expect(screen.getByRole("link", { name: /Sentry issue/i })).toHaveAttribute(
      "href",
      "https://sentry.io/issues/abc123/",
    );
  });
});
