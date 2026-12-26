import { useMemo } from "react";

import { cx } from "../lib/cx";
import { formatTimestamp, truncateHash } from "../lib/format";
import type { AuditLedgerEntry } from "../models";
import { SignatureBadge } from "./Badges";

export interface AuditLedgerViewProps {
  /** Append-only, hash-chained ledger entries of one pull request. */
  entries: AuditLedgerEntry[];
  className?: string;
}

/**
 * Hash-chained audit ledger view.
 *
 * Each row links `prevEntryHash → entryHash`; the panel reports whether the
 * chain links are intact. Recomputing the hashes themselves is the caller's
 * job — this view only checks the linkage the backend returned. A signature
 * badge renders only when the caller supplies `signatureVerified`.
 */
export function AuditLedgerView(props: AuditLedgerViewProps) {
  const { entries, className } = props;

  const chain = useMemo(() => {
    let brokenAt: number | null = null;
    for (let index = 1; index < entries.length; index += 1) {
      if (entries[index].prevEntryHash !== entries[index - 1].entryHash) {
        brokenAt = index;
        break;
      }
    }
    return { brokenAt, verified: brokenAt === null };
  }, [entries]);

  return (
    <section
      className={cx(
        "min-w-0 overflow-hidden rounded-panel border border-line-hairline bg-surface-raised",
        className,
      )}
      aria-label="Audit ledger"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-line-hairline px-4 py-2.5">
        <h3 className="text-body font-semibold tracking-tight text-ink-primary">
          Audit ledger
        </h3>
        <span
          className={cx(
            "inline-flex items-center gap-1 text-support font-medium",
            chain.verified ? "text-ink-primary" : "text-role-permanent",
          )}
          data-chain-verified={chain.verified ? "true" : "false"}
        >
          {chain.verified
            ? "Hash chain linked"
            : `Hash chain broken at entry ${(chain.brokenAt ?? 0) + 1}`}
        </span>
      </header>

      {entries.length === 0 ? (
        <p className="px-4 py-6 text-support text-ink-muted">
          No audit entry recorded yet.
        </p>
      ) : (
        <ol className="divide-y divide-line-hairline">
          {entries.map((entry, index) => {
            const isBroken =
              chain.brokenAt === index &&
              entry.prevEntryHash !== entries[index - 1]?.entryHash;
            return (
              <li key={`${entry.entryHash}-${index}`} className="flex min-w-0 flex-col gap-1.5 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex min-w-0 flex-wrap items-center gap-2">
                    <span className="font-mono text-support text-ink-muted">#{index + 1}</span>
                    <span className="break-words text-support font-medium text-ink-primary">
                      {entry.eventType}
                    </span>
                    {entry.actorId ? (
                      <span className="break-all font-mono text-support text-ink-muted">
                        {entry.actorId}
                      </span>
                    ) : null}
                  </span>
                  <span className="flex shrink-0 items-center gap-2">
                    {entry.signatureVerified !== undefined ? (
                      <SignatureBadge verified={entry.signatureVerified} />
                    ) : null}
                    <span className="font-mono text-support whitespace-nowrap text-ink-muted">
                      {formatTimestamp(entry.timestamp)}
                    </span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 font-mono text-support">
                  <span className="rounded-control bg-surface-hover px-1.5 py-0.5 text-ink-muted">
                    prev {truncateHash(entry.prevEntryHash)}
                  </span>
                  <span aria-hidden="true" className="text-ink-muted">
                    →
                  </span>
                  <span
                    className={cx(
                      "rounded-control px-1.5 py-0.5 font-medium",
                      isBroken
                        ? "text-role-permanent"
                        : "text-ink-primary",
                    )}
                  >
                    entry {truncateHash(entry.entryHash)}
                  </span>
                  <span className="rounded-control bg-surface-hover px-1.5 py-0.5 text-ink-muted">
                    payload {truncateHash(entry.payloadHash)}
                  </span>
                </div>
              </li>
            );
          })}
        </ol>
      )}
    </section>
  );
}
