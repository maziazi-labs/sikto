import { describe, expect, it } from "vitest";

import {
  computeWatchedFieldHash,
  computeWatchedValues,
  readWatchedField,
  splitFieldPath,
} from "../field-hash.js";
import { buildThreeWayDiff } from "../three-way-diff.js";

const CHARGE = {
  id: "ch_456",
  status: "paid",
  amount_refunded: 0,
  items: { data: [{ price: { id: "price_1" } }] },
  etag: "etag-1",
  updatedAt: "2026-01-01T00:00:00Z",
};

describe("watched field hashing", () => {
  it("splits dotted paths with array indices", () => {
    expect(splitFieldPath("items.data[0].price.id")).toEqual([
      "items",
      "data",
      "0",
      "price",
      "id",
    ]);
  });

  it("reads nested fields", () => {
    expect(readWatchedField(CHARGE, "amount_refunded")).toBe(0);
    expect(readWatchedField(CHARGE, "items.data[0].price.id")).toBe("price_1");
    expect(readWatchedField(CHARGE, "missing")).toBeUndefined();
  });

  it("extracts only the watched fields", () => {
    expect(
      computeWatchedValues(CHARGE, ["status", "amount_refunded"]),
    ).toEqual({ status: "paid", amount_refunded: 0 });
  });

  it("ignores volatile fields that are not watched", () => {
    const before = computeWatchedFieldHash(CHARGE, ["status", "amount_refunded"]);
    const after = computeWatchedFieldHash(
      { ...CHARGE, etag: "etag-2", updatedAt: "2026-02-02T00:00:00Z" },
      ["status", "amount_refunded"],
    );
    expect(after).toBe(before);
  });

  it("changes when a watched field changes", () => {
    const before = computeWatchedFieldHash(CHARGE, ["status", "amount_refunded"]);
    const after = computeWatchedFieldHash(
      { ...CHARGE, amount_refunded: 9900 },
      ["status", "amount_refunded"],
    );
    expect(after).not.toBe(before);
  });

  it("is independent of the order of the watched fields", () => {
    expect(
      computeWatchedFieldHash(CHARGE, ["status", "amount_refunded"]),
    ).toBe(computeWatchedFieldHash(CHARGE, ["amount_refunded", "status"]));
  });

  it("is a lower-case hex sha-256", () => {
    expect(computeWatchedFieldHash(CHARGE, ["status"])).toMatch(/^[0-9a-f]{64}$/);
  });
});

describe("3-way business merge diff", () => {
  it("reports no drift when production still matches the snapshot", () => {
    const result = buildThreeWayDiff(
      { snapshot: CHARGE, production: CHARGE, plan: { amount_refunded: 9900 } },
      ["status", "amount_refunded"],
    );
    expect(result.hasDrift).toBe(false);
    expect(result.hasConflict).toBe(false);
    expect(result.entries.every((entry) => entry.status === "UNCHANGED")).toBe(
      true,
    );
  });

  it("reports a conflict when production drifted away from the plan", () => {
    const result = buildThreeWayDiff(
      {
        snapshot: CHARGE,
        production: { ...CHARGE, amount_refunded: 9900 },
        plan: { amount: 9900 },
      },
      ["amount_refunded"],
    );

    expect(result.hasDrift).toBe(true);
    expect(result.hasConflict).toBe(true);
    expect(result.entries[0]).toMatchObject({
      field: "amount_refunded",
      snapshotValue: 0,
      productionValue: 9900,
      plannedValue: undefined,
      status: "CONFLICT",
    });
  });

  it("reports a drift without conflict when the plan converges with production", () => {
    const result = buildThreeWayDiff(
      {
        snapshot: CHARGE,
        production: { ...CHARGE, amount_refunded: 9900 },
        plan: { amount_refunded: 9900 },
      },
      ["amount_refunded"],
    );

    expect(result.hasDrift).toBe(true);
    expect(result.hasConflict).toBe(false);
    expect(result.entries[0]?.status).toBe("CONVERGED");
  });

  it("treats an array and an empty object as different values", () => {
    const result = buildThreeWayDiff(
      {
        snapshot: { items: [] },
        production: { items: {} },
        plan: { items: [] },
      },
      ["items"],
    );

    expect(result.hasDrift).toBe(true);
    expect(result.hasConflict).toBe(true);
    expect(result.entries[0]?.status).toBe("CONFLICT");
  });

  it("treats 0 and -0 as the same value", () => {
    const result = buildThreeWayDiff(
      { snapshot: { amount: 0 }, production: { amount: -0 }, plan: { amount: 0 } },
      ["amount"],
    );

    expect(result.hasDrift).toBe(false);
    expect(result.entries[0]?.status).toBe("UNCHANGED");
  });

  it("suggests a resolution for a conflicting field", () => {
    const result = buildThreeWayDiff(
      {
        snapshot: CHARGE,
        production: { ...CHARGE, amount_refunded: 9900 },
        plan: { amount_refunded: 5000 },
      },
      ["amount_refunded"],
    );
    expect(result.entries[0]?.resolution).toBe("RE_RUN_AGENT");
  });
});
