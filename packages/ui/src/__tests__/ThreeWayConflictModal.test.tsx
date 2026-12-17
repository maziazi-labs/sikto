import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { ThreeWayConflictModal } from "../components/ThreeWayConflictModal";
import type { ConflictRow } from "../models";

const rows: ConflictRow[] = [
  {
    field: "amount_refunded",
    snapshotAgentValue: "$0.00",
    productionValue: "$99.00",
    agentPlanValue: "Refund $99.00",
    drifted: true,
  },
];

describe("ThreeWayConflictModal", () => {
  it("renders nothing when closed", () => {
    const { container } = render(
      <ThreeWayConflictModal
        open={false}
        changeSetId="cs_1"
        stepKey="step_3"
        rows={rows}
      />,
    );

    expect(container).toBeEmptyDOMElement();
  });

  it("renders the three comparison columns", () => {
    render(
      <ThreeWayConflictModal
        open
        changeSetId="cs_1"
        stepKey="step_3"
        connector="stripe"
        resourceLabel="stripe.charge ch_456"
        rows={rows}
      />,
    );

    expect(screen.getByRole("dialog")).toBeInTheDocument();
    expect(screen.getByText("Snapshot saat Agent Run")).toBeInTheDocument();
    expect(screen.getByText("Produksi Saat Ini")).toBeInTheDocument();
    expect(screen.getByText("Rencana Agent")).toBeInTheDocument();
    expect(screen.getByText("$0.00")).toBeInTheDocument();
    expect(screen.getByText("$99.00")).toBeInTheDocument();
    expect(screen.getByText("Refund $99.00")).toBeInTheDocument();
  });

  it("marks the drifted production value", () => {
    render(
      <ThreeWayConflictModal open changeSetId="cs_1" stepKey="step_3" rows={rows} />,
    );

    expect(screen.getByText("berubah")).toBeInTheDocument();
  });

  it("offers the three reviewer resolutions", async () => {
    const user = userEvent.setup();
    const onResolve = vi.fn();
    render(
      <ThreeWayConflictModal
        open
        changeSetId="cs_1"
        stepKey="step_3"
        rows={rows}
        canForceApply
        onResolve={onResolve}
      />,
    );

    await user.click(screen.getByRole("button", { name: "Drop Step" }));
    expect(onResolve).toHaveBeenCalledWith("DROP_STEP");

    await user.click(screen.getByRole("button", { name: "Re-run Agent" }));
    expect(onResolve).toHaveBeenCalledWith("RERUN_AGENT");

    await user.click(screen.getByRole("button", { name: /Force Apply/i }));
    expect(onResolve).toHaveBeenCalledWith("FORCE_APPLY");
  });

  it("keeps force apply disabled for non-admin reviewers", () => {
    render(
      <ThreeWayConflictModal open changeSetId="cs_1" stepKey="step_3" rows={rows} />,
    );

    expect(screen.getByRole("button", { name: /Force Apply/i })).toBeDisabled();
  });
});
