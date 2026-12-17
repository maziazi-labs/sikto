/**
 * Domain types shared by every `@sikto/ui` component.
 *
 * These mirror the Convex schema (`convex/schema.ts`) field-for-field so the
 * library stays usable from any surface (web SSR, CLI static SPA, desktop
 * Tauri) without importing `convex/react` or `@tanstack/react-start`.
 */

/** Lifecycle status of a Business PR (`changeSets.status`). */
export type ChangeSetStatus =
  | "DRAFTING"
  | "OPEN"
  | "CONFLICT"
  | "APPROVED"
  | "COMMITTING"
  | "MERGED"
  | "PARTIAL_FAILED"
  | "REJECTED";

/** Business PR flavour (`changeSets.kind`). */
export type ChangeSetKind = "NORMAL" | "REVERT" | "RECOVERY";

/** Target environment a PR targets (`changeSets.targetEnvironment`). */
export type TargetEnvironment = "sandbox" | "staging" | "production";

/** 3-tier side-effect stratification (`changeSetSteps.reversibilityTier`). */
export type ReversibilityTier = "REVERSIBLE" | "NATIVE_DRAFT" | "IRREVERSIBLE_OUTBOX";

/** Per-step state machine (`changeSetSteps.status`). */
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

/** Reconciliation decision offered on a Recovery PR (`reconciliationStatus`). */
export type ReconcileDecision =
  | "RECONCILE_CHECK"
  | "CONFIRM_ALREADY_APPLIED"
  | "CONFIRM_NOT_APPLIED"
  | "SKIP_STEP";

/** Reviewer resolution for a 3-way business merge conflict. */
export type ConflictResolution = "DROP_STEP" | "RERUN_AGENT" | "FORCE_APPLY";

/** Human-readable label for a step tier. */
export const TIER_LABEL: Record<ReversibilityTier, string> = {
  REVERSIBLE: "Tier 1 · Reversible",
  NATIVE_DRAFT: "Tier 2 · Native Draft",
  IRREVERSIBLE_OUTBOX: "Tier 3 · Irreversible Outbox",
};

/** Short label for a step tier, used where space is tight. */
export const TIER_SHORT_LABEL: Record<ReversibilityTier, string> = {
  REVERSIBLE: "Tier 1",
  NATIVE_DRAFT: "Tier 2",
  IRREVERSIBLE_OUTBOX: "Tier 3",
};
