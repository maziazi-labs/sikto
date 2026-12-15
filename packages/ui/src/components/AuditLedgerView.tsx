import { useMemo } from "react";

import { cx } from "../lib/cx";
import { formatTimestamp, truncateHash } from "../lib/format";
import type { AuditLedgerEntry } from "../models";
import { SignatureBadge } from "./Badges";

export interface AuditLedgerViewProps {
  /** Append-only, hash-chained ledger entries of one Business PR. */
  entries: AuditLedgerEntry[];
  className?: string;
}

/**
 * Hash-chained audit ledger view.
 *
 * Each row links `prevEntryHash → entryHash`; the panel reports whether the
 * chain links are intact and whether the Ed25519 signature of the entry
 * verified. Recomputing the hashes themselves is the transport's job — this
 * view only checks the linkage the backend returned.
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
        "overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950",
        className,
      )}
      aria-label="Audit ledger"
    >
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-zinc-200 px-4 py-2.5 dark:border-zinc-800">
        <h3 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          Audit ledger
        </h3>
        <span
          className={cx(
            "inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-[11px] font-medium ring-1 ring-inset",
            chain.verified
              ? "bg-emerald-500/10 text-emerald-700 ring-emerald-500/25 dark:text-emerald-300"
              : "bg-red-500/10 text-red-700 ring-red-500/25 dark:text-red-300",
          )}
          data-chain-verified={chain.verified ? "true" : "false"}
        >
          {chain.verified
            ? "Hash chain linked"
            : `Hash chain broken at entry ${(chain.brokenAt ?? 0) + 1}`}
        </span>
      </header>

      {entries.length === 0 ? (
        <p className="px-4 py-6 text-sm text-zinc-500 dark:text-zinc-400">
          No audit entry recorded yet.
        </p>
      ) : (
        <ol className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {entries.map((entry, index) => {
            const isBroken =
              chain.brokenAt === index &&
              entry.prevEntryHash !== entries[index - 1]?.entryHash;
            return (
              <li key={`${entry.entryHash}-${index}`} className="flex flex-col gap-1.5 px-4 py-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <span className="flex items-center gap-2">
                    <span className="font-mono text-[11px] text-zinc-400">#{index + 1}</span>
                    <span className="text-[13px] font-medium text-zinc-900 dark:text-zinc-100">
                      {entry.eventType}
                    </span>
                    {entry.actorId ? (
                      <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                        {entry.actorId}
                      </span>
                    ) : null}
                  </span>
                  <span className="flex items-center gap-2">
                    {entry.signatureVerified !== undefined ? (
                      <SignatureBadge verified={entry.signatureVerified} />
                    ) : null}
                    <span className="font-mono text-[11px] text-zinc-500 dark:text-zinc-400">
                      {formatTimestamp(entry.timestamp)}
                    </span>
                  </span>
                </div>

                <div className="flex flex-wrap items-center gap-1.5 font-mono text-[11px]">
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
                    prev {truncateHash(entry.prevEntryHash)}
                  </span>
                  <span aria-hidden="true" className="text-zinc-400">
                    →
                  </span>
                  <span
                    className={cx(
                      "rounded px-1.5 py-0.5 font-medium",
                      isBroken
                        ? "bg-red-500/10 text-red-700 dark:text-red-300"
                        : "bg-emerald-500/10 text-emerald-700 dark:text-emerald-300",
                    )}
                  >
                    entry {truncateHash(entry.entryHash)}
                  </span>
                  <span className="rounded bg-zinc-100 px-1.5 py-0.5 text-zinc-500 dark:bg-zinc-800 dark:text-zinc-400">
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
