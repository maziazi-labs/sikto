/**
 * Linear connector manifest (`@sikto/registry/linear`).
 *
 * Key semantics:
 *   - `issues.update` is Tier 1 and carries an inverse template that restores
 *     the captured before-snapshot (state-equality reconcile).
 *   - `issues.create` is Tier 1 with `CLIENT_UUID` idempotency.
 *   - `comments.create` is Tier 3 with `CORRELATION_METADATA` markers
 *     (`<!-- sikto:stepKey -->`).
 */

import type { ActionCapabilitySpec, ConnectorManifest } from "../types.js";

export const LINEAR_MANIFEST_VERSION = "1.0.0";
export const LINEAR_CANCELED_STATE_ID = "state_canceled";
export const LINEAR_WATCHED_CAS_FIELDS = [
  "updatedAt",
  "stateId",
  "assigneeId",
  "priority",
] as const;

const REVERTIBLE_ISSUE_FIELDS = [
  "id",
  "title",
  "description",
  "stateId",
  "assigneeId",
  "priority",
] as const;

function canceledStateIdFrom(before: Record<string, unknown>): string {
  const direct = before.canceledStateId ?? before.cancelStateId;
  if (typeof direct === "string") return direct;
  const team = before.team;
  if (typeof team === "object" && team !== null) {
    const configured = (team as Record<string, unknown>).canceledStateId;
    if (typeof configured === "string") return configured;
  }
  // Deterministic showcase default; live integrations should pass the team's
  // canceled workflow state via `before.canceledStateId` or
  // `before.team.canceledStateId`.
  return LINEAR_CANCELED_STATE_ID;
}

function issueSummary(before: unknown, args: Record<string, unknown>): string {
  const record =
    typeof before === "object" && before !== null
      ? (before as Record<string, unknown>)
      : {};
  const issueId =
    typeof args.id === "string"
      ? args.id
      : typeof record.identifier === "string"
        ? record.identifier
        : typeof record.id === "string"
          ? record.id
          : "(unknown)";
  return issueId;
}

const issuesGet: ActionCapabilitySpec = {
  action: "issues.get",
  mode: "READ",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "NONE",
  watchedCasFields: [...LINEAR_WATCHED_CAS_FIELDS],
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: `Read Linear issue ${issueSummary(before, args)}.`,
  }),
};

const issuesUpdate: ActionCapabilitySpec = {
  action: "issues.update",
  mode: "WRITE",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "CONDITIONAL_GUARD",
  watchedCasFields: [...LINEAR_WATCHED_CAS_FIELDS],
  inverseTemplate: {
    action: "issues.update",
    mapArgsFromBefore: (before) => {
      const args: Record<string, unknown> = {};
      for (const field of REVERTIBLE_ISSUE_FIELDS) {
        if (before[field] !== undefined) args[field] = before[field];
      }
      return args;
    },
  },
  estimateBlastRadius: (before, args) => {
    const beforeRecord =
      typeof before === "object" && before !== null
        ? (before as Record<string, unknown>)
        : {};
    const from = typeof beforeRecord.stateId === "string" ? beforeRecord.stateId : "(unknown)";
    const to = typeof args.stateId === "string" ? args.stateId : from;
    return {
      affectedRecords: 1,
      summary: `Update Linear issue ${issueSummary(before, args)}: state ${from} -> ${to}.`,
    };
  },
};

const issuesCreate: ActionCapabilitySpec = {
  action: "issues.create",
  mode: "WRITE",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "CLIENT_UUID",
  watchedCasFields: [...LINEAR_WATCHED_CAS_FIELDS],
  inverseTemplate: {
    action: "issues.update",
    mapArgsFromBefore: (before, createdId) => {
      const id =
        createdId ??
        (typeof before.id === "string" ? before.id : undefined);
      const args: Record<string, unknown> = {
        stateId: canceledStateIdFrom(before),
      };
      if (id !== undefined) args.id = id;
      return args;
    },
  },
  estimateBlastRadius: (_before, args) => ({
    affectedRecords: 1,
    summary: `Create Linear issue "${typeof args.title === "string" ? args.title : "(untitled)"}" in team ${typeof args.teamId === "string" ? args.teamId : "(unknown)"}.`,
  }),
};

const commentsCreate: ActionCapabilitySpec = {
  action: "comments.create",
  mode: "WRITE",
  reversibilityTier: "IRREVERSIBLE_OUTBOX",
  idempotencyStrategy: "CORRELATION_METADATA",
  watchedCasFields: ["updatedAt"],
  commitBarrier: true,
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: `Post Linear comment on issue ${issueSummary(before, args)} (correlation marker <!-- sikto:stepKey -->).`,
  }),
};

export const linearManifest: ConnectorManifest = {
  connector: "linear",
  version: LINEAR_MANIFEST_VERSION,
  mcpToolBindings: {
    linear_issues_get: { canonicalAction: "issues.get" },
    linear_issues_update: {
      canonicalAction: "issues.update",
      mapArgs: (raw) => {
        const { issue_id: issueId, ...rest } = raw;
        return issueId !== undefined && rest.id === undefined
          ? { ...rest, id: issueId }
          : { ...rest };
      },
    },
    linear_issues_create: { canonicalAction: "issues.create" },
    linear_comments_create: { canonicalAction: "comments.create" },
  },
  actions: {
    "issues.get": issuesGet,
    "issues.update": issuesUpdate,
    "issues.create": issuesCreate,
    "comments.create": commentsCreate,
  },
};

export default linearManifest;
