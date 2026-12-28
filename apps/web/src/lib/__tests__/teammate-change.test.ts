import type { ChangeSetBundle } from "@sikto/ui";
import { describe, expect, it } from "vitest";

import {
  productionChanged,
  teammateState,
  teammateUpdates,
  type ProductionRecordState,
} from "../teammate-change";

const charge = (refunded: number): ProductionRecordState => ({
  connector: "stripe",
  fields: { "charge.amount_refunded": refunded },
  baseline: { "charge.amount_refunded": 0 },
});
const wallet = (balance: number): ProductionRecordState => ({
  connector: "hedra",
  fields: { "wallet.balanceUsd": balance },
  baseline: { "wallet.balanceUsd": 20 },
});

function bundle(
  steps: Array<{ connector: string; action: string; omitted?: boolean }>,
  options: { status?: string; kind?: string; walletSeen?: number } = {},
): ChangeSetBundle {
  return {
    changeSet: {
      status: options.status ?? "OPEN",
      kind: options.kind ?? "NORMAL",
    },
    steps,
    readSnapshots:
      options.walletSeen === undefined
        ? []
        : [
            {
              connector: "hedra",
              watchedValuesJson: JSON.stringify({
                "wallet.balanceUsd": options.walletSeen,
              }),
            },
          ],
  } as unknown as ChangeSetBundle;
}

const refund = { connector: "stripe", action: "refunds.create" };
const video = { connector: "hedra", action: "hedra.video.generate" };

describe("teammateState", () => {
  it("offers the refund until production has it", () => {
    expect(teammateState(bundle([refund]), [charge(0)])).toBe("ready");
    expect(teammateState(bundle([refund]), [])).toBe("ready");
    expect(teammateState(bundle([refund]), [charge(9900)])).toBe("changed");
  });

  it("offers nothing when the plan has no refund to clash with", () => {
    const leftOut = bundle([{ ...refund, omitted: true }]);
    expect(teammateState(leftOut, [charge(9900)])).toBe("none");
    expect(
      teammateState(bundle([refund], { status: "MERGED" }), [charge(0)]),
    ).toBe("none");
  });

  it("compares the wallet with what this plan saw, not with its first balance", () => {
    expect(
      teammateState(bundle([video], { walletSeen: 20 }), [wallet(20)]),
    ).toBe("ready");
    expect(
      teammateState(bundle([video], { walletSeen: 20 }), [wallet(1.5)]),
    ).toBe("changed");
    expect(
      teammateState(bundle([video], { walletSeen: 1.5 }), [wallet(1.5)]),
    ).toBe("none");
  });

  it("offers nothing on a run with the visitor's own key", () => {
    expect(teammateState(bundle([video]), [wallet(20)])).toBe("none");
  });
});

describe("productionChanged", () => {
  it("ignores the records of the other case", () => {
    expect(productionChanged([charge(9900), wallet(20)], "hedra")).toBe(false);
    expect(productionChanged([charge(0), wallet(1.5)], "double-billing")).toBe(
      false,
    );
    expect(productionChanged([charge(9900)], "double-billing")).toBe(true);
  });
});

describe("teammateUpdates", () => {
  it("makes the change and takes it back on the same fields", () => {
    for (const demoCase of ["hedra", "double-billing"] as const) {
      const fields = (changed: boolean) =>
        teammateUpdates(demoCase, changed).map((update) => update.field);
      expect(fields(true)).toEqual(fields(false));
    }
  });
});
