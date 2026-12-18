/**
 * `LocalHttpSseTransport` — browser transport for the CLI static SPA.
 *
 * Implements the same `SiktoTransport` contract as the Convex web transport,
 * but talks to the local `:4321` HTTP + SSE API served by `sikto demo`.
 */

import type {
  AuditLedgerEntry,
  ChangeSetBundle,
  ChangeSetFilter,
  ConflictResolution,
  DagStep,
  PrInboxItem,
  ReconcileDecision,
  SemanticDiffEntry,
  SiktoRealtimeEvent,
  SiktoTransport,
  StepArgsPatch,
  StepRevision,
} from "../../../ui/src/index";

interface ServerChangeSet {
  changeSetId: string;
  title: string;
  kind: PrInboxItem["kind"];
  status: PrInboxItem["status"];
  revision: number;
  planHash: string;
  targetEnvironment: PrInboxItem["targetEnvironment"];
  agentId: string;
  highestTier: PrInboxItem["highestTier"];
  estimatedCostUsd?: number;
  createdAt: number;
  stepCount: number;
  parentChangeSetId?: string;
  simulatedDrift?: boolean;
  simulatedFailureStepKey?: string;
  recoveryPr?: {
    title: string;
    sentryIssueUrl: string;
    sentryEventId: string;
  };
  revertPr?: {
    changeSetId: string;
    title: string;
    planHash: string;
  };
  sentEmails?: Array<{ to: string; subject: string; body: string }>;
}

interface ServerStep {
  stepKey: string;
  orderIndex: number;
  connector: string;
  action: string;
  reversibilityTier: DagStep["reversibilityTier"];
  status: DagStep["status"];
  symbolicHandle: string;
  productionResourceId?: string;
  dependsOnStepKeys: string[];
  errorSummary?: string;
  sentryEventId?: string;
}

interface ServerBundle {
  changeSet: ServerChangeSet;
  steps: ServerStep[];
  diff: Array<{
    path: string;
    before?: unknown;
    after?: unknown;
    change?: "added" | "removed" | "changed";
    stepKey?: string;
  }>;
  audit: Array<{
    eventType: string;
    payloadHash: string;
    prevEntryHash: string;
    entryHash: string;
    timestamp: number;
    actorId?: string;
  }>;
  conflicts: Array<{
    field: string;
    snapshotAgentValue: string;
    productionValue: string;
    agentPlanValue: string;
  }>;
}

function toInboxItem(record: ServerChangeSet): PrInboxItem {
  return {
    changeSetId: record.changeSetId,
    title: record.title,
    kind: record.kind,
    status: record.status,
    revision: record.revision,
    planHash: record.planHash,
    targetEnvironment: record.targetEnvironment,
    agentId: record.agentId,
    highestTier: record.highestTier,
    ...(record.estimatedCostUsd !== undefined
      ? { estimatedCostUsd: record.estimatedCostUsd }
      : {}),
    createdAt: record.createdAt,
    stepCount: record.stepCount,
    ...(record.parentChangeSetId !== undefined
      ? { parentChangeSetId: record.parentChangeSetId }
      : {}),
  };
}

function toDagStep(step: ServerStep): DagStep {
  return {
    stepKey: step.stepKey,
    orderIndex: step.orderIndex,
    connector: step.connector,
    action: step.action,
    reversibilityTier: step.reversibilityTier,
    status: step.status,
    ...(step.symbolicHandle ? { symbolicHandle: step.symbolicHandle } : {}),
    ...(step.productionResourceId !== undefined
      ? { productionResourceId: step.productionResourceId }
      : {}),
    dependsOnStepKeys: step.dependsOnStepKeys,
    ...(step.errorSummary !== undefined ? { errorSummary: step.errorSummary } : {}),
    ...(step.sentryEventId !== undefined ? { sentryEventId: step.sentryEventId } : {}),
  };
}

function toDiffEntry(entry: ServerBundle["diff"][number]): SemanticDiffEntry {
  const kind =
    entry.change === "added"
      ? "added"
      : entry.change === "removed"
        ? "removed"
        : entry.change === "changed"
          ? "modified"
          : undefined;
  return {
    path: entry.path,
    ...(entry.before !== undefined ? { before: entry.before } : {}),
    ...(entry.after !== undefined ? { after: entry.after } : {}),
    ...(kind !== undefined ? { kind } : {}),
  };
}

function toAudit(entry: ServerBundle["audit"][number]): AuditLedgerEntry {
  return {
    eventType: entry.eventType,
    payloadHash: entry.payloadHash,
    prevEntryHash: entry.prevEntryHash,
    entryHash: entry.entryHash,
    timestamp: entry.timestamp,
    signatureVerified: false,
    actorId: entry.actorId ?? "system",
  };
}

export class LocalHttpSseTransport implements SiktoTransport {
  private readonly baseUrl: string;

