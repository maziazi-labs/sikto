import {
  HEDRA_FIXTURE_PRICE_SOURCE,
  HEDRA_FIXTURE_PRICE_TABLE,
  type HedraMediaKind,
} from "@sikto/registry";
import { simulatedHedraStepPriceEstimator } from "@sikto/ui";
import { describe, expect, it } from "vitest";

/**
 * `@sikto/ui` keeps its own copy of the fixture prices so that it does not
 * depend on the registry. This app depends on both and checks that they agree.
 */
describe("simulated Hedra prices", () => {
  const cases = (
    Object.keys(HEDRA_FIXTURE_PRICE_TABLE) as HedraMediaKind[]
  ).flatMap((media) =>
    Object.entries(HEDRA_FIXTURE_PRICE_TABLE[media]).flatMap(([model, entry]) =>
      Object.keys(entry.prices).map((quality) => ({ media, model, quality })),
    ),
  );

  it.each(cases)("agree for $model $quality", (input) => {
    const job = {
      ...input,
      action: `hedra.${input.media}.generate` as const,
      durationMs: 15_000,
      count: 2,
    };
    expect(simulatedHedraStepPriceEstimator(job).costUsd).toBe(
      HEDRA_FIXTURE_PRICE_SOURCE.estimate(job).totalCostUsd,
    );
  });
});
