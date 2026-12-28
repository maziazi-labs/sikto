import { useEffect, useMemo, useRef, useState } from "react";

import { cx } from "../lib/cx";
import { formatUsd } from "../lib/format";
import type { PrInboxItem } from "../models";
import { useOptionalSiktoTransport } from "../transport";
import type { ChangeSetStatus } from "../types";
import { KindBadge, PlanHashChip, RevisionChip, StatusBadge, TierBadge } from "./Badges";

const FILTERS: Array<{ id: "ALL" | ChangeSetStatus; label: string }> = [
  { id: "ALL", label: "All" },
  { id: "OPEN", label: "Open" },
  { id: "CONFLICT", label: "Conflict" },
  { id: "COMMITTING", label: "Committing" },
  { id: "MERGED", label: "Merged" },
  { id: "PARTIAL_FAILED", label: "Partial failed" },
];

export interface PrInboxListProps {
  /**
   * Rows to render. When omitted the list loads them through the ambient
   * {@link import("../transport").SiktoTransport} (context provider).
   */
  items?: PrInboxItem[];
  /** Optional filter forwarded to `transport.listChangeSets`. */
  filter?: { status?: ChangeSetStatus[]; kind?: PrInboxItem["kind"][] };
  /** Currently opened Business PR. */
  selectedChangeSetId?: string;
  /** Called when a reviewer opens a row. */
  onSelect?: (item: PrInboxItem) => void;
  loading?: boolean;
  emptyMessage?: string;
  /** Title, status and step count only: no filters, hashes or tiers. */
  plain?: boolean;
  className?: string;
}

/**
 * Inbox of Business PRs.
 *
 * Renders status (`OPEN` / `CONFLICT` / `COMMITTING` / `MERGED` /
 * `PARTIAL_FAILED`), flavour (`NORMAL` / `REVERT` / `RECOVERY`), revision
 * `v1` / `v2`, tier, and estimated cost for every PR.
 */
