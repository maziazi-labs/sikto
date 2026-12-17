/**
 * GitHub connector manifest (`@sikto/registry/github`).
 *
 * Key semantics:
 *   - `pulls.get` / `issues.get` watch business fields (`state`, `head.sha`,
 *     `labels`, `assignees`). HTTP `etag` is deliberately NOT a watched CAS
 *     field: it changes on every page representation and would trigger false
 *     conflicts in `fieldHash`.
 *   - `issues.update` / `issues.setLabels` are Tier 1 and carry inverse
 *     templates that restore the captured before-snapshot.
 *   - `pulls.create` defaults to a draft PR (Tier 2 `NATIVE_DRAFT`).
 *   - `pulls.merge` is Tier 3 guarded by `CONDITIONAL_GUARD`
 *     (`expected_head_sha`); `issues.createComment` uses marker correlation
 *     metadata.
 */

import type { ActionCapabilitySpec, ConnectorManifest } from "../types.js";

export const GITHUB_MANIFEST_VERSION = "1.0.0";
export const GITHUB_ISSUE_WATCHED_FIELDS = [
  "state",
  "labels",
  "assignees",
] as const;
export const GITHUB_PULL_WATCHED_FIELDS = [
  "state",
  "head.sha",
  "labels",
  "assignees",
] as const;

function issueIdentity(before: Record<string, unknown>): Record<string, unknown> {
  const identity: Record<string, unknown> = {};
  for (const key of ["owner", "repo"] as const) {
    if (before[key] !== undefined) identity[key] = before[key];
  }
  const issueNumber = before.issue_number ?? before.number;
  if (issueNumber !== undefined) identity.issue_number = issueNumber;
  return identity;
}

function pickFields(
  before: Record<string, unknown>,
  fields: readonly string[],
): Record<string, unknown> {
  const picked: Record<string, unknown> = {};
  for (const field of fields) {
    if (before[field] !== undefined) picked[field] = before[field];
  }
  return picked;
}

function issueLabel(before: unknown, args: Record<string, unknown>): string {
  const record =
    typeof before === "object" && before !== null
      ? (before as Record<string, unknown>)
      : {};
  const number = args.issue_number ?? args.number ?? record.issue_number ?? record.number;
  return number !== undefined ? `#${String(number)}` : "(unknown)";
}

const issuesGet: ActionCapabilitySpec = {
  action: "issues.get",
  mode: "READ",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "NONE",
  watchedCasFields: [...GITHUB_ISSUE_WATCHED_FIELDS],
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: `Read GitHub issue ${issueLabel(before, args)}.`,
  }),
};

const pullsGet: ActionCapabilitySpec = {
  action: "pulls.get",
  mode: "READ",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "NONE",
  // Never add `etag` here: see module doc.
  watchedCasFields: [...GITHUB_PULL_WATCHED_FIELDS],
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: `Read GitHub pull request ${issueLabel(before, args)}.`,
  }),
};

const issuesUpdate: ActionCapabilitySpec = {
  action: "issues.update",
  mode: "WRITE",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "NONE",
  watchedCasFields: [...GITHUB_ISSUE_WATCHED_FIELDS],
  inverseTemplate: {
    action: "issues.update",
    mapArgsFromBefore: (before) => ({
      ...issueIdentity(before),
      ...pickFields(before, ["title", "body", "state", "labels", "assignees"]),
    }),
  },
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: `Update GitHub issue ${issueLabel(before, args)} (state ${String(args.state ?? "unchanged")}).`,
  }),
};

const issuesSetLabels: ActionCapabilitySpec = {
  action: "issues.setLabels",
  mode: "WRITE",
  reversibilityTier: "REVERSIBLE",
  idempotencyStrategy: "NONE",
  watchedCasFields: ["labels"],
  editableFields: ["labels"],
  inverseTemplate: {
    action: "issues.setLabels",
    mapArgsFromBefore: (before) => ({
      ...issueIdentity(before),
      ...(before.labels !== undefined ? { labels: before.labels } : {}),
    }),
  },
  estimateBlastRadius: (before, args) => {
    const labels = Array.isArray(args.labels) ? args.labels : [];
    return {
      affectedRecords: 1,
      summary: `Set labels on GitHub issue ${issueLabel(before, args)} (${labels.length} label(s)).`,
    };
  },
};

const pullsCreate: ActionCapabilitySpec = {
  action: "pulls.create",
  mode: "WRITE",
  reversibilityTier: (args) =>
    args.draft === true ? "NATIVE_DRAFT" : "IRREVERSIBLE_OUTBOX",
  idempotencyStrategy: "NONE",
  watchedCasFields: [...GITHUB_PULL_WATCHED_FIELDS],
  editableFields: ["title", "body"],
  estimateBlastRadius: (_before, args) => ({
    affectedRecords: 1,
    summary: `Open ${args.draft === true ? "draft " : ""}GitHub pull request "${typeof args.title === "string" ? args.title : "(untitled)"}" from ${typeof args.head === "string" ? args.head : "(head)"} into ${typeof args.base === "string" ? args.base : "(base)"}.`,
  }),
};

const pullsMerge: ActionCapabilitySpec = {
  action: "pulls.merge",
  mode: "WRITE",
  reversibilityTier: "IRREVERSIBLE_OUTBOX",
  idempotencyStrategy: "CONDITIONAL_GUARD",
  watchedCasFields: ["state", "head.sha"],
  commitBarrier: true,
  lossyWarning:
    "Merging a pull request is not automatically undone; a revert PR is required.",
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: `Merge GitHub pull request ${issueLabel(before, args)} guarded by expected_head_sha ${typeof args.expected_head_sha === "string" ? args.expected_head_sha : "(missing)"}.`,
  }),
};

const issuesCreateComment: ActionCapabilitySpec = {
  action: "issues.createComment",
  mode: "WRITE",
  reversibilityTier: "IRREVERSIBLE_OUTBOX",
  idempotencyStrategy: "CORRELATION_METADATA",
  watchedCasFields: [...GITHUB_ISSUE_WATCHED_FIELDS],
  commitBarrier: true,
  estimateBlastRadius: (before, args) => ({
    affectedRecords: 1,
    summary: `Post GitHub comment on issue ${issueLabel(before, args)} with a correlation marker.`,
  }),
};

export const githubManifest: ConnectorManifest = {
  connector: "github",
  version: GITHUB_MANIFEST_VERSION,
  mcpToolBindings: {
    github_issues_get: { canonicalAction: "issues.get" },
    github_pulls_get: { canonicalAction: "pulls.get" },
    github_issues_update: {
      canonicalAction: "issues.update",
      mapArgs: (raw) => {
        const { number, ...rest } = raw;
        return number !== undefined && rest.issue_number === undefined
          ? { ...rest, issue_number: number }
          : { ...rest };
      },
    },
    github_issues_set_labels: { canonicalAction: "issues.setLabels" },
    github_set_labels: { canonicalAction: "issues.setLabels" },
    github_pulls_create: {
      canonicalAction: "pulls.create",
      mapArgs: (raw) => ({ draft: true, ...raw }),
    },
    github_pulls_merge: { canonicalAction: "pulls.merge" },
    github_issues_create_comment: { canonicalAction: "issues.createComment" },
  },
  actions: {
    "issues.get": issuesGet,
    "pulls.get": pullsGet,
    "issues.update": issuesUpdate,
    "issues.setLabels": issuesSetLabels,
    "pulls.create": pullsCreate,
    "pulls.merge": pullsMerge,
    "issues.createComment": issuesCreateComment,
  },
};

export default githubManifest;
