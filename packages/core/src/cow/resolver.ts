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
 *                     the stringified staged value,
 *   - bare sentinel -> a strict-integer sentinel (`-900001`, `-900002`, …)
 *                     is recognised as a reference to the staged resource it
 *                     was allocated for.
 *
 * Handles that are not registered in the session handle table are NEVER
 * substituted: an external text that merely contains `staged://...` must not
 * be able to spoof a staged resource.
 *
 * At commit time the resolution is fail-closed: a registered handle without a
 * production binding raises `MissingBindingError` instead of silently leaking
 * the staged value to the SaaS.
 */

import { HANDLE_TOKEN_PATTERN } from "./handles.js";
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
  /**
   * In commit mode, a registered handle without a binding raises
   * `MissingBindingError` instead of falling back to the staged value.
   * Defaults to `true`.
   */
  readonly requireBindings?: boolean;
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
  /** Registered handles without a production binding (commit mode). */
  readonly unboundHandles: readonly string[];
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

export class MissingBindingError extends Error {
  readonly handles: readonly string[];

  constructor(handles: readonly string[]) {
    super(
      `No production binding for staged handle(s): ${handles.join(", ")}. ` +
        "Refusing to send a staged value to production.",
    );
    this.name = "MissingBindingError";
    this.handles = handles;
  }
}

export class HandleValueNotInlineableError extends Error {
  constructor(handle: string) {
    super(
      `Staged handle "${handle}" resolves to a value that cannot be inlined into a string.`,
    );
    this.name = "HandleValueNotInlineableError";
  }
}

interface ResolutionContext {
  readonly table: StagedHandleTable;
  readonly mode: HandleResolutionMode;
  readonly bindings: ReadonlyMap<string, unknown>;
  readonly requireBindings: boolean;
  readonly usedHandles: string[];
  readonly usedHandleSet: Set<string>;
  readonly dependentStepKeys: string[];
  readonly dependentStepKeySet: Set<string>;
  readonly unresolvedHandles: string[];
  readonly unresolvedSet: Set<string>;
  readonly unboundHandles: string[];
  readonly unboundSet: Set<string>;
}

function pushUnique(list: string[], set: Set<string>, value: string): void {
  if (set.has(value)) return;
  set.add(value);
  list.push(value);
}

function bindingFor(
  entry: StagedHandleEntry,
  bindings: ReadonlyMap<string, unknown>,
): { bound: boolean; value?: unknown } {
  if (bindings.has(entry.raw)) return { bound: true, value: bindings.get(entry.raw) };
  if (bindings.has(entry.baseRaw)) {
    return { bound: true, value: bindings.get(entry.baseRaw) };
  }
  return { bound: false };
}

function valueForEntry(entry: StagedHandleEntry, ctx: ResolutionContext): unknown {
  if (ctx.mode === "commit") {
    const binding = bindingFor(entry, ctx.bindings);
    if (binding.bound) return binding.value;

    // Fail closed: never leak the staged value to production.
    pushUnique(ctx.unboundHandles, ctx.unboundSet, entry.raw);
    if (ctx.requireBindings) {
      throw new MissingBindingError([entry.raw]);
    }
    return entry.raw;
  }
  return entry.value;
}

function inlineValue(value: unknown, handle: string): string {
  if (value === null) return "null";
  switch (typeof value) {
    case "string":
      return value;
    case "number":
    case "boolean":
    case "bigint":
      return String(value);
    default:
      throw new HandleValueNotInlineableError(handle);
  }
}

function useEntry(entry: StagedHandleEntry, ctx: ResolutionContext): void {
  pushUnique(ctx.usedHandles, ctx.usedHandleSet, entry.raw);
  pushUnique(ctx.dependentStepKeys, ctx.dependentStepKeySet, entry.stepKey);
}

function resolveString(value: string, ctx: ResolutionContext): unknown {
  const exact = ctx.table.resolve(value);
  if (exact) {
    useEntry(exact, ctx);
    return valueForEntry(exact, ctx);
  }

  const matches = [...value.matchAll(HANDLE_TOKEN_PATTERN)];
  if (matches.length === 0) return value;

  let result = "";
  let cursor = 0;
  for (const match of matches) {
    const token = match[0];
    const index = match.index ?? 0;
    result += value.slice(cursor, index);

    const entry = ctx.table.resolve(token);
    if (!entry) {
      pushUnique(ctx.unresolvedHandles, ctx.unresolvedSet, token);
      result += token;
    } else {
      useEntry(entry, ctx);
      const replacement = valueForEntry(entry, ctx);
      result += inlineValue(replacement, entry.raw);
    }
    cursor = index + token.length;
  }
  result += value.slice(cursor);
  return result;
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

function walk(value: unknown, ctx: ResolutionContext): unknown {
  if (typeof value === "string") return resolveString(value, ctx);
  if (typeof value === "number") {
    const entry = ctx.table.resolveSentinel(value);
    if (!entry) return value;
    useEntry(entry, ctx);
    return valueForEntry(entry, ctx);
  }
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
    requireBindings: options.requireBindings ?? true,
    usedHandles: [],
    usedHandleSet: new Set<string>(),
    dependentStepKeys: [],
    dependentStepKeySet: new Set<string>(),
    unresolvedHandles: [],
    unresolvedSet: new Set<string>(),
    unboundHandles: [],
    unboundSet: new Set<string>(),
  };

  return {
    value: walk(payload, ctx),
    usedHandles: ctx.usedHandles,
    dependentStepKeys: ctx.dependentStepKeys,
    unresolvedHandles: ctx.unresolvedHandles,
    unboundHandles: ctx.unboundHandles,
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
 * registered, or a registered handle that has no production binding.
 */
export function assertNoUnresolvedHandles(result: HandleResolutionResult): void {
  if (result.unresolvedHandles.length > 0) {
    throw new SpoofedHandleError(result.unresolvedHandles);
  }
  if (result.unboundHandles.length > 0) {
    throw new MissingBindingError(result.unboundHandles);
  }
}
