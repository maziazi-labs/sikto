import { describe, expect, it } from "vitest";

import {
  createHedraCampaignScenario,
  createHedraManifest,
  evaluateAction,
  HEDRA_CAMPAIGN_DEFAULT_VIDEO_COUNT,
  HEDRA_EDITABLE_FIELDS,
  HEDRA_FIXTURE_PRICE_SOURCE,
  HEDRA_FIXTURE_PRICE_TABLE,
  HEDRA_GENERATE_ACTIONS,
  HEDRA_MCP_TOOL_BINDINGS,
  HEDRA_SIMULATED_PRICE_LABEL,
  hedraManifest,
  resolveMcpTool,
  resolveReversibilityTier,
  type HedraBlastRadiusEstimate,
  type HedraPriceSource,
} from "@sikto/registry";
import hedraSubpathManifest from "@sikto/registry/hedra";

const VIDEO_ARGS = {
  model: "veo-3",
  quality: "fast",
  duration: 4000,
  count: 5,
  prompt: "Promo video batch",
};

const AUDIO_ARGS = {
  model: "elevenlabs-v3",
  quality: "standard",
  duration: 15000,
  count: 1,
  prompt: "Voice-over",
};

describe("hedra connector manifest", () => {
  it("exports the manifest through the package root and the /hedra subpath", () => {
    expect(hedraManifest.connector).toBe("hedra");
    expect(hedraSubpathManifest).toBe(hedraManifest);
    expect(hedraManifest.version).toMatch(/^\d+\.\d+\.\d+$/);
    expect(Object.keys(hedraManifest.actions)).toEqual([
      "hedra.video.generate",
      "hedra.image.generate",
      "hedra.audio.generate",
      "hedra.models.estimate",
    ]);
    expect(Object.keys(hedraManifest.mcpToolBindings)).toEqual([
      "estimate",
      "generate_video",
      "generate_image",
      "generate_audio",
    ]);
  });

  it("resolves every generate action to IRREVERSIBLE_OUTBOX behind the commit barrier", () => {
    for (const action of HEDRA_GENERATE_ACTIONS) {
      const spec = hedraManifest.actions[action]!;
      expect(spec.mode).toBe("WRITE");
      expect(resolveReversibilityTier(spec, VIDEO_ARGS)).toBe(
        "IRREVERSIBLE_OUTBOX",
      );
      expect(spec.commitBarrier).toBe(true);
      expect(spec.idempotencyStrategy).toBe("CLIENT_UUID");

      const evaluation = evaluateAction({
        manifest: hedraManifest,
        action,
        args:
          action === "hedra.audio.generate" ? AUDIO_ARGS : VIDEO_ARGS,
      });
      expect(evaluation.failSafe).toBe(false);
      expect(evaluation.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");
      expect(evaluation.needsCommitBarrier).toBe(true);
      expect(evaluation.lossyWarning).toContain("cannot be undone");
    }
  });

  it("classifies hedra.models.estimate as READ and REVERSIBLE", () => {
    const spec = hedraManifest.actions["hedra.models.estimate"]!;
    expect(spec.mode).toBe("READ");
    expect(resolveReversibilityTier(spec, VIDEO_ARGS)).toBe("REVERSIBLE");
    const evaluation = evaluateAction({
      manifest: hedraManifest,
      action: "hedra.models.estimate",
      args: { model: "veo-3", quality: "fast", duration: 4000, count: 5 },
    });
    expect(evaluation.failSafe).toBe(false);
    expect(evaluation.needsCommitBarrier).toBe(false);
    expect((evaluation.blastRadius as HedraBlastRadiusEstimate).priceLabel).toBe(
      "simulated",
    );
  });

  it("exposes model, quality, duration, count and prompt as editable fields", () => {
    expect([...HEDRA_EDITABLE_FIELDS]).toEqual([
      "model",
      "quality",
      "duration",
      "count",
      "prompt",
    ]);
    for (const action of HEDRA_GENERATE_ACTIONS) {
      expect(hedraManifest.actions[action]!.editableFields).toEqual([
        "model",
        "quality",
        "duration",
        "count",
        "prompt",
      ]);
    }
  });

  it("returns estimatedCostUsd from the fixture price source labelled simulated", () => {
    const evaluation = evaluateAction({
      manifest: hedraManifest,
      action: "hedra.video.generate",
      args: VIDEO_ARGS,
    });
    const blastRadius = evaluation.blastRadius as HedraBlastRadiusEstimate;
    expect(blastRadius.affectedRecords).toBe(5);
    expect(blastRadius.count).toBe(5);
    expect(blastRadius.unitCostUsd).toBe(0.6);
    expect(blastRadius.estimatedCostUsd).toBe(3);
    expect(blastRadius.pricingSource).toBe("simulated");
    expect(blastRadius.priceLabel).toBe(HEDRA_SIMULATED_PRICE_LABEL);
    expect(blastRadius.summary).toContain("simulated price");
    expect(blastRadius.summary).toContain("not a Hedra quote");
  });

  it("uses an injected price source instead of the fixture table", () => {
    const customSource: HedraPriceSource = {
      source: "live",
      estimate: (request) => {
        const count = request.count ?? 1;
        return {
          pricingSource: "live",
          priceLabel: "live",
          unitCostUsd: 1.25,
          count,
          totalCostUsd: 1.25 * count,
          billableUnit: "job",
          summary: "live quote",
        };
      },
    };
    const manifest = createHedraManifest({ priceSource: customSource });
    const evaluation = evaluateAction({
      manifest,
      action: "hedra.video.generate",
      args: { ...VIDEO_ARGS, count: 4 },
    });
    const blastRadius = evaluation.blastRadius as HedraBlastRadiusEstimate;
    expect(blastRadius.estimatedCostUsd).toBe(5);
    expect(blastRadius.pricingSource).toBe("live");
    expect(blastRadius.priceLabel).toBe("live");
    expect(blastRadius.summary).toContain("live quote");
  });

  it("never mutates the fixture table and exposes it explicitly as fixture data", () => {
    expect(HEDRA_FIXTURE_PRICE_SOURCE.source).toBe("simulated");
    expect(HEDRA_FIXTURE_PRICE_TABLE.video["veo-3"]!.unit).toBe("second");
    expect(HEDRA_FIXTURE_PRICE_TABLE.image["gpt-image-2"]!.unit).toBe("job");
  });

  it("maps Hedra MCP tool names to canonical actions", () => {
    expect(HEDRA_MCP_TOOL_BINDINGS.estimate!.canonicalAction).toBe(
      "hedra.models.estimate",
    );
    expect(HEDRA_MCP_TOOL_BINDINGS.generate_video!.canonicalAction).toBe(
      "hedra.video.generate",
    );
    expect(HEDRA_MCP_TOOL_BINDINGS.generate_image!.canonicalAction).toBe(
      "hedra.image.generate",
    );
    expect(HEDRA_MCP_TOOL_BINDINGS.generate_audio!.canonicalAction).toBe(
      "hedra.audio.generate",
    );

    const resolved = resolveMcpTool(hedraManifest, "generate_video", {
      model: "veo-3",
      input: { prompt: "Promo", duration_ms: 4000, quality: "fast", count: 5 },
    });
    expect(resolved.failSafe).toBe(false);
    expect(resolved.action).toBe("hedra.video.generate");
    expect(resolved.args).toEqual({
      model: "veo-3",
      prompt: "Promo",
      duration: 4000,
      quality: "fast",
      count: 5,
    });
    expect(resolved.capability.reversibilityTier).toBe("IRREVERSIBLE_OUTBOX");

    const audio = resolveMcpTool(hedraManifest, "generate_audio", {
      model: "elevenlabs-v3",
      text: "Voice-over script",
    });
    expect(audio.action).toBe("hedra.audio.generate");
    expect(audio.args.prompt).toBe("Voice-over script");
  });
});

describe("Hedra campaign scenario", () => {
  it("stages 5 promo video jobs plus 1 voice-over with simulated cost labels", () => {
    const scenario = createHedraCampaignScenario();
    expect(scenario.scenarioId).toBe("hedra-campaign");
    expect(scenario.pricingSource).toBe("simulated");
    expect(scenario.priceLabel).toBe("simulated");
    expect(scenario.highestTier).toBe("IRREVERSIBLE_OUTBOX");
    expect(scenario.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(scenario.steps.map((step) => step.connector)).toEqual([
      "hedra",
      "hedra",
    ]);
    expect(scenario.steps.map((step) => step.action)).toEqual([
      "hedra.video.generate",
      "hedra.audio.generate",
    ]);

    const [video, audio] = scenario.steps;
    expect(video!.args).toMatchObject({ model: "veo-3", count: 5, quality: "fast" });
    expect(audio!.args).toMatchObject({
      model: "elevenlabs-v3",
      count: 1,
      quality: "standard",
    });
    expect(audio!.dependsOnStepKeys).toEqual(["step_1"]);
    expect(video!.editableFields).toEqual([
      "model",
      "quality",
      "duration",
      "count",
      "prompt",
    ]);

    const videoEstimate = video!.blastRadius as HedraBlastRadiusEstimate;
    const audioEstimate = audio!.blastRadius as HedraBlastRadiusEstimate;
    expect(videoEstimate.estimatedCostUsd).toBe(3);
    expect(audioEstimate.estimatedCostUsd).toBe(0.02);
    expect(videoEstimate.priceLabel).toBe("simulated");
    expect(audioEstimate.priceLabel).toBe("simulated");
    expect(scenario.estimatedCostUsd).toBe(3.02);
  });

  it("recomputes total cost proportionally when count changes from 5 to 2", () => {
    const five = createHedraCampaignScenario({
      videoCount: HEDRA_CAMPAIGN_DEFAULT_VIDEO_COUNT,
    });
    const two = createHedraCampaignScenario({ videoCount: 2 });
    const videoFive = five.steps[0]!.blastRadius as HedraBlastRadiusEstimate;
    const videoTwo = two.steps[0]!.blastRadius as HedraBlastRadiusEstimate;
    const audioFive = five.steps[1]!.blastRadius as HedraBlastRadiusEstimate;
    const audioTwo = two.steps[1]!.blastRadius as HedraBlastRadiusEstimate;

    expect(videoTwo.estimatedCostUsd).toBe(1.2);
    expect(videoTwo.estimatedCostUsd).toBeCloseTo(
      (videoFive.estimatedCostUsd ?? 0) * (2 / 5),
      10,
    );
    expect(audioTwo.estimatedCostUsd).toBe(audioFive.estimatedCostUsd);
    expect(two.estimatedCostUsd).toBe(1.22);
    expect(two.estimatedCostUsd).toBeLessThan(five.estimatedCostUsd);
    expect(two.planHash).not.toBe(five.planHash);
  });

  it("recomputes total cost when quality changes", () => {
    const fast = createHedraCampaignScenario({ videoQuality: "fast" });
    const standard = createHedraCampaignScenario({ videoQuality: "standard" });
    const fastVideo = fast.steps[0]!.blastRadius as HedraBlastRadiusEstimate;
    const standardVideo = standard.steps[0]!.blastRadius as HedraBlastRadiusEstimate;
    expect(fastVideo.estimatedCostUsd).toBe(3);
    expect(standardVideo.estimatedCostUsd).toBe(8);
    expect(standard.estimatedCostUsd).toBe(8.02);
    expect(standard.estimatedCostUsd).toBeGreaterThan(fast.estimatedCostUsd);
    expect(standard.planHash).not.toBe(fast.planHash);
  });

  it("accepts an injected price source for the whole campaign", () => {
    const customSource: HedraPriceSource = {
      source: "live",
      estimate: (request) => {
        const count = request.count ?? 1;
        return {
          pricingSource: "live",
          priceLabel: "live",
          unitCostUsd: 0.5,
          count,
          totalCostUsd: 0.5 * count,
          billableUnit: "job",
          summary: "live quote",
        };
      },
    };
    const scenario = createHedraCampaignScenario({
      videoCount: 5,
      priceSource: customSource,
    });
    expect(scenario.pricingSource).toBe("live");
    expect(scenario.priceLabel).toBe("live");
    expect(scenario.estimatedCostUsd).toBe(3);
  });
});
