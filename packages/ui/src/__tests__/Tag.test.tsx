import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { Tag } from "../components/Tag";
import type { TagTone } from "../components/Tag";

const TONES: TagTone[] = [
  "agent",
  "production",
  "permanent",
  "finished",
  "simulated",
];

describe("Tag", () => {
  it("renders the default label and tone for every design meaning", () => {
    render(
      <>
        <Tag tone="agent" />
        <Tag tone="production" />
        <Tag tone="permanent" />
        <Tag tone="finished" />
        <Tag tone="simulated" />
      </>,
    );

    expect(screen.getByText("Needs your review")).toHaveAttribute(
      "data-tone",
      "agent",
    );
    expect(screen.getByText("Production changed")).toHaveAttribute(
      "data-tone",
      "production",
    );
    expect(screen.getByText("Cannot be undone")).toHaveAttribute(
      "data-tone",
      "permanent",
    );
    expect(screen.getByText("Finished")).toHaveAttribute("data-tone", "finished");
    expect(screen.getByText("Simulated")).toHaveAttribute(
      "data-tone",
      "simulated",
    );
  });

  it("uses the role colours and the neutral ink for finished and simulated", () => {
    const { container } = render(
      <>
        {TONES.map((tone) => (
          <Tag key={tone} tone={tone} />
        ))}
      </>,
    );

    expect(container.querySelector('[data-tone="agent"]')).toHaveClass(
      "text-role-agent",
    );
    expect(container.querySelector('[data-tone="production"]')).toHaveClass(
      "text-role-production",
    );
    expect(container.querySelector('[data-tone="permanent"]')).toHaveClass(
      "text-role-permanent",
    );
    expect(container.querySelector('[data-tone="finished"]')).toHaveClass(
      "text-ink-primary",
    );
    const simulated = container.querySelector('[data-tone="simulated"]');
    expect(simulated).toHaveClass("text-ink-muted");
    expect(simulated).toHaveClass("border-dashed");
    expect(simulated).toHaveClass("border-line-control");
  });

  it("keeps text at the 14 px support size or larger", () => {
    const { container } = render(<Tag tone="agent" />);

    const tag = container.querySelector('[data-tone="agent"]');
    expect(tag).toHaveClass("text-support");
    expect(tag?.className).not.toMatch(/text-\[1[0-3]px\]/);
  });

  it("accepts custom children and a class name", () => {
    render(
      <Tag tone="finished" className="extra">
        Merged
      </Tag>,
    );

    const tag = screen.getByText("Merged");
    expect(tag).toHaveAttribute("data-tone", "finished");
    expect(tag).toHaveClass("extra");
  });

  it("accepts the design-system alias props", () => {
    const { container } = render(
      <>
        <Tag meaning="agent" />
        <Tag variant="production" />
      </>,
    );

    expect(container.querySelector('[data-tone="agent"]')).toBeInTheDocument();
    expect(
      container.querySelector('[data-tone="production"]'),
    ).toBeInTheDocument();
  });
});
