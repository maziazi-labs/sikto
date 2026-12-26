import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { Button } from "../components/Button";

describe("Button", () => {
  it("renders a primary button by default", () => {
    render(<Button>Approve</Button>);

    const button = screen.getByRole("button", { name: "Approve" });
    expect(button).toHaveAttribute("data-variant", "primary");
    expect(button).toHaveAttribute("type", "button");
    expect(button).toHaveClass("min-h-11");
    expect(button).toHaveClass("focus-visible:outline-role-agent");
  });

  it("applies the three design variants", () => {
    render(
      <>
        <Button variant="primary">Primary</Button>
        <Button variant="secondary">Secondary</Button>
        <Button variant="danger">Danger</Button>
      </>,
    );

    expect(screen.getByRole("button", { name: "Primary" })).toHaveAttribute(
      "data-variant",
      "primary",
    );
    expect(screen.getByRole("button", { name: "Secondary" })).toHaveClass(
      "border-line-control",
    );
    expect(screen.getByRole("button", { name: "Danger" })).toHaveClass(
      "text-role-permanent",
    );
  });

  it("runs the click handler and merges a custom class name", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button onClick={onClick} className="w-full">
        Save
      </Button>,
    );

    const button = screen.getByRole("button", { name: "Save" });
    expect(button).toHaveClass("w-full");
    await user.click(button);
    expect(onClick).toHaveBeenCalledTimes(1);
  });

  it("does not run the click handler when disabled", async () => {
    const user = userEvent.setup();
    const onClick = vi.fn();
    render(
      <Button disabled onClick={onClick}>
        Merge
      </Button>,
    );

    await user.click(screen.getByRole("button", { name: "Merge" }));
    expect(onClick).not.toHaveBeenCalled();
  });

  it("honours an explicit type", () => {
    render(<Button type="submit">Send</Button>);

    expect(screen.getByRole("button", { name: "Send" })).toHaveAttribute(
      "type",
      "submit",
    );
  });

  it("accepts the design-system `kind` alias", () => {
    render(<Button kind="danger">Force apply</Button>);

    expect(screen.getByRole("button", { name: "Force apply" })).toHaveAttribute(
      "data-variant",
      "danger",
    );
  });
});
