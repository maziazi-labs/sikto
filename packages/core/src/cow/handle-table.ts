/**
 * Session-scoped registry of staged symbolic handles.
 *
 * The table is the anti-spoofing boundary of the resolver: a `staged://`
 * string is only ever resolved when it was registered by Sikto itself for the
 * active change set. Anything else is left untouched.
 *
 * The table also maps the deterministic strict-integer sentinels
 * (`-900001`, `-900002`, …) to the handle they stand for, so that a bare
 * integer in a staged argument is recognised as a reference to a staged
 * resource.
 */

import {
  DEFAULT_HANDLE_POINTER,
  baseStagedHandleRaw,
  normalizeStagedHandleRaw,
  type StagedHandle,
} from "./handles.js";

export interface StagedHandleEntry {
  /** Canonical handle (with pointer). */
  readonly raw: string;
  /** Handle without pointer, used as the alias key. */
  readonly baseRaw: string;
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly pointer: string;
  /** Step that produced the staged resource. */
  readonly stepKey: string;
  /** Typed staged value the agent observed (e.g. a number sentinel). */
  readonly value: unknown;
  /** Strict-integer sentinel bound to this entry, when it has one. */
  readonly sentinel?: number;
}

export class StagedHandleTable {
  private readonly byRaw = new Map<string, StagedHandleEntry>();
  private readonly byBaseRaw = new Map<string, StagedHandleEntry>();
  private readonly bySentinel = new Map<number, StagedHandleEntry>();

  /**
   * Register a staged handle. Registering the same raw handle twice keeps the
   * first entry, so a handle can never be silently re-pointed at another
   * resource.
   */
  register(entry: StagedHandleEntry): StagedHandleEntry {
    const existing = this.byRaw.get(entry.raw);
    if (existing) return existing;

    this.byRaw.set(entry.raw, entry);
    if (entry.pointer === DEFAULT_HANDLE_POINTER) {
      this.byRaw.set(entry.baseRaw, entry);
    }

    // The pointer-less alias prefers the entry that carries the default
    // pointer, so resolving `staged://c/r/ID` never returns a pointer
    // specific value by accident.
    const existingBase = this.byBaseRaw.get(entry.baseRaw);
    if (
      !existingBase ||
      (existingBase.pointer !== DEFAULT_HANDLE_POINTER &&
        entry.pointer === DEFAULT_HANDLE_POINTER)
    ) {
      this.byBaseRaw.set(entry.baseRaw, entry);
    }

    if (entry.sentinel !== undefined && !this.bySentinel.has(entry.sentinel)) {
      this.bySentinel.set(entry.sentinel, entry);
    }
    return entry;
  }

  /** Register a handle together with its typed staged value. */
  registerHandle(
    handle: StagedHandle,
    stepKey: string,
    value: unknown,
  ): StagedHandleEntry {
    return this.register({
      raw: handle.raw,
      baseRaw: baseStagedHandleRaw(handle),
      connector: handle.connector,
      resourceType: handle.resourceType,
      resourceId: handle.id,
      pointer: handle.pointer,
      stepKey,
      value,
    });
  }

  /** Bind a strict-integer sentinel to a registered handle. */
  registerSentinel(sentinel: number, entry: StagedHandleEntry): StagedHandleEntry {
    const bound = this.register({ ...entry, sentinel });
    if (!this.bySentinel.has(sentinel)) {
      this.bySentinel.set(sentinel, bound);
    }
    return bound;
  }

  /** Exact lookup by canonical raw handle. */
  get(raw: string): StagedHandleEntry | undefined {
    return this.byRaw.get(raw);
  }

  /**
   * Lookup used by the resolver: exact raw match first, then the normalized
   * form (the default pointer `#id` is implicit), then the pointer-less
   * alias of a registered handle.
   */
  resolve(raw: string): StagedHandleEntry | undefined {
    const exact = this.byRaw.get(raw);
    if (exact) return exact;

    const normalized = normalizeStagedHandleRaw(raw);
    if (normalized !== raw) {
      const byNormalized = this.byRaw.get(normalized);
      if (byNormalized) return byNormalized;
    }
    return this.byBaseRaw.get(raw);
  }

  /** Resolve a strict-integer sentinel to the handle it stands for. */
  resolveSentinel(sentinel: number): StagedHandleEntry | undefined {
    return this.bySentinel.get(sentinel);
  }

  /** True when the raw handle was registered by Sikto. */
  has(raw: string): boolean {
    return this.resolve(raw) !== undefined;
  }

  /** All registered entries in registration order. */
  list(): StagedHandleEntry[] {
    return [...this.byRaw.values()];
  }

  get size(): number {
    return this.byRaw.size;
  }
}
