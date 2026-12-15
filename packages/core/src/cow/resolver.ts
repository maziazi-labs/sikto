/**
 * Recursive typed JSON walker.
 *
 * The walker walks arbitrary JSON payloads (the `args` of a staged step) and
 * resolves staged symbolic handles:
 *
 *   - exact match  -> the typed staged value is substituted, keeping its
 *                     original JSON type (e.g. a number sentinel stays a
 *                     number),
 *   - substring match -> the handle embedded in a larger string is replaced by
 *                     the stringified staged value.
 *
 * Handles that are not registered in the session handle table are NEVER
 * substituted: an external text that merely contains `staged://...` must not
 * be able to spoof a staged resource.
 */

import { findHandleTokens } from "./handles.js";
import type { StagedHandleEntry, StagedHandleTable } from "./handle-table.js";

export type HandleResolutionMode =
  /** Resolve to the typed staged value (what the agent sees during staging). */
  | "staged"
  /** Resolve to the production value bound at commit time. */
  | "commit";

export interface HandleResolutionOptions {
  readonly mode?: HandleResolutionMode;
  /** Production bindings keyed by canonical handle raw value. */
  readonly bindings?: ReadonlyMap<string, unknown>;
}

export interface HandleResolutionResult {
  /** The payload with every registered handle substituted. */
  readonly value: unknown;
  /** Canonical raw handles that were resolved, in first-seen order. */
  readonly usedHandles: readonly string[];
  /** Step keys that produced the resolved handles (causal edges). */
  readonly dependentStepKeys: readonly string[];
  /** Handle-looking tokens that were not registered (possible spoofing). */
  readonly unresolvedHandles: readonly string[];
}

export class SpoofedHandleError extends Error {
  readonly handles: readonly string[];

  constructor(handles: readonly string[]) {
    super(
      `Unregistered staged handle(s) rejected: ${handles.join(", ")}. ` +
        "Only handles registered by Sikto for the active change set can be resolved.",
    );
    this.name = "SpoofedHandleError";
    this.handles = handles;
  }
}

interface ResolutionContext {
  readonly table: StagedHandleTable;
  readonly mode: HandleResolutionMode;
  readonly bindings: ReadonlyMap<string, unknown>;
  readonly usedHandles: string[];
  readonly usedHandleSet: Set<string>;
  readonly dependentStepKeys: string[];
  readonly dependentStepKeySet: Set<string>;
  readonly unresolvedHandles: string[];
  readonly unresolvedSet: Set<string>;
}

function pushUnique(list: string[], set: Set<string>, value: string): void {
  if (set.has(value)) return;
  set.add(value);
  list.push(value);
}

function valueForEntry(
  entry: StagedHandleEntry,
  ctx: ResolutionContext,
): unknown {
  if (ctx.mode === "commit") {
    if (ctx.bindings.has(entry.raw)) return ctx.bindings.get(entry.raw);
    if (ctx.bindings.has(entry.baseRaw)) return ctx.bindings.get(entry.baseRaw);
    return entry.value;
  }
  return entry.value;
}

function resolveString(value: string, ctx: ResolutionContext): unknown {
  const exact = ctx.table.resolve(value);
  if (exact) {
    pushUnique(ctx.usedHandles, ctx.usedHandleSet, exact.raw);
    pushUnique(ctx.dependentStepKeys, ctx.dependentStepKeySet, exact.stepKey);
    return valueForEntry(exact, ctx);
  }

  const tokens = findHandleTokens(value);
  if (tokens.length === 0) return value;

  let result = value;
  for (const token of tokens) {
    const entry = ctx.table.resolve(token);
    if (!entry) {
      pushUnique(ctx.unresolvedHandles, ctx.unresolvedSet, token);
      continue;
    }
    pushUnique(ctx.usedHandles, ctx.usedHandleSet, entry.raw);
    pushUnique(ctx.dependentStepKeys, ctx.dependentStepKeySet, entry.stepKey);
    const replacement = valueForEntry(entry, ctx);
    result = result.split(token).join(String(replacement));
  }
  return result;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

function walk(value: unknown, ctx: ResolutionContext): unknown {
  if (typeof value === "string") return resolveString(value, ctx);
  if (Array.isArray(value)) return value.map((item) => walk(item, ctx));
  if (isPlainObject(value)) {
    const out: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value)) {
      out[key] = walk(item, ctx);
    }
    return out;
  }
  return value;
}

/**
 * Walk a JSON payload and resolve staged handles.
 */
export function resolveHandles(
  payload: unknown,
  table: StagedHandleTable,
  options: HandleResolutionOptions = {},
): HandleResolutionResult {
  const ctx: ResolutionContext = {
    table,
    mode: options.mode ?? "staged",
    bindings: options.bindings ?? new Map<string, unknown>(),
    usedHandles: [],
    usedHandleSet: new Set<string>(),
    dependentStepKeys: [],
    dependentStepKeySet: new Set<string>(),
    unresolvedHandles: [],
    unresolvedSet: new Set<string>(),
  };

  return {
    value: walk(payload, ctx),
    usedHandles: ctx.usedHandles,
    dependentStepKeys: ctx.dependentStepKeys,
    unresolvedHandles: ctx.unresolvedHandles,
  };
}

/**
 * Extract the causal edges (step keys) referenced by a JSON payload without
 * substituting anything.
 */
export function extractCausalEdges(
  payload: unknown,
  table: StagedHandleTable,
): readonly string[] {
  return resolveHandles(payload, table).dependentStepKeys;
}

/**
 * Throw when the payload references a `staged://` handle that Sikto never
 * registered. Used to fail fast on spoofed handles.
 */
export function assertNoUnresolvedHandles(result: HandleResolutionResult): void {
  if (result.unresolvedHandles.length > 0) {
    throw new SpoofedHandleError(result.unresolvedHandles);
  }
}
