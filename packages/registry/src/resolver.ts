/**
 * Capability resolution, fail-safe defaults, and diff helpers.
 *
 * The registry is an allow-list: a raw MCP tool that is not bound in
 * `ConnectorManifest.mcpToolBindings` must never inherit optimistic metadata.
 * It is routed to the fail-safe default instead:
 *
 *   - reversibility tier `IRREVERSIBLE_OUTBOX`
 *   - idempotency strategy `NONE`
 *   - commit barrier required
 *   - generic JSON diff (no connector-specific matcher)
 */

import { readWatchedField } from "@sikto/core";

import type {
  ActionCapabilitySpec,
  ActionEvaluation,
  ConnectorManifest,
  IdempotencyStrategy,
  InverseAction,
  McpToolBinding,
  ResolvedActionCapability,
  ResolvedMcpTool,
  ReversibilityTier,
  SemanticDiffEntry,
  SemanticDiffResult,
} from "./types.js";

export const FAIL_SAFE_REVERSIBILITY_TIER: ReversibilityTier =
  "IRREVERSIBLE_OUTBOX";
export const FAIL_SAFE_IDEMPOTENCY_STRATEGY: IdempotencyStrategy = "NONE";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function deepEqual(a: unknown, b: unknown): boolean {
  if (a === b || (a !== a && b !== b)) return true;
  if (typeof a !== typeof b || a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    return a.length === b.length && a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const aRecord = a as Record<string, unknown>;
    const bRecord = b as Record<string, unknown>;
    const aKeys = Object.keys(aRecord);
    const bKeys = Object.keys(bRecord);
    return (
      aKeys.length === bKeys.length &&
      aKeys.every(
        (key) =>
          Object.prototype.hasOwnProperty.call(bRecord, key) &&
          deepEqual(aRecord[key], bRecord[key]),
      )
    );
  }
  return false;
}

function joinPath(basePath: string, key: string): string {
  return basePath.length > 0 ? `${basePath}.${key}` : key;
}

/**
 * Generic JSON diff: recursively compares any two JSON values and returns
 * field-level `added` / `removed` / `changed` entries.
 *
 * This is the diff used by the fail-safe default for raw MCP tools with an
 * unknown schema, and the building block for connector semantic diffs.
 */
export function diffJson(
  before: unknown,
  after: unknown,
  basePath = "",
): SemanticDiffEntry[] {
  if (deepEqual(before, after)) return [];

  if (before === undefined) {
    if (isRecord(after)) {
      return Object.entries(after)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => ({
          path: joinPath(basePath, key),
          before: undefined,
          after: value,
          change: "added" as const,
        }));
    }
    return [{ path: basePath || "$", before, after, change: "added" }];
  }

  if (after === undefined) {
    if (isRecord(before)) {
      return Object.entries(before)
        .filter(([, value]) => value !== undefined)
        .map(([key, value]) => ({
          path: joinPath(basePath, key),
          before: value,
          after: undefined,
          change: "removed" as const,
        }));
    }
    return [{ path: basePath || "$", before, after, change: "removed" }];
  }

  if (isRecord(before) && isRecord(after)) {
    const entries: SemanticDiffEntry[] = [];
    const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
    for (const key of keys) {
      const childPath = joinPath(basePath, key);
      const inBefore =
        Object.prototype.hasOwnProperty.call(before, key) && before[key] !== undefined;
      const inAfter =
        Object.prototype.hasOwnProperty.call(after, key) && after[key] !== undefined;
      if (!inBefore && inAfter) {
        entries.push({ path: childPath, before: undefined, after: after[key], change: "added" });
      } else if (inBefore && !inAfter) {
        entries.push({ path: childPath, before: before[key], after: undefined, change: "removed" });
      } else {
        entries.push(...diffJson(before[key], after[key], childPath));
      }
    }
    return entries;
  }

  if (Array.isArray(before) && Array.isArray(after)) {
    const entries: SemanticDiffEntry[] = [];
    const max = Math.max(before.length, after.length);
    for (let index = 0; index < max; index += 1) {
      const childPath = `${basePath}[${index}]`;
      if (index >= before.length) {
        entries.push({ path: childPath, before: undefined, after: after[index], change: "added" });
      } else if (index >= after.length) {
        entries.push({ path: childPath, before: before[index], after: undefined, change: "removed" });
      } else {
        entries.push(...diffJson(before[index], after[index], childPath));
      }
    }
    return entries;
  }

  return [{ path: basePath || "$", before, after, change: "changed" }];
}

/** Alias that makes the fail-safe "generic JSON diff" explicit at call sites. */
export const buildGenericJsonDiff = diffJson;

/**
 * Resolve the effective reversibility tier of an action for concrete args.
 */
export function resolveReversibilityTier(
  spec: Pick<ActionCapabilitySpec, "reversibilityTier">,
  args: Record<string, unknown> = {},
): ReversibilityTier {
  return typeof spec.reversibilityTier === "function"
    ? spec.reversibilityTier(args)
    : spec.reversibilityTier;
}

function createFailSafeActionSpec(action: string): ActionCapabilitySpec {
  return {
    action,
    mode: "WRITE",
    reversibilityTier: FAIL_SAFE_REVERSIBILITY_TIER,
    idempotencyStrategy: FAIL_SAFE_IDEMPOTENCY_STRATEGY,
    watchedCasFields: [],
    commitBarrier: true,
    estimateBlastRadius: (before, args) => {
      void before;
      return {
        affectedRecords: 1,
        summary: `Unregistered MCP tool "${action}" has no connector manifest; fail-safe IRREVERSIBLE_OUTBOX with generic JSON diff (${Object.keys(args).length} arg(s)).`,
      };
    },
  };
}

