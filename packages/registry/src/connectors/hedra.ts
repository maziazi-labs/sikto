/**
 * Hedra connector manifest (`@sikto/registry/hedra`).
 *
 * Key semantics:
 *   - `hedra.video.generate`, `hedra.image.generate` and `hedra.audio.generate`
 *     submit paid asynchronous jobs on Hedra API v3 (`POST /v3/models/{model}`).
 *     They are Tier 3 (`IRREVERSIBLE_OUTBOX`) and sit behind the commit
 *     barrier; a submitted job charges the prepaid API wallet and cannot be
 *     undone.
 *   - `hedra.models.estimate` is a `READ` action (`POST
 *     /v3/models/{model}/estimate`) that prices a job without creating one.
 *   - Costs come from an injected `HedraPriceSource`. In simulation the fixture
 *     table below is used and every quote is labelled `simulated`; the fixture
 *     numbers copy Hedra's public list prices, NOT a Hedra quote. A live source
 *     backed by Hedra's Estimate API is wired in a later issue.
 *   - Hedra MCP tool names live in `HEDRA_MCP_TOOL_BINDINGS`; the generate
 *     names are marked `// unverified` because Hedra's public docs only confirm
 *     `list_models`, `get_model` and `estimate`.
 */

import type {
  ActionCapabilitySpec,
  BlastRadiusEstimate,
  ConnectorManifest,
  McpToolBinding,
} from "../types.js";

export const HEDRA_MANIFEST_VERSION = "1.0.0";

export type HedraMediaKind = "video" | "image" | "audio";
export type HedraPricingSource = "simulated" | "live";

export const HEDRA_GENERATE_ACTIONS = [
  "hedra.video.generate",
  "hedra.image.generate",
  "hedra.audio.generate",
] as const;
export type HedraGenerateAction = (typeof HEDRA_GENERATE_ACTIONS)[number];
export type HedraAction = HedraGenerateAction | "hedra.models.estimate";

/** Inputs a reviewer changes inline; every generate action exposes them. */
export const HEDRA_EDITABLE_FIELDS = [
  "model",
  "quality",
  "duration",
  "count",
  "prompt",
] as const;

export const HEDRA_SIMULATED_PRICE_LABEL = "simulated" as const;
export const HEDRA_DEFAULT_DURATION_MS = 4000;
export const HEDRA_DEFAULT_MODELS: Readonly<Record<HedraMediaKind, string>> = {
  video: "veo-3",
  image: "gpt-image-2",
  audio: "elevenlabs-v3",
};
export const HEDRA_DEFAULT_QUALITY_BY_MEDIA: Readonly<
  Record<HedraMediaKind, string>
> = {
  video: "standard",
  image: "medium",
  audio: "standard",
};
export const HEDRA_ESTIMATE_ENDPOINT = "POST /v3/models/{model}/estimate";

/** OpenAI-compatible function tool definition for the Hedra campaign agent. */
export interface HedraOpenAiFunctionTool {
  type: "function";
  function: {
    name: string;
    description: string;
    parameters: {
      type: "object";
      properties: Record<
        string,
        {
          type: "string" | "number" | "integer";
          description: string;
          enum?: string[];
          minimum?: number;
        }
      >;
      required: string[];
      additionalProperties: false;
    };
  };
}

/** Stable tool name for each canonical Hedra action. */
export const HEDRA_TOOL_NAME_BY_ACTION: Readonly<Record<HedraAction, string>> = {
  "hedra.video.generate": "hedra_video_generate",
  "hedra.image.generate": "hedra_image_generate",
  "hedra.audio.generate": "hedra_audio_generate",
  "hedra.models.estimate": "hedra_models_estimate",
};

export interface HedraFixturePriceModel {
  /** `second` multiplies the rate by `duration / 1000`; `job` charges once. */
  readonly unit: "second" | "job";
  /** USD per unit, keyed by the model's `input.quality` tier. */
  readonly prices: Readonly<Record<string, number>>;
}

/** Simulated wallet: covers the default campaign (5 fast videos + 1 voice-over = $3.02). */
export const HEDRA_WALLET_STARTING_BALANCE_USD = 20;
/** What a teammate leaves in the simulated wallet: less than the demo campaign costs. */
export const HEDRA_WALLET_SPENT_BALANCE_USD = 1.5;