  constructor(baseUrl?: string) {
    this.baseUrl =
      baseUrl ??
      (typeof window !== "undefined"
        ? window.location.origin
        : "http://localhost:4321");
  }

  private async request<T>(path: string, init?: RequestInit): Promise<T> {
    const response = await fetch(`${this.baseUrl}${path}`, {
      headers: {
        accept: "application/json",
        ...(init?.body !== undefined ? { "content-type": "application/json" } : {}),
        ...(init?.headers ?? {}),
      },
      ...init,
    });
    if (!response.ok) {
      let message = `HTTP ${response.status}`;
      try {
        const body = (await response.json()) as { error?: unknown };
        if (typeof body.error === "string") message = body.error;
      } catch {
        // Keep the status-only message.
      }
      throw new Error(message);
    }
    return (await response.json()) as T;
  }

  async listChangeSets(filter: ChangeSetFilter = {}): Promise<PrInboxItem[]> {
    const query = new URLSearchParams();
    if (filter.sessionId) query.set("sessionId", filter.sessionId);
    const suffix = query.size > 0 ? `?${query.toString()}` : "";
    const records = await this.request<ServerChangeSet[]>(
      `/api/changesets${suffix}`,
    );
    return records
      .filter(
        (record) =>
          (!filter.status || filter.status.includes(record.status)) &&
          (!filter.kind || filter.kind.includes(record.kind)),
      )
      .map(toInboxItem);
  }

  async getChangeSet(changeSetId: string): Promise<ChangeSetBundle> {
    const bundle = await this.request<ServerBundle>(
      `/api/changesets/${encodeURIComponent(changeSetId)}`,
    );
    return {
      changeSet: toInboxItem(bundle.changeSet),
      steps: bundle.steps.map(toDagStep),
      diff: bundle.diff.map(toDiffEntry),
      audit: bundle.audit.map(toAudit),
      conflicts: bundle.conflicts.map((conflict) => ({
        ...conflict,
        drifted: true,
      })),
    };
  }

  async updateStepArgs(
    changeSetId: string,
    stepKey: string,
    patch: StepArgsPatch,
  ): Promise<StepRevision> {
    return this.request<StepRevision>(
      `/api/changesets/${encodeURIComponent(changeSetId)}/steps/${encodeURIComponent(stepKey)}`,
      {
        method: "PATCH",
        body: JSON.stringify(patch),
      },
    );
  }

  async resolveConflict(
    changeSetId: string,
    stepKey: string,
    resolution: ConflictResolution,
  ): Promise<void> {
    if (resolution === "DROP_STEP") {
      await this.updateStepArgs(changeSetId, stepKey, { omitted: true });
      return;
    }
    await this.reconcileStep(
      changeSetId,
      stepKey,
      resolution === "RERUN_AGENT" ? "RECONCILE_CHECK" : "CONFIRM_ALREADY_APPLIED",
    );
  }

  async reconcileStep(
    changeSetId: string,
    stepKey: string,
    decision: ReconcileDecision,
  ): Promise<void> {
    await this.request(
      `/api/changesets/${encodeURIComponent(changeSetId)}/reconcile/${encodeURIComponent(stepKey)}`,
      {
        method: "POST",
        body: JSON.stringify({ decision }),
      },
    );
  }

  async approveAndLock(changeSetId: string): Promise<void> {
    await this.request(
      `/api/changesets/${encodeURIComponent(changeSetId)}/merge`,
      { method: "POST", body: "{}" },
    );
  }

  async toggleDrift(
    changeSetId: string,
    simulatedFailureStepKey?: string | null,
  ): Promise<void> {
    const body: Record<string, unknown> = { changeSetId };
    if (simulatedFailureStepKey !== undefined) {
      body.simulatedFailureStepKey = simulatedFailureStepKey;
    }
    await this.request("/api/demo/toggle-drift", {
      method: "POST",
      body: JSON.stringify(body),
    });
  }

  async materializeRevert(changeSetId: string): Promise<void> {
    await this.request(
      `/api/changesets/${encodeURIComponent(changeSetId)}/revert`,
      { method: "POST", body: "{}" },
    );
  }

  subscribe(listener: (event: SiktoRealtimeEvent) => void): () => void {
    if (typeof EventSource === "undefined") return () => undefined;
    const source = new EventSource(`${this.baseUrl}/api/events`);
    const types: SiktoRealtimeEvent["type"][] = [
      "STEP_STATUS",
      "CHANGESET_STATUS",
      "HANDLE_RESOLVED",
      "CONFLICT",
      "AUDIT_APPENDED",
    ];
    for (const type of types) {
      source.addEventListener(type, (raw) => {
        try {
          const event = JSON.parse(
            (raw as MessageEvent<string>).data,
          ) as SiktoRealtimeEvent;
          listener(event);
        } catch {
          // Ignore malformed frames; the next refresh will recover.
        }
      });
    }
    return () => source.close();
  }
}
