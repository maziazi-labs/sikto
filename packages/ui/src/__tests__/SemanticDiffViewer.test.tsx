import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { SemanticDiffViewer } from "../components/SemanticDiffViewer";
import type { SemanticDiffEntry } from "../models";

const diff: SemanticDiffEntry[] = [
  {
    path: "amount_refunded",
    before: "$0.00",
    after: "Refund $99.00",
  },
  {
    path: "email.body",
    before: "Your refund is on the way.",
    after: "Your refund of {{step_3.id}} is on the way.",
  },
  {
    path: "note",
    after: "added by agent",
    kind: "added",
  },
];

describe("SemanticDiffViewer", () => {
  it("renders the old and the new value of every field", () => {
    render(<SemanticDiffViewer diff={diff} />);

    expect(screen.getByText("$0.00")).toBeInTheDocument();
    expect(screen.getByText("Refund $99.00")).toBeInTheDocument();
    expect(screen.getByText("amount_refunded")).toBeInTheDocument();
  });

  it("renders symbolic handle substitutions as chips", () => {
    const { container } = render(<SemanticDiffViewer diff={diff} />);

    const chip = container.querySelector('[data-substitution="step_3.id"]');
    expect(chip).not.toBeNull();
    expect(chip).toHaveTextContent("{{step_3.id}}");
  });

  it("shows the estimated cost", () => {
    render(<SemanticDiffViewer diff={diff} estimatedCostUsd={0.3} costNote="fees are lossy" />);

    expect(screen.getByText("$0.30")).toBeInTheDocument();
    expect(screen.getByText(/fees are lossy/)).toBeInTheDocument();
  });

  it("reports an empty diff", () => {
    render(<SemanticDiffViewer diff={[]} />);

    expect(screen.getByText(/No semantic difference/i)).toBeInTheDocument();
  });
});
