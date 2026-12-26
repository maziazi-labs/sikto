import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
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

const walletRows: ConflictRow[] = [
  {
    field: "wallet.balanceUsd",
    snapshotAgentValue: "20",
    productionValue: "1.5",
    agentPlanValue: "3.32",
    drifted: true,
  },
];

function ModalWithOpener({ rows: modalRows = rows }: { rows?: ConflictRow[] }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open conflict
      </button>
      <ThreeWayConflictModal
        open={open}
        changeSetId="cs_1"
        stepKey="step_3"
        connector="stripe"
        rows={modalRows}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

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
    expect(screen.getByText("When the agent looked")).toBeInTheDocument();
    expect(screen.getByText("Production now")).toBeInTheDocument();
    expect(screen.getByText("The agent wants")).toBeInTheDocument();
    expect(screen.getByText("$0.00")).toBeInTheDocument();
    expect(screen.getByText("$99.00")).toBeInTheDocument();
    expect(screen.getByText("Refund $99.00")).toBeInTheDocument();
  });

  it("marks the drifted production value", () => {
    render(
      <ThreeWayConflictModal open changeSetId="cs_1" stepKey="step_3" rows={rows} />,
    );

    expect(screen.getByText("Production changed")).toBeInTheDocument();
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

    expect(screen.getByRole("button", { name: "Force Apply" })).toBeDisabled();
    expect(onResolve).not.toHaveBeenCalledWith("FORCE_APPLY");
  });

  it("keeps force apply disabled for non-admin reviewers", () => {
    render(
      <ThreeWayConflictModal open changeSetId="cs_1" stepKey="step_3" rows={rows} />,
    );

    expect(screen.getByRole("button", { name: /Force Apply/i })).toBeDisabled();
  });

  it("explains a wallet conflict and shows money as money", () => {
    render(
      <ThreeWayConflictModal
        open
        changeSetId="cs_1"
        stepKey="step_3"
        connector="hedra"
        resourceLabel="hedra / wallet / hedra_wallet"
        rows={walletRows}
        canForceApply
      />,
    );

    expect(screen.getByText("The Hedra wallet changed")).toBeInTheDocument();
    expect(screen.getByText("$20.00")).toBeInTheDocument();
    expect(screen.getByText("$1.50")).toBeInTheDocument();
    expect(screen.getByText("$3.32")).toBeInTheDocument();
    expect(
      screen.getByText(
        "This demo keeps it off, because the wallet cannot pay for every job.",
      ),
    ).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Force Apply" })).toBeDisabled();
  });

  it("hides rows with a (hash mismatch) value", () => {
    render(
      <ThreeWayConflictModal
        open
        changeSetId="cs_1"
        stepKey="step_3"
        rows={[
          {
            field: "status",
            snapshotAgentValue: "succeeded",
            productionValue: "refunded",
            agentPlanValue: "succeeded",
          },
          {
            field: "amount_refunded",
            snapshotAgentValue: "0",
            productionValue: "(hash mismatch)",
            agentPlanValue: "9900",
          },
        ]}
      />,
    );

    expect(screen.queryByText("(hash mismatch)")).not.toBeInTheDocument();
    expect(screen.queryByText("amount_refunded")).not.toBeInTheDocument();
    expect(screen.getByText(/status/)).toBeInTheDocument();
  });

  it("moves initial focus into the dialog", async () => {
    const user = userEvent.setup();
    render(<ModalWithOpener />);

    await user.click(screen.getByRole("button", { name: "Open conflict" }));
    expect(screen.getByRole("dialog").contains(document.activeElement)).toBe(true);
  });

  it("keeps focus inside the dialog", async () => {
    const user = userEvent.setup();
    render(<ModalWithOpener />);

    await user.click(screen.getByRole("button", { name: "Open conflict" }));
    const dialog = screen.getByRole("dialog");
    for (let i = 0; i < 10; i += 1) {
      await user.tab();
      expect(dialog.contains(document.activeElement)).toBe(true);
    }
  });

  it("closes on Escape and returns focus to the opener", async () => {
    const user = userEvent.setup();
    render(<ModalWithOpener />);

    const opener = screen.getByRole("button", { name: "Open conflict" });
    await user.click(opener);
    expect(screen.getByRole("dialog")).toBeInTheDocument();

    await user.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
    expect(opener).toHaveFocus();
  });
});
