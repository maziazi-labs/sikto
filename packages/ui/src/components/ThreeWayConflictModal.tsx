import * as Dialog from "@radix-ui/react-dialog";
import {
  AnimatePresence,
  LazyMotion,
  MotionConfig,
  domMin,
  m,
} from "motion/react";
import { useRef, useState, useSyncExternalStore } from "react";

import { cx } from "../lib/cx";
import { formatUsd } from "../lib/format";
import type { ConflictRow } from "../models";
import { useOptionalSiktoTransport } from "../transport";
import type { ConflictResolution } from "../types";
import { Button } from "./Button";
import { Slabs } from "./Slabs";
import { Tag } from "./Tag";

export interface ThreeWayConflictModalProps {
  /** Renders the modal only when `true`. */
  open: boolean;
  changeSetId: string;
  stepKey: string;
  /** Connector owning the conflicting resource, e.g. `stripe`. */
  connector?: string;
  /** Human label of the conflicting resource, e.g. `stripe.charge ch_456`. */
  resourceLabel?: string;
  /** Conflicting fields with snapshot, production, and planned values. */
  rows: ConflictRow[];
  /** Accepted from existing callers; Force Apply stays off for everyone. */
  canForceApply?: boolean;
  /** Called with the reviewer resolution. */
  onResolve?: (resolution: ConflictResolution) => void | Promise<void>;
  /** Called when the reviewer asks the agent to re-plan with fresh state. */
  onRerunAgent?: () => void | Promise<void>;
  onClose?: () => void;
  /** Words on the three buttons. */
  actionLabels?: { drop: string; rerun: string; force: string };
  className?: string;
}

const DEFAULT_ACTION_LABELS = {
  drop: "Drop Step",
  rerun: "Re-run Agent",
  force: "Force Apply",
};

/** `duration.base` and `easing.out` from `design/tokens.json`. */
const BASE_DURATION_S = 0.26;
const EASE_OUT: [number, number, number, number] = [0.22, 1, 0.36, 1];
const MODAL_MOTION = {
  initial: { opacity: 0, y: 12 },
  animate: { opacity: 1, y: 0 },
  exit: { opacity: 0, y: 12 },
  transition: { duration: BASE_DURATION_S, ease: EASE_OUT },
};

const REDUCED_MOTION = "(prefers-reduced-motion: reduce)";

function subscribeMotion(onChange: () => void): () => void {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return () => {};
  }
  const query = window.matchMedia(REDUCED_MOTION);
  query.addEventListener?.("change", onChange);
  return () => query.removeEventListener?.("change", onChange);
}

function motionAllowedNow(): boolean {
  if (typeof window === "undefined" || typeof window.matchMedia !== "function") {
    return false;
  }
  if (typeof Element === "undefined" || typeof Element.prototype.animate !== "function") {
    return false;
  }
  return !window.matchMedia(REDUCED_MOTION).matches;
}

const MONEY_FIELD = /amount|balanceUsd|cost|price/i;

function isMoneyField(field: string): boolean {
  return MONEY_FIELD.test(field);
}

/** `charge.status` reads `status`: the resource is already named next to it. */
function shortField(field: string): string {
  return field.replace(/^charge\./, "");
}

function formatValue(value: string, field: string): string {
  if (!isMoneyField(field) || value.includes("$")) return value;
  const numeric = Number(value);
  if (value.trim() === "" || !Number.isFinite(numeric)) return value;
  if (!field.includes("amount_refunded")) return formatUsd(numeric);
  // Stored in cents. Whole dollars drop the ".00" so the slab reads at a glance.
  return formatUsd(numeric / 100).replace(/\.00$/, "");
}

function isHashMismatchRow(row: ConflictRow): boolean {
  return [row.snapshotAgentValue, row.productionValue, row.agentPlanValue].some(
    (value) => value.includes("(hash mismatch)"),
  );
}

/**
 * 3-way business merge conflict dialog.
 *
 * Shows what the agent saw, what production says now, and what the agent
 * wants as three slabs. The production slab slips out of line. Force Apply is
 * always off: `changeSets:resolveConflict` accepts only `DROP_STEP` and
 * `RERUN_AGENT`. Radix Dialog owns focus entry, focus trapping, Escape and
 * focus return.
 */
