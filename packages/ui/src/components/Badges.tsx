import type { ReactNode } from "react";

import { cx } from "../lib/cx";
import { truncateHash } from "../lib/format";
import type {
  ChangeSetKind,
  ChangeSetStatus,
  ReversibilityTier,
  StepStatus,
} from "../types";
import { TIER_LABEL, TIER_SHORT_LABEL } from "../types";

const BADGE_BASE =
  "inline-flex items-center gap-1 rounded-full border border-line-hairline px-2 py-0.5 text-support font-medium leading-5 whitespace-nowrap";

const STATUS_CLASS: Record<ChangeSetStatus, string> = {
  DRAFTING: "text-ink-muted",
  OPEN: "text-role-agent",
  CONFLICT: "text-role-production",
  APPROVED: "text-ink-primary",
  COMMITTING: "text-role-agent",
  MERGED: "text-ink-primary",
  PARTIAL_FAILED: "text-role-permanent",
  REJECTED: "text-ink-muted",
};

const KIND_CLASS: Record<ChangeSetKind, string> = {
  NORMAL: "text-ink-body",
  REVERT: "text-ink-primary",
  RECOVERY: "text-role-production",
};

const TIER_CLASS: Record<ReversibilityTier, string> = {
  REVERSIBLE: "text-ink-body",
  NATIVE_DRAFT: "text-role-agent",
  IRREVERSIBLE_OUTBOX: "text-role-permanent",
};

export interface StatusBadgeProps {
  status: ChangeSetStatus;
  className?: string;
}

/** Status pill of a Business PR (`OPEN`, `CONFLICT`, `COMMITTING`, ...). */
export function StatusBadge({ status, className }: StatusBadgeProps) {
  return (
    <span className={cx(BADGE_BASE, STATUS_CLASS[status], className)} data-status={status}>
      {status}
    </span>
  );
}

export interface KindBadgeProps {
  kind: ChangeSetKind;
  className?: string;
}

/** Flavour pill of a Business PR (`NORMAL`, `REVERT`, `RECOVERY`). */
export function KindBadge({ kind, className }: KindBadgeProps) {
  return (
    <span className={cx(BADGE_BASE, KIND_CLASS[kind], className)} data-kind={kind}>
      {kind}
    </span>
  );
}

export interface TierBadgeProps {
  tier: ReversibilityTier;
  /** Render only `Tier 1` / `Tier 2` / `Tier 3` instead of the long label. */
  short?: boolean;
  className?: string;
}

/** Reversibility tier pill (`Tier 1 Reversible` … `Tier 3 Irreversible Outbox`). */
export function TierBadge({ tier, short = false, className }: TierBadgeProps) {
  return (
    <span className={cx(BADGE_BASE, TIER_CLASS[tier], className)} data-tier={tier}>
      {short ? TIER_SHORT_LABEL[tier] : TIER_LABEL[tier]}
    </span>
  );
}

const STEP_STATUS_CLASS: Record<StepStatus, string> = {
  DRAFTING: "text-ink-muted",
  STAGED: "text-ink-body",
  POLICY_CHECKED: "text-ink-body",
  APPROVED: "text-ink-primary",
  PRECONDITION_VERIFIED: "text-role-agent",
  DISPATCHING: "text-role-agent",
  SUCCEEDED: "text-ink-primary",
  AMBIGUOUS: "text-role-production",
  FAILED: "text-role-permanent",
  SKIPPED: "text-ink-muted",
};

export interface StepStatusBadgeProps {
  status: StepStatus;
  className?: string;
}

/** Status pill of a single step in the commit DAG. */
export function StepStatusBadge({ status, className }: StepStatusBadgeProps) {
  return (
    <span
      className={cx(BADGE_BASE, STEP_STATUS_CLASS[status], className)}
      data-step-status={status}
    >
      {status}
    </span>
  );
}

export interface RevisionChipProps {
  revision: number;
  /** When the revision moved, the previous revision is shown as `v1 → v2`. */
  previousRevision?: number;
  className?: string;
}

/** Revision chip, e.g. `v2` or `v1 → v2` after an inline edit. */
export function RevisionChip({ revision, previousRevision, className }: RevisionChipProps) {
  const moved = previousRevision !== undefined && previousRevision !== revision;
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 rounded-control bg-surface-raised px-1.5 py-0.5 font-mono text-support leading-5 text-ink-body",
        className,
      )}
      data-revision={revision}
    >
      {moved ? (
        <>
          <span className="text-ink-muted line-through">v{previousRevision}</span>
          <span aria-hidden="true">→</span>
          <span className="font-semibold text-role-production">v{revision}</span>
        </>
      ) : (
        <span className="font-semibold">v{revision}</span>
      )}
    </span>
  );
}

export interface PlanHashChipProps {
  planHash: string;
  className?: string;
  children?: ReactNode;
}

/** Monospace chip rendering the canonical plan hash. */
export function PlanHashChip({ planHash, className, children }: PlanHashChipProps) {
  return (
    <span
      className={cx(
        "inline-flex items-center gap-1 rounded-control bg-surface-raised px-1.5 py-0.5 font-mono text-support leading-5 text-ink-muted",
        className,
      )}
      title={planHash}
    >
      {children ?? truncateHash(planHash)}
    </span>
  );
}

export interface SignatureBadgeProps {
  verified: boolean;
  className?: string;
}

/** Ed25519 verification badge for an audit ledger entry. */
export function SignatureBadge({ verified, className }: SignatureBadgeProps) {
  return verified ? (
    <span
      className={cx(
        BADGE_BASE,
        "text-ink-primary",
        className,
      )}
      data-verified="true"
    >
      Ed25519 verified
    </span>
  ) : (
    <span
      className={cx(
        BADGE_BASE,
        "text-role-permanent",
        className,
      )}
      data-verified="false"
    >
      Ed25519 unverified
    </span>
  );
}
