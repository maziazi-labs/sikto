import type { ReactNode } from "react";

import { cx } from "../lib/cx";
import { truncateHash } from "../lib/format";
import type {
  ChangeSetKind,
  ChangeSetStatus,
  ReversibilityTier,
  StepStatus,
} from "../types";
import { TIER_SHORT_LABEL } from "../types";

const BADGE_BASE =
  "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium leading-4 ring-1 ring-inset whitespace-nowrap";

const STATUS_CLASS: Record<ChangeSetStatus, string> = {
  DRAFTING: "bg-zinc-500/10 text-zinc-600 ring-zinc-500/20 dark:text-zinc-400",
  OPEN: "bg-blue-500/10 text-blue-700 ring-blue-500/25 dark:text-blue-300",
  CONFLICT: "bg-red-500/10 text-red-700 ring-red-500/25 dark:text-red-300",
  APPROVED: "bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300",
  COMMITTING: "bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300",
  MERGED: "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300",
  PARTIAL_FAILED:
    "bg-orange-500/10 text-orange-700 ring-orange-500/25 dark:text-orange-300",
  REJECTED: "bg-zinc-500/10 text-zinc-500 ring-zinc-500/20 dark:text-zinc-400",
};

const KIND_CLASS: Record<ChangeSetKind, string> = {
  NORMAL: "bg-slate-500/10 text-slate-700 ring-slate-500/25 dark:text-slate-300",
  REVERT: "bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300",
  RECOVERY:
    "bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300",
};

const TIER_CLASS: Record<ReversibilityTier, string> = {
  REVERSIBLE:
    "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300",
  NATIVE_DRAFT:
    "bg-sky-500/10 text-sky-700 ring-sky-500/25 dark:text-sky-300",
  IRREVERSIBLE_OUTBOX:
    "bg-red-500/10 text-red-700 ring-red-500/25 dark:text-red-300",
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
      {short ? TIER_SHORT_LABEL[tier] : tier.replace(/_/g, " ").toLowerCase()}
    </span>
  );
}

const STEP_STATUS_CLASS: Record<StepStatus, string> = {
  DRAFTING: "bg-zinc-500/10 text-zinc-600 ring-zinc-500/20 dark:text-zinc-400",
  STAGED: "bg-slate-500/10 text-slate-700 ring-slate-500/25 dark:text-slate-300",
  POLICY_CHECKED:
    "bg-slate-500/10 text-slate-700 ring-slate-500/25 dark:text-slate-300",
  APPROVED: "bg-violet-500/10 text-violet-700 ring-violet-500/25 dark:text-violet-300",
  PRECONDITION_VERIFIED:
    "bg-indigo-500/10 text-indigo-700 ring-indigo-500/25 dark:text-indigo-300",
  DISPATCHING:
    "bg-blue-500/10 text-blue-700 ring-blue-500/25 dark:text-blue-300",
  SUCCEEDED:
    "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300",
  AMBIGUOUS:
    "bg-amber-500/10 text-amber-700 ring-amber-500/25 dark:text-amber-300",
  FAILED: "bg-red-500/10 text-red-700 ring-red-500/25 dark:text-red-300",
  SKIPPED: "bg-zinc-500/10 text-zinc-400 ring-zinc-500/20 dark:text-zinc-500",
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
        "inline-flex items-center gap-1 rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-zinc-700 dark:bg-zinc-800 dark:text-zinc-200",
        className,
      )}
      data-revision={revision}
    >
      {moved ? (
        <>
          <span className="text-zinc-400 line-through">v{previousRevision}</span>
          <span aria-hidden="true">→</span>
          <span className="font-semibold text-amber-600 dark:text-amber-300">v{revision}</span>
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
        "inline-flex items-center gap-1 rounded-md bg-zinc-100 px-1.5 py-0.5 font-mono text-[11px] leading-4 text-zinc-600 dark:bg-zinc-800 dark:text-zinc-300",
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
        "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300",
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
        "bg-red-500/10 text-red-700 ring-red-500/25 dark:text-red-300",
        className,
      )}
      data-verified="false"
    >
      Ed25519 unverified
    </span>
  );
}
