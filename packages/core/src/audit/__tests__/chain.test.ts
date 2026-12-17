import { describe, expect, it } from "vitest";

import {
  AUDIT_GENESIS_HASH,
  appendAuditEntry,
  buildAuditEntry,
  computeAuditEntryHash,
  computePayloadHash,
  verifyAuditChain,
  type AuditEntry,
} from "../chain.js";

const PAYLOAD = { changeSetId: "cs_1", stepKey: "step_3", status: "SUCCEEDED" };

describe("audit ledger chain", () => {
  it("hashes the canonical payload", () => {
    expect(computePayloadHash(PAYLOAD)).toMatch(/^[0-9a-f]{64}$/);
    expect(computePayloadHash({ a: 1, b: 2 })).toBe(
      computePayloadHash({ b: 2, a: 1 }),
    );
  });

  it("computes a deterministic entry hash", () => {
    const hash = computeAuditEntryHash(
      AUDIT_GENESIS_HASH,
      "STEP_SUCCEEDED",
      "a".repeat(64),
      1_700_000_000_000,
    );
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(
      computeAuditEntryHash(
        AUDIT_GENESIS_HASH,
        "STEP_SUCCEEDED",
        "a".repeat(64),
        1_700_000_000_000,
      ),
    ).toBe(hash);
  });

  it("links every entry to its predecessor", () => {
    let entries: AuditEntry[] = [];
    entries = appendAuditEntry(entries, {
      eventType: "STEP_STAGED",
      payload: PAYLOAD,
      timestamp: 1,
    });
    entries = appendAuditEntry(entries, {
      eventType: "STEP_SUCCEEDED",
      payload: PAYLOAD,
      timestamp: 2,
    });

    expect(entries[0]?.prevEntryHash).toBe(AUDIT_GENESIS_HASH);
    expect(entries[1]?.prevEntryHash).toBe(entries[0]?.entryHash);
    expect(verifyAuditChain(entries)).toEqual({ valid: true });
  });

  it("detects a tampered payload hash", () => {
    const entry = buildAuditEntry({
      eventType: "STEP_SUCCEEDED",
      payload: PAYLOAD,
      timestamp: 1,
    });
    const tampered: AuditEntry = { ...entry, payloadHash: "b".repeat(64) };

    const result = verifyAuditChain([tampered]);
    expect(result.valid).toBe(false);
    expect(result.brokenAt).toBe(0);
  });

  it("detects a tampered entry hash", () => {
    const entry = buildAuditEntry({
      eventType: "STEP_SUCCEEDED",
      payload: PAYLOAD,
      timestamp: 1,
    });
    const tampered: AuditEntry = { ...entry, entryHash: "c".repeat(64) };

    const result = verifyAuditChain([tampered]);
    expect(result.valid).toBe(false);
    expect(result.brokenAt).toBe(0);
  });

  it("detects a broken link between two entries", () => {
    let entries: AuditEntry[] = [];
    entries = appendAuditEntry(entries, {
      eventType: "STEP_STAGED",
      payload: PAYLOAD,
      timestamp: 1,
    });
    entries = appendAuditEntry(entries, {
      eventType: "STEP_SUCCEEDED",
      payload: PAYLOAD,
      timestamp: 2,
    });

    const broken = [entries[0] as AuditEntry, { ...(entries[1] as AuditEntry), prevEntryHash: "d".repeat(64) }];
    const result = verifyAuditChain(broken);
    expect(result.valid).toBe(false);
    expect(result.brokenAt).toBe(1);
  });

  it("detects a tampered entry in the middle of a chain", () => {
    let entries: AuditEntry[] = [];
    for (let index = 0; index < 3; index += 1) {
      entries = appendAuditEntry(entries, {
        eventType: `STEP_${index}`,
        payload: { ...PAYLOAD, stepKey: `step_${index}` },
        timestamp: index,
      });
    }

    const tampered = entries.map((entry, index) =>
      index === 1 ? { ...entry, payloadHash: "e".repeat(64) } : entry,
    );
    const result = verifyAuditChain(tampered);
    expect(result.valid).toBe(false);
    expect(result.brokenAt).toBe(1);
  });

  it("normalizes an empty prevEntryHash to the genesis hash", () => {
    const entry = buildAuditEntry({
      prevEntryHash: "",
      eventType: "STEP_STAGED",
      payload: PAYLOAD,
      timestamp: 1,
    });

    expect(entry.prevEntryHash).toBe(AUDIT_GENESIS_HASH);
    expect(verifyAuditChain([entry])).toEqual({ valid: true });
  });

  it("accepts an empty chain", () => {
    expect(verifyAuditChain([])).toEqual({ valid: true });
  });
});
