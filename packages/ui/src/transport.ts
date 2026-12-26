import {
  createContext,
  createElement,
  useContext,
  useMemo,
  type ReactNode,
} from "react";

import type {
  ApprovalEvent,
  AuditLedgerEntry,
  ConflictRow,
  DagStep,
  PrInboxItem,
  ReadSnapshot,
  SemanticDiffEntry,
} from "./models";
import type {
  ConflictResolution,
  ReconcileDecision,
} from "./types";

/** Filter accepted by {@link SiktoTransport.listChangeSets}. */
export interface ChangeSetFilter {
  status?: PrInboxItem["status"][];
  kind?: PrInboxItem["kind"][];
  /** Restrict to a single agent run. */
  sessionId?: string;
}

/** Everything a surface needs to render one Business PR. */
export interface ChangeSetBundle {
  changeSet: PrInboxItem;
  steps: DagStep[];
  diff: SemanticDiffEntry[];
  audit: AuditLedgerEntry[];
  conflicts?: ConflictRow[];
  /** Read-set snapshots captured when the agent looked (F3). */
  readSnapshots?: ReadSnapshot[];
  /** Approval events recorded for this change set (F3). */
  approvals?: ApprovalEvent[];
}

/** Result of an inline edit: the new revision and its canonical plan hash. */
export interface StepRevision {
  revision: number;
  planHash: string;
}

/** Patch applied to a staged step. */
export interface StepArgsPatch {
  args?: Record<string, unknown>;
  omitted?: boolean;
}

/**
 * Transport contract between the UI layer and any Sikto backend.
 *
 * The web app implements it with Convex, the CLI and the desktop app implement
 * it with the local HTTP/SSE API. `@sikto/ui` never imports a backend SDK, so
 * the same components render on every surface.
 *
 * All methods are asynchronous and return promises; every method except
 * `listChangeSets` is optional so a read-only surface can opt in partially.
 */
export interface SiktoTransport {
  /** Loads the Business PRs visible to the current reviewer. */
  listChangeSets(filter?: ChangeSetFilter): Promise<PrInboxItem[]>;
  /** Loads a single Business PR with its steps, diff, and audit trail. */
  getChangeSet?(changeSetId: string): Promise<ChangeSetBundle>;
  /** Persists an inline step edit and returns the new revision + plan hash. */
  updateStepArgs?(
    changeSetId: string,
    stepKey: string,
    patch: StepArgsPatch,
  ): Promise<StepRevision>;
  /** Applies a reviewer resolution to a 3-way business merge conflict. */
  resolveConflict?(
    changeSetId: string,
    stepKey: string,
    resolution: ConflictResolution,
  ): Promise<void>;
  /** Applies a reconciliation decision on a Recovery PR. */
  reconcileStep?(
    changeSetId: string,
    stepKey: string,
    decision: ReconcileDecision,
  ): Promise<void>;
  /** Atomically locks the PR for execution. */
  approveAndLock?(changeSetId: string, expectedPlanHash: string): Promise<void>;
  /** Subscribes to realtime engine events; returns an unsubscribe function. */
  subscribe?(listener: (event: SiktoRealtimeEvent) => void): () => void;
}

/** Realtime event emitted by the commit engine. */
export interface SiktoRealtimeEvent {
  changeSetId: string;
  stepKey?: string;
  type:
    | "STEP_STATUS"
    | "CHANGESET_STATUS"
    | "HANDLE_RESOLVED"
    | "CONFLICT"
    | "AUDIT_APPENDED";
  payload?: Record<string, unknown>;
}

const SiktoTransportContext = createContext<SiktoTransport | null>(null);

export interface SiktoTransportProviderProps {
  transport: SiktoTransport;
  children: ReactNode;
}

/**
 * Provides the active {@link SiktoTransport} to every `@sikto/ui` component.
 *
 * Rendered with `createElement` so the module stays free of JSX-runtime
 * assumptions and can be imported from any React 19 renderer.
 */
export function SiktoTransportProvider(props: SiktoTransportProviderProps) {
  const { transport, children } = props;
  const value = useMemo(() => transport, [transport]);
  return createElement(SiktoTransportContext.Provider, { value }, children);
}

/**
 * Returns the active transport.
 *
 * @throws when no provider is mounted — a missing transport is a wiring bug,
 * not a recoverable runtime condition.
 */
export function useSiktoTransport(): SiktoTransport {
  const transport = useContext(SiktoTransportContext);
  if (!transport) {
    throw new Error(
      "useSiktoTransport() must be used inside <SiktoTransportProvider>",
    );
  }
  return transport;
}

/** Returns the active transport, or `null` when no provider is mounted. */
export function useOptionalSiktoTransport(): SiktoTransport | null {
  return useContext(SiktoTransportContext);
}
