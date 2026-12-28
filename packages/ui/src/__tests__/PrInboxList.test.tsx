import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { PrInboxList } from "../components/PrInboxList";
import type { PrInboxItem } from "../models";
import { SiktoTransportProvider } from "../transport";

const rows: PrInboxItem[] = [
  {
    changeSetId: "cs_open",
    title: "Downgrade Pro to Starter",
    kind: "NORMAL",
    status: "OPEN",
    revision: 1,
    planHash: "hash-open-0001",
    targetEnvironment: "production",
    agentId: "agent_mastra",
    highestTier: "REVERSIBLE",
    estimatedCostUsd: 0,
    createdAt: 1_767_000_000_000,
    stepCount: 2,
  },
  {
    changeSetId: "cs_conflict",
    title: "Refund ch_456",
    kind: "NORMAL",
    status: "CONFLICT",
    revision: 2,
    planHash: "hash-conflict-0002",
    targetEnvironment: "production",
    agentId: "agent_mastra",
    highestTier: "IRREVERSIBLE_OUTBOX",
    estimatedCostUsd: 0.3,
    createdAt: 1_767_000_100_000,
    stepCount: 4,
  },
  {
    changeSetId: "cs_recovery",
    title: "Recover refund dispatch",
    kind: "RECOVERY",
    status: "PARTIAL_FAILED",
    revision: 3,
    planHash: "hash-recovery-0003",
    targetEnvironment: "production",
    agentId: "agent_mastra",
    highestTier: "IRREVERSIBLE_OUTBOX",
    createdAt: 1_767_000_200_000,
    stepCount: 1,
  },
];

describe("PrInboxList", () => {
  it("shows only the title, status and step count when plain", () => {
    render(<PrInboxList plain items={rows} />);

    expect(screen.getByText("Refund ch_456")).toBeInTheDocument();
    expect(screen.getByText("CONFLICT")).toBeInTheDocument();
    expect(screen.getByText("4 steps")).toBeInTheDocument();
    expect(screen.queryByText("NORMAL")).toBeNull();
    expect(screen.queryByText("Tier 3")).toBeNull();
    expect(screen.queryByRole("button", { name: "All" })).toBeNull();
  });

  it("renders one row per Business PR", () => {
    render(<PrInboxList items={rows} />);

    expect(screen.getByText("Downgrade Pro to Starter")).toBeInTheDocument();
    expect(screen.getByText("Refund ch_456")).toBeInTheDocument();
    expect(screen.getByText("Recover refund dispatch")).toBeInTheDocument();
  });

  it("renders the status, flavour, revision, and cost badges", () => {
    const { container } = render(<PrInboxList items={rows} />);

    expect(container.querySelector('[data-status="OPEN"]')).toHaveTextContent("OPEN");
    expect(container.querySelector('[data-status="CONFLICT"]')).toHaveTextContent("CONFLICT");
    expect(container.querySelector('[data-status="PARTIAL_FAILED"]')).toHaveTextContent(
      "PARTIAL_FAILED",
    );
    expect(container.querySelector('[data-kind="RECOVERY"]')).toHaveTextContent("RECOVERY");
    expect(container.querySelector('[data-revision="2"]')).toHaveTextContent("v2");
    expect(screen.getByText("$0.30")).toBeInTheDocument();
  });

  it("filters the rows by status", async () => {
    const user = userEvent.setup();
    render(<PrInboxList items={rows} />);

    await user.click(screen.getByRole("button", { name: "Conflict" }));

    expect(screen.getByText("Refund ch_456")).toBeInTheDocument();
    expect(screen.queryByText("Downgrade Pro to Starter")).not.toBeInTheDocument();
  });

  it("reports the selected row to the reviewer", async () => {
    const user = userEvent.setup();
    const onSelect = vi.fn();
    render(<PrInboxList items={rows} onSelect={onSelect} />);

    await user.click(screen.getByText("Refund ch_456"));

    expect(onSelect).toHaveBeenCalledWith(expect.objectContaining({ changeSetId: "cs_conflict" }));
  });

  it("shows an empty state", () => {
    render(<PrInboxList items={[]} />);

    expect(screen.getByText(/No Business PRs/i)).toBeInTheDocument();
  });

  it("hides the empty message while loading and shows it once loading ends", () => {
    const { container, rerender } = render(<PrInboxList items={[]} loading />);

    expect(screen.queryByText(/No Business PRs/i)).not.toBeInTheDocument();
    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();

    rerender(<PrInboxList items={[]} loading={false} />);

    expect(container.querySelector('[aria-busy="true"]')).not.toBeInTheDocument();
    expect(screen.getByText(/No Business PRs/i)).toBeInTheDocument();
  });

  it("drops the loading skeleton once the caller supplies rows", async () => {
    const transport = { listChangeSets: () => new Promise<PrInboxItem[]>(() => {}) };
    const { rerender, container } = render(
      <SiktoTransportProvider transport={transport}>
        <PrInboxList items={undefined} />
      </SiktoTransportProvider>,
    );

    expect(container.querySelector('[aria-busy="true"]')).toBeInTheDocument();

    rerender(
      <SiktoTransportProvider transport={transport}>
        <PrInboxList items={rows} />
      </SiktoTransportProvider>,
    );

    expect(container.querySelector('[aria-busy="true"]')).not.toBeInTheDocument();
    expect(screen.getByText("Refund ch_456")).toBeInTheDocument();
  });

  it("drops the loading skeleton when the caller supplies an empty list", async () => {
    const transport = { listChangeSets: () => new Promise<PrInboxItem[]>(() => {}) };
    const { rerender, container } = render(
      <SiktoTransportProvider transport={transport}>
        <PrInboxList items={undefined} />
      </SiktoTransportProvider>,
    );

    rerender(
      <SiktoTransportProvider transport={transport}>
        <PrInboxList items={[]} />
      </SiktoTransportProvider>,
    );

    expect(container.querySelector('[aria-busy="true"]')).not.toBeInTheDocument();
    expect(screen.getByText(/No Business PRs/i)).toBeInTheDocument();
  });
});
