import { describe, expect, it } from "vitest";

import {
  checkCasPreflight,
  HEDRA_WALLET_FIELD,
  HEDRA_WALLET_RESOURCE_ID,
  HEDRA_WALLET_SPENT_BALANCE_USD,
  HEDRA_WALLET_STARTING_BALANCE_USD,
} from "../convex/lib/commitDagOps";

describe("simulated drift of the Hedra wallet", () => {
  it("spends money instead of adding it", () => {
    const result = checkCasPreflight({
      simulatedDrift: true,
      steps: [],
      snapshots: [
        {
          connector: "hedra",
          resourceType: "wallet",
          resourceId: HEDRA_WALLET_RESOURCE_ID,
          watchedFields: [HEDRA_WALLET_FIELD],
          watchedValuesJson: JSON.stringify({
            [HEDRA_WALLET_FIELD]: HEDRA_WALLET_STARTING_BALANCE_USD,
          }),
          fieldHash: "",
        },
      ],
    });

    expect(result.entries[0]?.productionValue).toBe(
      HEDRA_WALLET_SPENT_BALANCE_USD,
    );
  });
});