export function ThreeWayConflictModal(props: ThreeWayConflictModalProps) {
  const {
    open,
    changeSetId,
    stepKey,
    connector,
    resourceLabel,
    rows,
    onResolve,
    onRerunAgent,
    onClose,
    actionLabels = DEFAULT_ACTION_LABELS,
    className,
  } = props;

  const transport = useOptionalSiktoTransport();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);
  const motionAllowed = useSyncExternalStore(
    subscribeMotion,
    motionAllowedNow,
    () => false,
  );

  const visibleRows = rows.filter((row) => !isHashMismatchRow(row));
  const primaryRow =
    visibleRows.find((row) => isMoneyField(row.field)) ?? visibleRows[0];
  const secondaryRows = primaryRow
    ? visibleRows.filter((row) => row !== primaryRow)
    : [];
  const isWallet =
    connector === "hedra" ||
    visibleRows.some((row) => row.field.includes("wallet.balanceUsd"));

  const title = isWallet
    ? "The Hedra wallet changed"
    : "Production already refunded this charge";
  const stopped = isWallet
    ? "The merge stopped. No job started."
    : "The merge stopped. Nothing was sent.";
  const fieldPath = primaryRow
    ? `${resourceLabel ?? connector ?? ""} ${shortField(primaryRow.field)}`.trim()
    : (resourceLabel ?? stepKey);

  async function resolve(resolution: ConflictResolution) {
    setBusy(true);
    setError(null);
    try {
      if (onResolve) {
        await onResolve(resolution);
      } else {
        await transport?.resolveConflict?.(changeSetId, stepKey, resolution);
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : "Failed to resolve the conflict");
    } finally {
      setBusy(false);
    }
  }

  async function rerunAgent() {
    setBusy(true);
    setError(null);
    try {
      if (onRerunAgent) {
        await onRerunAgent();
      } else if (onResolve) {
        await onResolve("RERUN_AGENT");
      } else {
        await transport?.resolveConflict?.(changeSetId, stepKey, "RERUN_AGENT");
      }
    } catch (cause: unknown) {
      setError(cause instanceof Error ? cause.message : "Failed to re-run the agent");
    } finally {
      setBusy(false);
    }
  }

  const dropTitle = isWallet ? "Leave out the video" : "Leave out the refund";
  const dropResult = isWallet
    ? "Keep the other steps. They can still run after you approve again."
    : "Keep the other steps. The email that waits for the refund is left out too.";
  const rerunResult = isWallet
    ? "It reads the wallet as it is now and opens a new version."
    : "It reads production as it is now and opens a new version.";
  const forceTitle = isWallet ? "Run every job anyway" : "Send the refund anyway";
  const forceResult = isWallet
    ? "This demo keeps it off, because the wallet cannot pay for every job."
    : "This demo keeps it off, because Stripe already has this refund.";
  const choices = [
    {
      title: dropTitle,
      result: dropResult,
      label: actionLabels.drop,
      onChoose: () => void resolve("DROP_STEP"),
    },
    {
      title: "Let the agent plan again",
      result: rerunResult,
      label: actionLabels.rerun,
      onChoose: () => void rerunAgent(),
    },
    // No handler: the backend refuses FORCE_APPLY for everyone.
    { title: forceTitle, result: forceResult, label: actionLabels.force },
  ];

  const portal = open ? (
    <Dialog.Portal key="conflict-modal" forceMount>
      <Dialog.Overlay asChild forceMount>
        <m.div
          {...(motionAllowed
            ? {
                initial: { opacity: 0 },
                animate: { opacity: 1 },
                exit: { opacity: 0 },
                transition: { duration: BASE_DURATION_S, ease: EASE_OUT },
              }
            : {})}
          className="fixed inset-0 z-50 bg-surface-scrim"
        />
      </Dialog.Overlay>
      <Dialog.Content
        asChild
        forceMount
        onOpenAutoFocus={() => {
          openerRef.current =
            document.activeElement instanceof HTMLElement
              ? document.activeElement
              : null;
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault();
          openerRef.current?.focus();
        }}
      >
        <m.div
          {...(motionAllowed ? MODAL_MOTION : {})}
          className={cx(
            "fixed inset-x-0 bottom-0 top-16 z-50 flex flex-col overflow-y-auto border-t border-line-hairline bg-surface-canvas text-ink-body focus:outline-none",
            className,
          )}
        >
          <header className="flex flex-col gap-1 px-4 pb-5 pt-2 lg:px-12 lg:pb-8 lg:pt-6">
            <div className="flex flex-col-reverse items-start lg:flex-row lg:justify-between lg:gap-6">
              <Dialog.Title className="text-title font-medium leading-tight tracking-[-0.01em] text-ink-primary lg:text-headline lg:leading-[1.06] lg:tracking-[-0.02em]">
                {title}
              </Dialog.Title>
              {onClose ? (
                <Dialog.Close className="min-h-11 shrink-0 whitespace-nowrap text-review font-medium text-ink-primary hover:underline">
                  Decide later
                </Dialog.Close>
              ) : null}
            </div>
            <div className="flex flex-col gap-x-6 gap-y-1 lg:flex-row lg:flex-wrap lg:items-center">
              <Tag tone="production" />
              <Dialog.Description className="text-body">
                {stopped}
              </Dialog.Description>
              <p className="break-words font-mono text-support text-ink-muted">
                {fieldPath}
              </p>
              {secondaryRows.map((row) => (
                <p
                  key={row.field}
                  className="break-words font-mono text-support text-ink-muted"
                >
                  {shortField(row.field)}: {formatValue(row.snapshotAgentValue, row.field)},
                  now {formatValue(row.productionValue, row.field)}
                </p>
              ))}
            </div>
          </header>

          {primaryRow ? (
            <Slabs
              className="shrink-0"
              slipped
              seen={{
                label: isWallet ? "Wallet when it looked" : "When the agent looked",
                value: formatValue(primaryRow.snapshotAgentValue, primaryRow.field),
              }}
              production={{
                label: isWallet ? "Wallet now" : "Production now",
                value: formatValue(primaryRow.productionValue, primaryRow.field),
              }}
              agent={{
                label: isWallet ? "The plan costs" : "The agent wants",
                value: formatValue(primaryRow.agentPlanValue, primaryRow.field),
              }}
            />
          ) : null}

          <div className="grid grid-cols-1 pb-4 pt-3 lg:grid-cols-3 lg:py-6">
            {choices.map((choice, index) => (
              <section
                key={choice.title}
                className={cx(
                  "flex flex-col gap-4 p-4 lg:items-start lg:px-12",
                  index > 0 && "border-t border-line-hairline lg:border-t-0",
                )}
              >
                <div className="flex flex-col gap-1 lg:min-h-20">
                  <h3 className="text-body font-medium text-ink-primary">
                    {choice.title}
                  </h3>
                  <p className="text-review">{choice.result}</p>
                </div>
                <Button
                  variant={index === 0 ? "primary" : "secondary"}
                  disabled={busy || !choice.onChoose}
                  onClick={choice.onChoose}
                >
                  {choice.label}
                </Button>
              </section>
            ))}
          </div>

          {error ? (
            <p
              className="px-4 pb-6 text-review text-role-permanent lg:px-12"
              role="alert"
            >
              {error}
            </p>
          ) : null}
        </m.div>
      </Dialog.Content>
    </Dialog.Portal>
  ) : null;

  return (
    <LazyMotion features={domMin}>
      <MotionConfig reducedMotion="user">
        <Dialog.Root
          open={open}
          onOpenChange={(nextOpen) => {
            if (!nextOpen) onClose?.();
          }}
        >
          {motionAllowed ? (
            <AnimatePresence>{portal}</AnimatePresence>
          ) : (
            portal
          )}
        </Dialog.Root>
      </MotionConfig>
    </LazyMotion>
  );
}