/**
 * FIXTURE prices for simulation only, in USD. The rates copy the list prices of
 * the public catalog (`GET https://api.hedra.com/v3/models`) on 28 December
 * 2026: video at 720p with audio, a square 1K image, and speech at $0.10 per
 * 1,000 characters, read at about 15 characters a second. They are not a quote
 * and nothing is charged, so every price derived from this table carries the
 * `simulated` label. `hedra:estimate` returns the real quote.
 */
export const HEDRA_FIXTURE_PRICE_TABLE: Readonly<
  Record<HedraMediaKind, Readonly<Record<string, HedraFixturePriceModel>>>
> = {
  video: {
    "veo-3": { unit: "second", prices: { fast: 0.15, standard: 0.4 } },
    "seedance-20": {
      unit: "second",
      prices: { fast: 0.1714, standard: 0.2143 },
    },
  },
  image: {
    "gpt-image-2": {
      unit: "job",
      prices: { low: 0.006, medium: 0.0528, high: 0.2108 },
    },
  },
  audio: {
    "elevenlabs-v3": {
      unit: "second",
      prices: { standard: 0.0015, high: 0.0015 },
    },
  },
};

export interface HedraPriceRequest {
  action: HedraAction;
  media: HedraMediaKind;
  model: string;
  quality?: string;
  /** Canonical duration in milliseconds (Hedra `input.duration_ms`). */
  durationMs?: number;
  count?: number;
}

export interface HedraPriceQuote {
  pricingSource: HedraPricingSource;
  priceLabel: HedraPricingSource;
  unitCostUsd: number;
  count: number;
  totalCostUsd: number;
  billableUnit: "second" | "job";
  summary: string;
}

/**
 * Price source injected into `estimateBlastRadius`. The simulator injects the
 * fixture source; a later issue injects the Hedra Estimate API client.
 */
export interface HedraPriceSource {
  readonly source: HedraPricingSource;
  estimate(request: HedraPriceRequest): HedraPriceQuote;
}

/** Blast-radius result with the price provenance kept on the object. */
export interface HedraBlastRadiusEstimate extends BlastRadiusEstimate {
  pricingSource: HedraPricingSource;
  priceLabel: HedraPricingSource;
  unitCostUsd: number;
  count: number;
}

function roundUsd(value: number): number {
  return Math.round(value * 100) / 100;
}

function normalizeCount(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 1) {
    return Math.floor(value);
  }
  return 1;
}

function normalizeDurationMs(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return value;
  }
  return HEDRA_DEFAULT_DURATION_MS;
}

function fixtureModel(
  media: HedraMediaKind,
  model: string,
): HedraFixturePriceModel {
  const models = HEDRA_FIXTURE_PRICE_TABLE[media];
  return models[model] ?? Object.values(models)[0]!;
}

function fixtureRate(entry: HedraFixturePriceModel, quality: string): number {
  const price = entry.prices[quality];
  if (price !== undefined) return price;
  // Unknown tiers fall back to the most expensive fixture tier so an
  // unrecognised quality never under-prices the simulated estimate.
  return Math.max(...Object.values(entry.prices));
}

/**
 * Fixture-backed price source: deterministic, offline and explicitly labelled
 * `simulated`. It is the default source for the Hedra manifest.
 */
export function createFixtureHedraPriceSource(): HedraPriceSource {
  return {
    source: "simulated",
    estimate: (request) => {
      const model = fixtureModel(request.media, request.model);
      const quality =
        request.quality ?? HEDRA_DEFAULT_QUALITY_BY_MEDIA[request.media];
      const rate = fixtureRate(model, quality);
      const count = normalizeCount(request.count);
      const durationMs = normalizeDurationMs(request.durationMs);
      const units = model.unit === "second" ? durationMs / 1000 : 1;
      const unitCostUsd = roundUsd(rate * units);
      const totalCostUsd = roundUsd(unitCostUsd * count);
      const durationLabel =
        model.unit === "second" ? `${Math.round(durationMs)}ms` : "per job";
      return {
        pricingSource: "simulated",
        priceLabel: HEDRA_SIMULATED_PRICE_LABEL,
        unitCostUsd,
        count,
        totalCostUsd,
        billableUnit: model.unit,
        summary: `${request.model} quality ${quality} (${durationLabel}) x${count} = $${totalCostUsd.toFixed(2)} simulated price, not a Hedra quote`,
      };
    },
  };
}

export const HEDRA_FIXTURE_PRICE_SOURCE: HedraPriceSource =
  createFixtureHedraPriceSource();