export function PrInboxList(props: PrInboxListProps) {
  const {
    items,
    filter,
    selectedChangeSetId,
    onSelect,
    loading: loadingProp,
    plain = false,
    emptyMessage = plain
      ? "No pull requests yet."
      : "No Business PRs in this workspace yet.",
    className,
  } = props;

  const transport = useOptionalSiktoTransport();
  const [loadedItems, setLoadedItems] = useState<PrInboxItem[]>([]);
  const [isLoadingState, setIsLoading] = useState<boolean>(items === undefined);
  const [loadVersion, setLoadVersion] = useState(0);
  const [error, setError] = useState<string | null>(null);
  const [activeFilter, setActiveFilter] = useState<"ALL" | ChangeSetStatus>("ALL");

  // Serialised so an inline `filter` object does not retrigger the load on
  // every render; the latest object is kept in a ref for the request itself.
  const filterKey = JSON.stringify(filter ?? null);
  const filterRef = useRef(filter);
  filterRef.current = filter;

  useEffect(() => {
    if (items !== undefined) {
      setIsLoading(false);
      return;
    }
    if (!transport) {
      setIsLoading(false);
      return;
    }
    let cancelled = false;
    setIsLoading(true);
    setError(null);
    transport
      .listChangeSets(filterRef.current)
      .then((result) => {
        if (!cancelled) {
          setLoadedItems(result);
        }
      })
      .catch((cause: unknown) => {
        if (!cancelled) {
          setError(cause instanceof Error ? cause.message : "Failed to load Business PRs");
        }
      })
      .finally(() => {
        if (!cancelled) {
          setIsLoading(false);
        }
      });
    return () => {
      cancelled = true;
    };
  }, [filterKey, items, transport, loadVersion]);

  const source = items ?? loadedItems;
  const visible = useMemo(() => {
    if (activeFilter === "ALL") {
      return source;
    }
    return source.filter((item) => item.status === activeFilter);
  }, [activeFilter, source]);

  // Controlled `items` always win: the skeleton must never stay visible once
  // the caller supplies rows (directly or after the transport load finished).
  // An explicit `loading` prop wins over local state. While the local load is
  // in flight, the empty message is withheld so a visitor never reads it as a
  // broken demo; it only appears once loading ends with zero rows.
  const isLoading = loadingProp ?? (items === undefined && isLoadingState);
  const showEmpty = !isLoading && !error && visible.length === 0;

  function retryLoad() {
    setLoadVersion((version) => version + 1);
  }

  return (
    <section
      className={cx(
        "flex flex-col overflow-hidden rounded-lg border border-zinc-200 bg-white dark:border-zinc-800 dark:bg-zinc-950",
        className,
      )}
      aria-label={plain ? "Pull requests" : "Business PR inbox"}
    >
      <header className="flex items-center justify-between gap-3 border-b border-zinc-200 px-4 py-3 dark:border-zinc-800">
        <h2 className="text-sm font-semibold tracking-tight text-zinc-900 dark:text-zinc-100">
          {plain ? "Pull requests" : "Business PRs"}
          <span className="ml-2 font-mono text-xs font-normal text-zinc-500 dark:text-zinc-400">
            {source.length}
          </span>
        </h2>
        {plain ? null : (
          <div className="flex flex-wrap items-center gap-1">
            {FILTERS.map((entry) => {
              const isActive = entry.id === activeFilter;
              return (
                <button
                  key={entry.id}
                  type="button"
                  aria-pressed={isActive}
                  onClick={() => setActiveFilter(entry.id)}
                  className={cx(
                    "rounded-md px-2 py-1 text-[11px] font-medium transition-colors",
                    isActive
                      ? "bg-zinc-900 text-white dark:bg-zinc-100 dark:text-zinc-900"
                      : "text-zinc-500 hover:bg-zinc-100 hover:text-zinc-900 dark:text-zinc-400 dark:hover:bg-zinc-800 dark:hover:text-zinc-100",
                  )}
                >
                  {entry.label}
                </button>
              );
            })}
          </div>
        )}
      </header>

      {error ? (
        <div
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-6 text-sm text-red-600 dark:text-red-400"
          role="alert"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={retryLoad}
            className="rounded-md border border-red-300 px-2 py-1 text-xs font-medium text-red-700 hover:bg-red-50 dark:border-red-500/40 dark:text-red-300 dark:hover:bg-red-500/10"
          >
            Try again
          </button>
        </div>
      ) : null}

      {isLoading ? (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800" aria-busy="true">
          {[0, 1, 2].map((row) => (
            <li key={row} className="px-4 py-3">
              <div className="h-3 w-2/3 animate-pulse rounded bg-zinc-200 dark:bg-zinc-800" />
            </li>
          ))}
        </ul>
      ) : null}

      {showEmpty ? (
        <p className="px-4 py-8 text-center text-sm text-zinc-500 dark:text-zinc-400">
          {emptyMessage}
        </p>
      ) : null}

      {visible.length > 0 ? (
        <ul className="divide-y divide-zinc-200 dark:divide-zinc-800">
          {visible.map((item) => {
            const isSelected = item.changeSetId === selectedChangeSetId;
            return (
              <li key={item.changeSetId}>
                <button
                  type="button"
                  onClick={() => onSelect?.(item)}
                  aria-current={isSelected ? "true" : undefined}
                  className={cx(
                    "flex w-full flex-col gap-2 px-4 py-3 text-left transition-colors",
                    isSelected
                      ? "bg-blue-50/70 dark:bg-blue-500/10"
                      : "hover:bg-zinc-50 dark:hover:bg-zinc-900",
                  )}
                >
                  {plain ? (
                    <>
                      <span className="text-review font-medium text-ink-primary">
                        {item.title}
                      </span>
                      <span className="flex flex-wrap items-center gap-2 text-support text-ink-muted">
                        <StatusBadge status={item.status} />
                        {item.kind === "NORMAL" ? null : (
                          <KindBadge kind={item.kind} />
                        )}
                        {item.stepCount ? (
                          <span>
                            {item.stepCount} step
                            {item.stepCount === 1 ? "" : "s"}
                          </span>
                        ) : null}
                      </span>
                    </>
                  ) : (
                    <>
                      <div className="flex items-start justify-between gap-3">
                        <span className="flex min-w-0 items-center gap-2">
                          <StatusBadge status={item.status} />
                          <KindBadge kind={item.kind} />
                          <span className="truncate text-sm font-medium text-zinc-900 dark:text-zinc-100">
                            {item.title}
                          </span>
                        </span>
                        <span className="flex shrink-0 items-center gap-2">
                          <RevisionChip revision={item.revision} />
                          <PlanHashChip planHash={item.planHash} />
                        </span>
                      </div>
                      <div className="flex flex-wrap items-center gap-2 text-[11px] text-zinc-500 dark:text-zinc-400">
                        <TierBadge tier={item.highestTier} short />
                        <span className="font-mono">{item.agentId}</span>
                        <span aria-hidden="true">·</span>
                        <span>{item.targetEnvironment}</span>
                        {typeof item.stepCount === "number" ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>
                              {item.stepCount} step{item.stepCount === 1 ? "" : "s"}
                            </span>
                          </>
                        ) : null}
                        {typeof item.estimatedCostUsd === "number" ? (
                          <>
                            <span aria-hidden="true">·</span>
                            <span className="font-mono">{formatUsd(item.estimatedCostUsd)}</span>
                          </>
                        ) : null}
                      </div>
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ul>
      ) : null}
    </section>
  );
}
