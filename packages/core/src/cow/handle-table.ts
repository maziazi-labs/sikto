/**
 * Session-scoped registry of staged symbolic handles.
 *
 * The table is the anti-spoofing boundary of the resolver: a `staged://`
 * string is only ever resolved when it was registered by Sikto itself for the
 * active change set. Anything else is left untouched.
 */

import { baseStagedHandleRaw, type StagedHandle } from "./handles.js";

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
}

export class StagedHandleTable {
  private readonly byRaw = new Map<string, StagedHandleEntry>();
  private readonly byBaseRaw = new Map<string, StagedHandleEntry>();

  /**
   * Register a staged handle. Registering the same raw handle twice keeps the
   * first entry, so a handle can never be silently re-pointed at another
   * resource.
   */
  register(entry: StagedHandleEntry): StagedHandleEntry {
    const existing = this.byRaw.get(entry.raw);
    if (existing) return existing;

    this.byRaw.set(entry.raw, entry);
    if (!this.byBaseRaw.has(entry.baseRaw)) {
      this.byBaseRaw.set(entry.baseRaw, entry);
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

  /** Exact lookup by canonical raw handle. */
  get(raw: string): StagedHandleEntry | undefined {
    return this.byRaw.get(raw);
  }

  /**
   * Lookup used by the resolver: exact raw match first, then the pointer-less
   * alias of a registered handle.
   */
  resolve(raw: string): StagedHandleEntry | undefined {
    const exact = this.byRaw.get(raw);
    if (exact) return exact;
    return this.byBaseRaw.get(raw);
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