function readModel(
  args: Record<string, unknown>,
  media: HedraMediaKind,
): string {
  return typeof args.model === "string" && args.model.trim().length > 0
    ? args.model
    : HEDRA_DEFAULT_MODELS[media];
}

function readMedia(
  args: Record<string, unknown>,
): HedraMediaKind {
  if (
    args.media === "video" ||
    args.media === "image" ||
    args.media === "audio"
  ) {
    return args.media;
  }
  if (typeof args.model === "string") {
    for (const media of ["video", "image", "audio"] as const) {
      if (HEDRA_FIXTURE_PRICE_TABLE[media][args.model] !== undefined) {
        return media;
      }
    }
  }
  return "video";
}

function readNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

function priceRequest(
  action: HedraAction,
  media: HedraMediaKind,
  args: Record<string, unknown>,
): HedraPriceRequest {
  const request: HedraPriceRequest = {
    action,
    media,
    model: readModel(args, media),
  };
  if (typeof args.quality === "string") request.quality = args.quality;
  const durationMs = readNumber(args.duration);
  if (durationMs !== undefined) request.durationMs = durationMs;
  const count = readNumber(args.count);
  if (count !== undefined) request.count = count;
  return request;
}

function estimateBlastRadius(
  action: HedraAction,
  media: HedraMediaKind,
  args: Record<string, unknown>,
  priceSource: HedraPriceSource,
  verb: "Generate" | "Estimate",
): HedraBlastRadiusEstimate {
  const quote = priceSource.estimate(priceRequest(action, media, args));
  const noun = quote.count === 1 ? "job" : "jobs";
  return {
    affectedRecords: verb === "Generate" ? quote.count : 1,
    estimatedCostUsd: quote.totalCostUsd,
    summary: `${verb} Hedra ${media} ${noun}: ${quote.summary}.`,
    pricingSource: quote.pricingSource,
    priceLabel: quote.priceLabel,
    unitCostUsd: quote.unitCostUsd,
    count: quote.count,
  };
}

function createGenerateSpec(
  action: HedraGenerateAction,
  media: HedraMediaKind,
  priceSource: HedraPriceSource,
): ActionCapabilitySpec {
  return {
    action,
    mode: "WRITE",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    // Hedra accepts a client-generated `idempotency_key` in the submit body.
    idempotencyStrategy: "CLIENT_UUID",
    // The paid job can only be funded from the prepaid API wallet
    // (402 INSUFFICIENT_BALANCE when it is empty).
    watchedCasFields: ["wallet.balanceUsd"],
    commitBarrier: true,
    previewEndpoint: HEDRA_ESTIMATE_ENDPOINT,
    editableFields: [...HEDRA_EDITABLE_FIELDS],
    lossyWarning:
      "Hedra generation jobs charge your API wallet and cannot be undone once submitted.",
    estimateBlastRadius: (_before, args) =>
      estimateBlastRadius(action, media, args, priceSource, "Generate"),
  };
}

function createEstimateSpec(priceSource: HedraPriceSource): ActionCapabilitySpec {
  return {
    action: "hedra.models.estimate",
    mode: "READ",
    reversibilityTier: "REVERSIBLE",
    idempotencyStrategy: "HEADER_KEY",
    watchedCasFields: [],
    previewEndpoint: HEDRA_ESTIMATE_ENDPOINT,
    editableFields: [...HEDRA_EDITABLE_FIELDS],
    estimateBlastRadius: (_before, args) =>
      estimateBlastRadius(
        "hedra.models.estimate",
        readMedia(args),
        args,
        priceSource,
        "Estimate",
      ),
  };
}

function mapHedraMcpArgs(
  raw: Record<string, unknown>,
): Record<string, unknown> {
  const input =
    typeof raw.input === "object" &&
    raw.input !== null &&
    !Array.isArray(raw.input)
      ? (raw.input as Record<string, unknown>)
      : {};
  const merged: Record<string, unknown> = { ...raw, ...input };
  delete merged.input;
  if (merged.duration === undefined && typeof merged.duration_ms === "number") {
    merged.duration = merged.duration_ms;
  }
  delete merged.duration_ms;
  if (merged.prompt === undefined && typeof merged.text === "string") {
    merged.prompt = merged.text;
  }
  delete merged.text;
  return merged;
}

