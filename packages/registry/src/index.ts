/**
 * `@sikto/registry` — Open SaaS Capability Registry.
 *
 * Subpath exports:
 *   @sikto/registry/stripe
 *   @sikto/registry/linear
 *   @sikto/registry/github
 *   @sikto/registry/email
 *   @sikto/registry/hedra
 */

export * from "./types.js";
export * from "./resolver.js";
export * from "./simulator.js";

export { stripeManifest, STRIPE_FEE_WARNING, STRIPE_MANIFEST_VERSION, stripeRefundFeeUsd } from "./connectors/stripe.js";
export {
  linearManifest,
  LINEAR_CANCELED_STATE_ID,
  LINEAR_MANIFEST_VERSION,
  LINEAR_WATCHED_CAS_FIELDS,
} from "./connectors/linear.js";
export {
  githubManifest,
  GITHUB_ISSUE_WATCHED_FIELDS,
  GITHUB_MANIFEST_VERSION,
  GITHUB_PULL_WATCHED_FIELDS,
} from "./connectors/github.js";
export {
  emailManifest,
  EMAIL_EDITABLE_FIELDS,
  EMAIL_MANIFEST_VERSION,
  EMAIL_WATCHED_CAS_FIELDS,
  GMAIL_MESSAGE_ID_DOMAIN,
} from "./connectors/email.js";
export {
  createFixtureHedraPriceSource,
  createHedraManifest,
  hedraManifest,
  HEDRA_DEFAULT_DURATION_MS,
  HEDRA_DEFAULT_MODELS,
  HEDRA_DEFAULT_QUALITY_BY_MEDIA,
  HEDRA_EDITABLE_FIELDS,
  HEDRA_ESTIMATE_ENDPOINT,
  HEDRA_FIXTURE_PRICE_SOURCE,
  HEDRA_FIXTURE_PRICE_TABLE,
  HEDRA_GENERATE_ACTIONS,
  HEDRA_MANIFEST_VERSION,
  HEDRA_MCP_TOOL_BINDINGS,
  HEDRA_SIMULATED_PRICE_LABEL,
  HEDRA_TOOL_DEFINITIONS,
  HEDRA_TOOL_NAME_BY_ACTION,
  HEDRA_TOOL_SCHEMA,
  HEDRA_MAX_GENERATION_COUNT,
  HEDRA_WALLET_SPENT_BALANCE_USD,
  HEDRA_WALLET_STARTING_BALANCE_USD,
  buildHedraToolDefinitions,
  validateHedraToolArguments,
} from "./connectors/hedra.js";
export type {
  HedraAction,
  HedraBlastRadiusEstimate,
  HedraFixturePriceModel,
  HedraGenerateAction,
  HedraManifestOptions,
  HedraMediaKind,
  HedraOpenAiFunctionTool,
  HedraToolValidationResult,
  HedraPriceQuote,
  HedraPriceRequest,
  HedraPriceSource,
  HedraPricingSource,
} from "./connectors/hedra.js";
