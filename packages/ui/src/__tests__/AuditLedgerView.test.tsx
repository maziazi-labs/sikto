import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { AuditLedgerView } from "../components/AuditLedgerView";
import type { AuditLedgerEntry } from "../models";

const entries: AuditLedgerEntry[] = [
  {
    eventType: "CHANGESET_CREATED",
    payloadHash: "payload-1",
    prevEntryHash: "00000000",
    entryHash: "entry-1",
    timestamp: 1_767_000_000_000,
    signatureVerified: true,
    actorId: "agent_mastra",
  },
  {
    eventType: "STEP_APPROVED",
    payloadHash: "payload-2",
    prevEntryHash: "entry-1",
    entryHash: "entry-2",
    timestamp: 1_767_000_060_000,
    signatureVerified: true,
    actorId: "approver_1",
  },
];

describe("AuditLedgerView", () => {
  it("renders every ledger entry", () => {
    render(<AuditLedgerView entries={entries} />);

    expect(screen.getByText("CHANGESET_CREATED")).toBeInTheDocument();
    expect(screen.getByText("STEP_APPROVED")).toBeInTheDocument();
    expect(screen.getByText("agent_mastra")).toBeInTheDocument();
  });

  it("verifies the hash chain of the entries", () => {
    const { container } = render(<AuditLedgerView entries={entries} />);

    expect(container.querySelector('[data-chain-verified="true"]')).toHaveTextContent(
      "Hash chain verified",
    );
  });

  it("detects a broken hash chain", () => {
    const broken: AuditLedgerEntry[] = [
      entries[0],
      { ...entries[1], prevEntryHash: "tampered" },
    ];

    const { container } = render(<AuditLedgerView entries={broken} />);

    expect(container.querySelector('[data-chain-verified="false"]')).toHaveTextContent(
      "Hash chain broken at entry 2",
    );
  });

  it("shows the Ed25519 verification badge", () => {
    const { container } = render(<AuditLedgerView entries={entries} />);

    expect(container.querySelectorAll('[data-verified="true"]')).toHaveLength(2);
  });

  it("renders an empty ledger", () => {
    render(<AuditLedgerView entries={[]} />);

    expect(screen.getByText(/No audit entry/i)).toBeInTheDocument();
  });
});
