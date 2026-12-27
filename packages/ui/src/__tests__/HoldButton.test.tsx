import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  HOLD_DURATION_MS,
  HoldButton,
  approveLabel,
  needsHoldToApprove,
} from "../components/HoldButton";
import type { DagStep } from "../models";

function makeStep(tier: DagStep["reversibilityTier"]): DagStep {
  return {
    stepKey: "step_1",
    orderIndex: 1,
    connector: "stripe",
    action: "refunds.create",
    reversibilityTier: tier,
    status: "STAGED",
    dependsOnStepKeys: [],
  };
}

describe("HoldButton", () => {
  beforeEach(() => {
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("does nothing when the hold is released early", () => {
    const onConfirm = vi.fn();
    render(<HoldButton onConfirm={onConfirm} />);
    const button = screen.getByRole("button", { name: "Hold to approve" });

    fireEvent.pointerDown(button, { button: 0 });
    expect(button).toHaveAttribute("data-state", "holding");
    act(() => {
      vi.advanceTimersByTime(HOLD_DURATION_MS - 1);
    });
    fireEvent.pointerUp(button);
    act(() => {
      vi.advanceTimersByTime(HOLD_DURATION_MS * 2);
    });

    expect(button).toHaveAttribute("data-state", "idle");
    expect(onConfirm).not.toHaveBeenCalled();
  });

  it("fires once after a full hold and not again on release", () => {
    const onConfirm = vi.fn();
    render(<HoldButton onConfirm={onConfirm} />);
    const button = screen.getByRole("button", { name: "Hold to approve" });

    fireEvent.pointerDown(button, { button: 0 });
    expect(button).toHaveTextContent("Keep holding");
    act(() => {
      vi.advanceTimersByTime(HOLD_DURATION_MS);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);

    fireEvent.pointerUp(button);
    act(() => {
      vi.advanceTimersByTime(HOLD_DURATION_MS * 2);
    });
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("fires once after two key presses", async () => {
    vi.useRealTimers();
    const user = userEvent.setup();
    const onConfirm = vi.fn();
    render(<HoldButton onConfirm={onConfirm} />);
    const button = screen.getByRole("button", { name: "Hold to approve" });
    button.focus();

    await user.keyboard("{Enter}");
    expect(onConfirm).not.toHaveBeenCalled();
    expect(button).toHaveTextContent("Press again to approve");

    await user.keyboard("{Enter}");
    expect(onConfirm).toHaveBeenCalledTimes(1);
  });

  it("only asks for a hold when a step cannot be undone", () => {
    expect(needsHoldToApprove([makeStep("REVERSIBLE")])).toBe(false);
    expect(needsHoldToApprove([makeStep("IRREVERSIBLE_OUTBOX")])).toBe(true);
  });
});

describe("approveLabel", () => {
  it("follows the PR status and the irreversible-step gate", () => {
    expect(approveLabel("OPEN", false)).toBe("Approve");
    expect(approveLabel("OPEN", true)).toBe("Hold to approve");
    expect(approveLabel("COMMITTING", true)).toBe("Merging…");
    expect(approveLabel("MERGED", true)).toBe("Merged");
  });
});
