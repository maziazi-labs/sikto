/**
 * `@sikto/registry` — Open SaaS Capability Registry.
 *
 * Subpath exports:
 *   @sikto/registry/stripe
 *   @sikto/registry/linear
 *   @sikto/registry/github
 *   @sikto/registry/email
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
