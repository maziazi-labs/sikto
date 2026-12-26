import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Field } from "../components/Field";

describe("Field", () => {
  it("ties the label to the input and keeps a 44 px touch target", () => {
    render(<Field label="Amount refunded" defaultValue="198.00" />);

    const input = screen.getByLabelText("Amount refunded");
    expect(input).toHaveAttribute("id");
    expect(input).toHaveClass("min-h-11");
    expect(input).toHaveClass("focus-visible:outline-role-agent");
  });

  it("uses an explicit id and forwards input props", async () => {
    const user = userEvent.setup();
    const onChange = vi.fn();
    render(
      <Field
        id="refund-amount"
        label="Amount refunded"
        placeholder="0.00"
        onChange={onChange}
      />,
    );

    const input = screen.getByLabelText("Amount refunded");
    expect(input).toHaveAttribute("id", "refund-amount");
    expect(input).toHaveAttribute("placeholder", "0.00");

    await user.type(input, "12");
    expect(onChange).toHaveBeenCalled();
  });

  it("links the hint through aria-describedby", () => {
    render(<Field label="Wallet balance" hint="Simulated wallet" />);

    const input = screen.getByLabelText("Wallet balance");
    expect(input).not.toHaveAttribute("aria-invalid");
    expect(input).toHaveAccessibleDescription("Simulated wallet");
  });

  it("marks the input invalid and shows the error instead of the hint", () => {
    render(
      <Field
        label="Wallet balance"
        hint="Simulated wallet"
        error="Amount is required"
      />,
    );

    const input = screen.getByLabelText("Wallet balance");
    expect(input).toHaveAttribute("aria-invalid", "true");
    expect(input).toHaveAccessibleDescription("Amount is required");
    expect(screen.queryByText("Simulated wallet")).not.toBeInTheDocument();
    expect(screen.getByText("Amount is required")).toHaveClass(
      "text-role-permanent",
    );
    expect(input).toHaveClass("border-role-permanent");
  });

  it("keeps a caller-provided aria-describedby alongside the hint", () => {
    render(
      <>
        <span id="extra-help">Extra help</span>
        <Field
          label="Recipient"
          hint="Email address"
          aria-describedby="extra-help"
        />
      </>,
    );

    expect(screen.getByLabelText("Recipient")).toHaveAccessibleDescription(
      "Extra help Email address",
    );
  });
});
