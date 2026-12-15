/** Shared domain types of the Sikto core (V8-isolate safe). */

/** 3-tier side-effect stratification of a connector action. */
export type ReversibilityTier =
  | "REVERSIBLE"
  | "NATIVE_DRAFT"
  | "IRREVERSIBLE_OUTBOX";

/** How an action guarantees that a retry cannot double-apply. */
export type IdempotencyStrategy =
  | "HEADER_KEY"
  | "CLIENT_UUID"
  | "CORRELATION_METADATA"
  | "CONDITIONAL_GUARD"
  | "NONE";

/** Lifecycle of a staged step inside the commit DAG. */
export type StepStatus =
  | "DRAFTING"
  | "STAGED"
  | "POLICY_CHECKED"
  | "APPROVED"
  | "PRECONDITION_VERIFIED"
  | "DISPATCHING"
  | "SUCCEEDED"
  | "AMBIGUOUS"
  | "FAILED"
  | "SKIPPED";
