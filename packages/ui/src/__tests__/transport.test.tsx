import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import {
  PrInboxList,
  SiktoTransportProvider,
  useOptionalSiktoTransport,
  useSiktoTransport,
} from "../index";
import type { PrInboxItem } from "../index";
import type { SiktoTransport } from "../transport";

const item: PrInboxItem = {
  changeSetId: "cs_1",
  title: "Refund double billing",
  kind: "NORMAL",
  status: "OPEN",
  revision: 1,
  planHash: "plan-hash-0001",
  targetEnvironment: "production",
  agentId: "agent_demo",
  highestTier: "IRREVERSIBLE_OUTBOX",
  estimatedCostUsd: 0.3,
  createdAt: 1_767_000_000_000,
  stepCount: 4,
};

describe("SiktoTransport context", () => {
  it("exposes the transport through the provider", () => {
    const transport: SiktoTransport = {
      listChangeSets: async () => [item],
    };

    function Probe() {
      const value = useSiktoTransport();
      return (
        <span data-testid="probe">
          {typeof value.listChangeSets === "function" ? "has-list" : "no-list"}
        </span>
      );
    }

    render(
      <SiktoTransportProvider transport={transport}>
        <Probe />
      </SiktoTransportProvider>,
    );

    expect(screen.getByTestId("probe")).toHaveTextContent("has-list");
  });

  it("throws when the provider is missing", () => {
    function Probe() {
      useSiktoTransport();
      return null;
    }

    expect(() => render(<Probe />)).toThrow(/SiktoTransportProvider/);
  });

  it("returns null from the optional hook without a provider", () => {
    function Probe() {
      const value = useOptionalSiktoTransport();
      return <span data-testid="probe">{value === null ? "none" : "some"}</span>;
    }

    render(<Probe />);
    expect(screen.getByTestId("probe")).toHaveTextContent("none");
  });

  it("loads the inbox rows through the transport when no items are passed", async () => {
    const transport: SiktoTransport = {
      listChangeSets: async () => [item],
    };

    render(
      <SiktoTransportProvider transport={transport}>
        <PrInboxList />
      </SiktoTransportProvider>,
    );

    expect(await screen.findByText("Refund double billing")).toBeInTheDocument();
  });
});
