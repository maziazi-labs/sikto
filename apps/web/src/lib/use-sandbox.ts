/**
 * React bindings for the deterministic sandbox store.
 *
 * `useSyncExternalStore` gives the page a stable snapshot of the store and
 * re-renders on every `SiktoTransport` event, so the DAG, diff, and inbox
 * update exactly like they do from Convex `useQuery`.
 */

import { useMemo, useSyncExternalStore } from "react";

import type { ChangeSetBundle, PrInboxItem } from "@sikto/ui";

import {
  sandboxTransport,
  type SandboxChangeSet,
} from "./sandbox-store";

function subscribe(onChange: () => void): () => void {
  return sandboxTransport.subscribe(() => onChange());
}

function getVersion(): number {
  return sandboxTransport.getVersion();
}

export interface SandboxSiktoData {
  transport: typeof sandboxTransport;
  items: PrInboxItem[];
  bundle: ChangeSetBundle | undefined;
  record: SandboxChangeSet | undefined;
  selectedChangeSetId: string | undefined;
  loading: boolean;
  error: string | undefined;
}

export function useSandboxSiktoData(
  selectedChangeSetId: string | undefined,
): SandboxSiktoData {
  const version = useSyncExternalStore(subscribe, getVersion, getVersion);
  const items = useMemo(() => sandboxTransport.listSync(), [version]);
  const effectiveId =
    selectedChangeSetId &&
    items.some((item) => item.changeSetId === selectedChangeSetId)
      ? selectedChangeSetId
      : items[0]?.changeSetId;

  const bundle = useMemo(
    () => (effectiveId ? sandboxTransport.getSync(effectiveId) : undefined),
    [effectiveId, version],
  );
  const record = useMemo(
    () => (effectiveId ? sandboxTransport.getRecord(effectiveId) : undefined),
    [effectiveId, version],
  );

  return {
    transport: sandboxTransport,
    items,
    bundle,
    record,
    selectedChangeSetId: effectiveId,
    loading: false,
    error: undefined,
  };
}
