/**
 * React bindings for the deterministic sandbox store and the per-visitor
 * sandbox session.
 *
 * `useSyncExternalStore` gives the page a stable snapshot of the store and
 * re-renders on every `SiktoTransport` event, so the DAG, diff, and inbox
 * update exactly like they do from Convex `useQuery`.
 */

import { useCallback, useEffect, useMemo, useState, useSyncExternalStore } from "react";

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

/** localStorage key that holds the visitor's Sandbox Mode session id. */
export const DEMO_SESSION_STORAGE_KEY = "sikto.demoSessionId";

export type SandboxScenario = "double-billing";

export interface DemoSessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

function browserStorage(): DemoSessionStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

export function generateDemoSessionId(): string {
  const random =
    typeof crypto !== "undefined" && typeof crypto.randomUUID === "function"
      ? crypto.randomUUID()
      : `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
  return `sandbox-${random}`;
}

function storeDemoSessionId(
  storage: DemoSessionStorage | null,
  demoSessionId: string,
): void {
  if (!storage) return;
  try {
    storage.setItem(DEMO_SESSION_STORAGE_KEY, demoSessionId);
  } catch {
    // Private mode or a full quota: the in-memory session still works.
  }
}

/**
 * Read the visitor's `demoSessionId`, generating and persisting one on the
 * first visit so every browser keeps its own sandbox session.
 */
export function resolveDemoSessionId(
  storage: DemoSessionStorage | null = browserStorage(),
  generate: () => string = generateDemoSessionId,
): string {
  let existing: string | null = null;
  try {
    existing = storage?.getItem(DEMO_SESSION_STORAGE_KEY)?.trim() ?? null;
  } catch {
    existing = null;
  }
  if (existing) return existing;
  const created = generate();
  storeDemoSessionId(storage, created);
  return created;
}

export function useDemoSessionId(): {
  demoSessionId: string;
  resetDemoSessionId: () => void;
} {
  const [demoSessionId, setDemoSessionId] = useState("");

  useEffect(() => {
    setDemoSessionId(resolveDemoSessionId());
  }, []);

  const resetDemoSessionId = useCallback(() => {
    const next = generateDemoSessionId();
    storeDemoSessionId(browserStorage(), next);
    setDemoSessionId(next);
  }, []);

  return { demoSessionId, resetDemoSessionId };
}