function createFailSafeCapability(
  connector: string,
  action: string,
): ResolvedActionCapability {
  const spec = createFailSafeActionSpec(action);
  return {
    connector,
    action,
    spec,
    reversibilityTier: FAIL_SAFE_REVERSIBILITY_TIER,
    idempotencyStrategy: FAIL_SAFE_IDEMPOTENCY_STRATEGY,
    failSafe: true,
  };
}

/**
 * Resolve a canonical action against a manifest. Unknown actions fall back to
 * the fail-safe default instead of throwing.
 */
export function resolveActionCapability(
  manifest: ConnectorManifest | null | undefined,
  action: string,
  args: Record<string, unknown> = {},
): ResolvedActionCapability {
  const spec =
    manifest && Object.prototype.hasOwnProperty.call(manifest.actions, action)
      ? manifest.actions[action]
      : undefined;
  if (!manifest || !spec) {
    return createFailSafeCapability(manifest?.connector ?? "unknown", action);
  }
  return {
    connector: manifest.connector,
    action,
    spec,
    reversibilityTier: resolveReversibilityTier(spec, args),
    idempotencyStrategy: spec.idempotencyStrategy,
    failSafe: false,
  };
}

/**
 * Resolve a raw MCP tool call through the manifest's `mcpToolBindings`.
 *
 * A tool absent from `mcpToolBindings` (or a missing manifest) is classified
 * fail-safe: `IRREVERSIBLE_OUTBOX`, `NONE` idempotency, and a generic JSON
 * diff. It is never silently treated as reversible.
 */
export function resolveMcpTool(
  manifest: ConnectorManifest | null | undefined,
  toolName: string,
  rawArgs: Record<string, unknown> = {},
): ResolvedMcpTool {
  const connector = manifest?.connector ?? "unknown";
  const binding =
    manifest &&
    Object.prototype.hasOwnProperty.call(manifest.mcpToolBindings, toolName)
      ? manifest.mcpToolBindings[toolName]
      : undefined;
  if (!manifest || !binding) {
    const capability = createFailSafeCapability(connector, toolName);
    return {
      connector,
      toolName,
      action: toolName,
      args: { ...rawArgs },
      capability,
      failSafe: true,
    };
  }

  const args = binding.mapArgs ? binding.mapArgs({ ...rawArgs }) : { ...rawArgs };
  const capability = resolveActionCapability(
    manifest,
    binding.canonicalAction,
    args,
  );
  return {
    connector,
    toolName,
    action: binding.canonicalAction,
    args,
    binding,
    capability,
    failSafe: capability.failSafe,
  };
}

/**
 * Build a semantic Before/After diff for a canonical action.
 *
 * For known actions the watched CAS fields make the diff semantic; for an
 * unknown action the fail-safe generic JSON diff is returned.
 */
export function buildSemanticDiff(
  manifest: ConnectorManifest,
  action: string,
  before: unknown,
  after: unknown,
): SemanticDiffResult {
  const capability = resolveActionCapability(
    manifest,
    action,
    isRecord(after) ? after : {},
  );
  return {
    connector: manifest.connector,
    action,
    failSafe: capability.failSafe,
    entries: diffJson(before, after),
  };
}

export interface EvaluateActionInput {
  manifest: ConnectorManifest;
  action: string;
  before?: unknown;
  args?: Record<string, unknown>;
  /** Projected record after the action; defaults to `args` when omitted. */
  after?: unknown;
  /** Resource id returned by an action that created a resource. */
  createdId?: string;
}

/**
 * Evaluate one action end to end: tier, idempotency strategy, semantic diff,
 * blast-radius/cost estimate, and the inverse payload for a Revert PR.
 */
export function evaluateAction(input: EvaluateActionInput): ActionEvaluation {
  const args = input.args ?? {};
  const capability = resolveActionCapability(input.manifest, input.action, args);
  const { spec } = capability;
  const projected = input.after === undefined ? args : input.after;

  let inverse: InverseAction | undefined;
  if (
    !capability.failSafe &&
    capability.reversibilityTier === "REVERSIBLE" &&
    spec.inverseTemplate &&
    isRecord(input.before)
  ) {
    inverse = {
      action: spec.inverseTemplate.action,
      args: spec.inverseTemplate.mapArgsFromBefore(input.before, input.createdId),
    };
  }

  const evaluation: ActionEvaluation = {
    connector: capability.connector,
    action: capability.action,
    failSafe: capability.failSafe,
    spec,
    reversibilityTier: capability.reversibilityTier,
    idempotencyStrategy: capability.idempotencyStrategy,
    diff: diffJson(input.before, projected),
    blastRadius: spec.estimateBlastRadius(input.before ?? null, args),
    needsCommitBarrier:
      capability.reversibilityTier === "IRREVERSIBLE_OUTBOX" ||
      spec.commitBarrier === true,
  };
  if (inverse !== undefined) evaluation.inverse = inverse;
  if (spec.lossyWarning !== undefined) evaluation.lossyWarning = spec.lossyWarning;
  if (spec.editableFields !== undefined) evaluation.editableFields = spec.editableFields;
  return evaluation;
}

/** Read one watched field using the shared dotted / indexed path grammar. */
export function readManifestField(record: unknown, field: string): unknown {
  return readWatchedField(record, field);
}

export type { McpToolBinding };
