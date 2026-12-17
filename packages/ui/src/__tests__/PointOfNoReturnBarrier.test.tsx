import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { PointOfNoReturnBarrier } from "../components/PointOfNoReturnBarrier";

const steps = [
  {
    stepKey: "step_1",
    title: "stripe.subscriptions.update",
    reversibilityTier: "REVERSIBLE" as const,
  },
  {
    stepKey: "step_2",
    title: "linear.issues.update",
    reversibilityTier: "REVERSIBLE" as const,
  },
  {
    stepKey: "step_3",
    title: "stripe.refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX" as const,
    costNote: "Refund fee 2.9% + $0.30 is not returned",
  },
];

describe("PointOfNoReturnBarrier", () => {
  it("separates reversible steps from the irreversible outbox", () => {
    render(<PointOfNoReturnBarrier steps={steps} />);

    expect(screen.getByTestId("point-of-no-return")).toBeInTheDocument();
    expect(screen.getByText(/Point of no return/i)).toBeInTheDocument();
    expect(screen.getByText(/^Reversible ·/)).toBeInTheDocument();
    expect(screen.getByText(/^Irreversible ·/)).toBeInTheDocument();
  });

  it("surfaces the lossy fee warning of irreversible steps", () => {
    render(<PointOfNoReturnBarrier steps={steps} />);

    expect(screen.getByText(/Refund fee 2.9% \+ \$0.30 is not returned/)).toBeInTheDocument();
    expect(screen.getByText(/cannot be undone/i)).toBeInTheDocument();
  });

  it("accepts a custom warning", () => {
    render(<PointOfNoReturnBarrier steps={steps} warning="Custom barrier warning" />);

    expect(screen.getByText("Custom barrier warning")).toBeInTheDocument();
  });

  it("renders every step of the plan", () => {
    render(<PointOfNoReturnBarrier steps={steps} />);

    expect(screen.getByText("step_1")).toBeInTheDocument();
    expect(screen.getByText("step_2")).toBeInTheDocument();
    expect(screen.getByText("step_3")).toBeInTheDocument();
  });
});