/**
 * Hedra MCP server (https://mcp.hedra.com) tool bindings.
 *
 * Confirmed against Hedra's MCP documentation: `list_models`, `get_model` and
 * `estimate`. The two discovery tools have no canonical action yet and fall
 * through to the fail-safe default.
 *
 * unverified: Hedra's public docs do not publish the generate tool names.
 * The names below are placeholders kept in this single table so they can be
 * corrected against the server's live tool list without touching the actions.
 */
export const HEDRA_MCP_TOOL_BINDINGS: Record<string, McpToolBinding> = {
  estimate: {
    canonicalAction: "hedra.models.estimate",
    mapArgs: mapHedraMcpArgs,
  },
  // unverified
  generate_video: {
    canonicalAction: "hedra.video.generate",
    mapArgs: mapHedraMcpArgs,
  },
  // unverified
  generate_image: {
    canonicalAction: "hedra.image.generate",
    mapArgs: mapHedraMcpArgs,
  },
  // unverified
  generate_audio: {
    canonicalAction: "hedra.audio.generate",
    mapArgs: mapHedraMcpArgs,
  },
};

export interface HedraManifestOptions {
  /**
   * Price source injected into every `estimateBlastRadius`. Defaults to the
   * fixture table, which labels every quote `simulated`.
   */
  priceSource?: HedraPriceSource;
}

/** Build a Hedra manifest with an injected price source. */
export function createHedraManifest(
  options: HedraManifestOptions = {},
): ConnectorManifest {
  const priceSource = options.priceSource ?? HEDRA_FIXTURE_PRICE_SOURCE;
  return {
    connector: "hedra",
    version: HEDRA_MANIFEST_VERSION,
    mcpToolBindings: { ...HEDRA_MCP_TOOL_BINDINGS },
    actions: {
      "hedra.video.generate": createGenerateSpec(
        "hedra.video.generate",
        "video",
        priceSource,
      ),
      "hedra.image.generate": createGenerateSpec(
        "hedra.image.generate",
        "image",
        priceSource,
      ),
      "hedra.audio.generate": createGenerateSpec(
        "hedra.audio.generate",
        "audio",
        priceSource,
      ),
      "hedra.models.estimate": createEstimateSpec(priceSource),
    },
  };
}

export const hedraManifest: ConnectorManifest = createHedraManifest();

function mediaForHedraAction(action: HedraAction): HedraMediaKind | undefined {
  switch (action) {
    case "hedra.video.generate":
      return "video";
    case "hedra.image.generate":
      return "image";
    case "hedra.audio.generate":
      return "audio";
    default:
      return undefined;
  }
}

function qualityEnum(media: HedraMediaKind): string[] {
  const qualities = new Set<string>();
  for (const model of Object.values(HEDRA_FIXTURE_PRICE_TABLE[media])) {
    for (const quality of Object.keys(model.prices)) qualities.add(quality);
  }
  return [...qualities];
}

/**
 * OpenAI-compatible `tools` array generated from the Hedra connector manifest.
 * Tool names are the stable sanitized action names; the agent resolves them
 * back to canonical actions and always stages them, never executes them.
 */
export function buildHedraToolDefinitions(
  manifest: ConnectorManifest = hedraManifest,
): HedraOpenAiFunctionTool[] {
  return Object.entries(manifest.actions).map(([action, spec]) => {
    const typedAction = action as HedraAction;
    const media = mediaForHedraAction(typedAction);
    const isEstimate = typedAction === "hedra.models.estimate";
    const properties: HedraOpenAiFunctionTool["function"]["parameters"]["properties"] = {
      model: {
        type: "string",
        description: media
          ? `Hedra ${media} model id (e.g. ${HEDRA_DEFAULT_MODELS[media]}).`
          : "Hedra model id.",
      },
    };
    const required: string[] = [];
    if (media) {
      properties.quality = {
        type: "string",
        description: `Quality tier for the ${media} model.`,
        enum: qualityEnum(media),
      };
      properties.duration = {
        type: "number",
        description: "Media duration in milliseconds.",
        minimum: 1,
      };
      properties.count = {
        type: "integer",
        description: "Number of assets to generate.",
        minimum: 1,
      };
      properties.prompt = {
        type: "string",
        description: `Prompt describing the ${media} to generate.`,
      };
      required.push("prompt");
    } else {
      properties.quality = {
        type: "string",
        description: "Quality tier to price.",
      };
      properties.duration = {
        type: "number",
        description: "Media duration in milliseconds.",
        minimum: 1,
      };
      properties.count = {
        type: "integer",
        description: "Number of assets to price.",
        minimum: 1,
      };
      required.push("model");
    }
    const modeLabel = spec.mode === "READ" ? "Estimate" : "Generate";
    const lossyNote = spec.lossyWarning ? ` ${spec.lossyWarning}` : "";
    return {
      type: "function" as const,
      function: {
        name: HEDRA_TOOL_NAME_BY_ACTION[typedAction],
        description: isEstimate
          ? `Price a Hedra request without executing it. Staged as a ${modeLabel} step in one Sikto Business PR.${lossyNote}`
          : `Plan a Hedra ${media ?? "media"} generation. The call is staged as a ${modeLabel} step in one Sikto Business PR and is never executed until a reviewer approves the PR.${lossyNote}`,
        parameters: {
          type: "object" as const,
          properties,
          required,
          additionalProperties: false as const,
        },
      },
    };
  });
}

