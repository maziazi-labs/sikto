import * as Dialog from "@radix-ui/react-dialog";
import { useRef, useState } from "react";

import { cx } from "../lib/cx";
import { formatUsd } from "../lib/format";
import type { ConflictRow } from "../models";
import { useOptionalSiktoTransport } from "../transport";
import type { ConflictResolution } from "../types";
import { Button } from "./Button";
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
  className?: string;
}

const MONEY_FIELD = /amount|balanceUsd|cost|price/i;

function isMoneyField(field: string): boolean {
  return MONEY_FIELD.test(field);
}

function formatValue(value: string, field: string): string {
  if (!isMoneyField(field) || value.includes("$")) return value;
  const numeric = Number(value);
  if (value.trim() === "" || !Number.isFinite(numeric)) return value;
  return formatUsd(field.includes("amount_refunded") ? numeric / 100 : numeric);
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
    className,
  } = props;

  const transport = useOptionalSiktoTransport();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const openerRef = useRef<HTMLElement | null>(null);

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
    ? `${resourceLabel ?? connector ?? ""} ${primaryRow.field}`.trim()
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

  return (
    <Dialog.Root
      open={open}
      onOpenChange={(nextOpen) => {
        if (!nextOpen) onClose?.();
      }}
    >
      <Dialog.Portal>
        <Dialog.Overlay className="fixed inset-0 z-50 bg-surface-scrim" />
        <Dialog.Content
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
          className={cx(
            "fixed inset-0 z-50 flex flex-col overflow-y-auto bg-surface-raised text-ink-body focus:outline-none",
            "sm:inset-auto sm:left-1/2 sm:top-1/2 sm:max-h-[90vh] sm:w-[min(1440px,calc(100vw-2rem))] sm:-translate-x-1/2 sm:-translate-y-1/2 sm:rounded-panel sm:border sm:border-line-hairline",
            className,
          )}
        >
          <header className="flex flex-wrap items-start justify-between gap-4 border-b border-line-hairline px-4 py-4 sm:px-12 sm:py-6">
            <div>
              <Dialog.Title className="text-title font-semibold tracking-tight text-ink-primary">
                {title}
              </Dialog.Title>
              <Dialog.Description className="mt-2 text-review">
                {stopped}
              </Dialog.Description>
              <p className="mt-1 font-mono text-support text-ink-muted">
                {fieldPath}
              </p>
            </div>
            {onClose ? (
              <Dialog.Close asChild>
                <Button variant="secondary">Decide later</Button>
              </Dialog.Close>
            ) : null}
          </header>

          <div className="flex flex-1 flex-col gap-8 px-4 py-6 sm:px-12 sm:py-8">
            {primaryRow ? (
              <div className="grid grid-cols-1 gap-6 sm:grid-cols-3 sm:gap-4">
                <div className="flex flex-col gap-2">
                  <span className="text-support font-medium text-ink-body">
                    When the agent looked
                  </span>
                  <div className="bg-ink-primary px-6 py-8 text-ink-on-slab">
                    <p className="break-words font-mono text-value-phone font-semibold">
                      {formatValue(primaryRow.snapshotAgentValue, primaryRow.field)}
                    </p>
                  </div>
                </div>
                <div
                  className="ml-6 flex flex-col gap-2 sm:ml-0 sm:mt-12"
                  data-slab="production"
                >
                  <span className="flex items-center gap-2 text-support font-medium text-role-production">
                    Production now <Tag tone="production" />
                  </span>
                  <div className="bg-role-production px-6 py-8 text-ink-on-slab">
                    <p className="break-words font-mono text-value-phone font-semibold">
                      {formatValue(primaryRow.productionValue, primaryRow.field)}
                    </p>
                  </div>
                </div>
                <div className="flex flex-col gap-2">
                  <span className="text-support font-medium text-role-agent">
                    The agent wants
                  </span>
                  <div className="bg-role-agent px-6 py-8 text-ink-on-slab">
                    <p className="break-words font-mono text-value-phone font-semibold">
                      {formatValue(primaryRow.agentPlanValue, primaryRow.field)}
                    </p>
                  </div>
                </div>
              </div>
            ) : null}

            {secondaryRows.length > 0 ? (
              <ul className="space-y-2 text-support">
                {secondaryRows.map((row) => (
                  <li key={row.field} className="font-mono text-ink-body">
                    <span className="font-medium text-ink-primary">{row.field}</span>
                    {": "}
                    {[
                      formatValue(row.snapshotAgentValue, row.field),
                      formatValue(row.productionValue, row.field),
                      formatValue(row.agentPlanValue, row.field),
                    ].join(" · ")}
                  </li>
                ))}
              </ul>
            ) : null}

            <div className="grid grid-cols-1 gap-6 sm:grid-cols-3 sm:gap-4">
              <section className="flex flex-col gap-4 border-t border-line-hairline pt-4">
                <div>
                  <h3 className="text-body font-semibold text-ink-primary">
                    {dropTitle}
                  </h3>
                  <p className="mt-2 text-review">{dropResult}</p>
                </div>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    void resolve("DROP_STEP");
                  }}
                >
                  Drop Step
                </Button>
              </section>
              <section className="flex flex-col gap-4 border-t border-line-hairline pt-4">
                <div>
                  <h3 className="text-body font-semibold text-ink-primary">
                    Let the agent plan again
                  </h3>
                  <p className="mt-2 text-review">{rerunResult}</p>
                </div>
                <Button
                  variant="secondary"
                  disabled={busy}
                  onClick={() => {
                    void rerunAgent();
                  }}
                >
                  Re-run Agent
                </Button>
              </section>
              <section className="flex flex-col gap-4 border-t border-line-hairline pt-4">
                <div>
                  <h3 className="text-body font-semibold text-ink-primary">
                    {forceTitle}
                  </h3>
                  <p className="mt-2 text-review">{forceResult}</p>
                </div>
                <Button variant="danger" disabled>
                  Force Apply
                </Button>
              </section>
            </div>

            {error ? (
              <p className="text-review text-role-permanent" role="alert">
                {error}
              </p>
            ) : null}
          </div>
        </Dialog.Content>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