/** Largest `count` a single staged Hedra tool call may request. */
export const HEDRA_MAX_GENERATION_COUNT = 100;

export type HedraToolValidationResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly error: string };

function mediaForModel(model: string): HedraMediaKind | undefined {
  for (const media of ["video", "image", "audio"] as const) {
    if (HEDRA_FIXTURE_PRICE_TABLE[media][model] !== undefined) return media;
  }
  return undefined;
}

/**
 * Validate tool arguments against the Hedra manifest before staging a step.
 * The agent and `hedra:executeApproved` share this check so neither can stage
 * or submit an unknown model/quality or a non-positive count/duration.
 */
export function validateHedraToolArguments(
  action: string,
  args: Record<string, unknown>,
): HedraToolValidationResult {
  if (!Object.prototype.hasOwnProperty.call(hedraManifest.actions, action)) {
    return { ok: false, error: `Unknown Hedra action "${action}".` };
  }
  const typedAction = action as HedraAction;
  const isEstimate = typedAction === "hedra.models.estimate";
  const actionMedia = mediaForHedraAction(typedAction);

  let media: HedraMediaKind | undefined = actionMedia;
  if (args.model !== undefined) {
    if (typeof args.model !== "string" || args.model.trim().length === 0) {
      return { ok: false, error: "model must be a non-empty string." };
    }
    const modelMedia = mediaForModel(args.model);
    if (!modelMedia) {
      return { ok: false, error: `Unknown Hedra model "${args.model}".` };
    }
    if (actionMedia && modelMedia !== actionMedia) {
      return {
        ok: false,
        error: `Model "${args.model}" is not a Hedra ${actionMedia} model.`,
      };
    }
    media = actionMedia ?? modelMedia;
  } else if (isEstimate) {
    return { ok: false, error: "model is required for hedra.models.estimate." };
  }

  if (args.quality !== undefined) {
    if (typeof args.quality !== "string" || args.quality.length === 0) {
      return { ok: false, error: "quality must be a non-empty string." };
    }
    const allowed = media ? qualityEnum(media) : [];
    if (!allowed.includes(args.quality)) {
      return {
        ok: false,
        error: `Unknown Hedra quality "${args.quality}"${media ? ` for ${media}` : ""}.`,
      };
    }
  }

  if (args.count !== undefined) {
    if (
      typeof args.count !== "number" ||
      !Number.isFinite(args.count) ||
      !Number.isInteger(args.count) ||
      args.count < 1
    ) {
      return { ok: false, error: "count must be a positive integer." };
    }
    if (args.count > HEDRA_MAX_GENERATION_COUNT) {
      return {
        ok: false,
        error: `count must be at most ${HEDRA_MAX_GENERATION_COUNT}.`,
      };
    }
  }

  if (args.duration !== undefined) {
    if (
      typeof args.duration !== "number" ||
      !Number.isFinite(args.duration) ||
      args.duration <= 0
    ) {
      return {
        ok: false,
        error: "duration must be a positive number of milliseconds.",
      };
    }
  }

  if (!isEstimate) {
    if (typeof args.prompt !== "string" || args.prompt.trim().length === 0) {
      return { ok: false, error: "prompt must be a non-empty string." };
    }
  }
  return { ok: true };
}

export const HEDRA_TOOL_DEFINITIONS: readonly HedraOpenAiFunctionTool[] =
  buildHedraToolDefinitions(hedraManifest);

/** Alias for callers that refer to the manifest tool schema. */
export const HEDRA_TOOL_SCHEMA = HEDRA_TOOL_DEFINITIONS;

export default hedraManifest;
