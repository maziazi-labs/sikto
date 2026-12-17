/**
 * 3-way business merge conflict detection.
 *
 * The diff compares three versions of the same resource:
 *
 *   - the *snapshot* taken while the agent ran,
 *   - the *production* value right now,
 *   - the *plan* the agent wants to apply.
 *
 * When production still matches the snapshot there is no drift. When
 * production changed, the planned value decides whether the change set can
 * still be applied (the plan converges with production) or whether a human
 * has to resolve a conflict.
 */

import { readWatchedField } from "./field-hash.js";

export type DriftStatus =
  /** Production still matches the agent snapshot. */
  | "UNCHANGED"
  /** Production changed, but the plan already targets the new production value. */
  | "CONVERGED"
  /** Production changed and the plan conflicts with the new production value. */
  | "CONFLICT";

export type ConflictResolution =
  | "DROP_STEP"
  | "RE_RUN_AGENT"
  | "FORCE_APPLY";

export interface ThreeWayDiffEntry {
  readonly field: string;
  /** Value observed while the agent ran. */
  readonly snapshotValue: unknown;
  /** Value in production right now. */
  readonly productionValue: unknown;
  /** Value the agent plan wants to write. */
  readonly plannedValue: unknown;
  readonly status: DriftStatus;
  /** Suggested resolution of a conflict (admin only for `FORCE_APPLY`). */
  readonly resolution?: ConflictResolution;
}

export interface ThreeWayDiffInput {
  /** Record as observed while the agent ran. */
  readonly snapshot: unknown;
  /** Record as it is in production right now. */
  readonly production: unknown;
  /** Arguments the agent plan wants to apply. */
  readonly plan: unknown;
}

export interface ThreeWayDiffResult {
  readonly entries: readonly ThreeWayDiffEntry[];
  /** True when at least one watched field drifted. */
  readonly hasDrift: boolean;
  /** True when at least one watched field conflicts with the plan. */
  readonly hasConflict: boolean;
}

function deepEqual(a: unknown, b: unknown): boolean {
  // `NaN` equals `NaN`, but `0` and `-0` stay equal: RFC 8785 canonicalizes
  // both to `0`, so the watched-field hash treats them as the same value.
  if (a === b || (a !== a && b !== b)) return true;
  if (typeof a !== typeof b) return false;
  if (a === null || b === null) return false;
  if (Array.isArray(a) !== Array.isArray(b)) return false;
  if (Array.isArray(a) && Array.isArray(b)) {
    if (a.length !== b.length) return false;
    return a.every((item, index) => deepEqual(item, b[index]));
  }
  if (typeof a === "object" && typeof b === "object") {
    const aKeys = Object.keys(a as Record<string, unknown>);
    const bKeys = Object.keys(b as Record<string, unknown>);
    if (aKeys.length !== bKeys.length) return false;
    return aKeys.every(
      (key) =>
        Object.prototype.hasOwnProperty.call(b, key) &&
        deepEqual(
          (a as Record<string, unknown>)[key],
          (b as Record<string, unknown>)[key],
        ),
    );
  }
  return false;
}

/**
 * Build the 3-way diff of the watched fields.
 */
export function buildThreeWayDiff(
  input: ThreeWayDiffInput,
  watchedFields: readonly string[],
): ThreeWayDiffResult {
  const entries: ThreeWayDiffEntry[] = watchedFields.map((field) => {
    const snapshotValue = readWatchedField(input.snapshot, field);
    const productionValue = readWatchedField(input.production, field);
    const plannedValue = readWatchedField(input.plan, field);

    if (deepEqual(snapshotValue, productionValue)) {
      return { field, snapshotValue, productionValue, plannedValue, status: "UNCHANGED" };
    }

    if (deepEqual(plannedValue, productionValue)) {
      return {
        field,
        snapshotValue,
        productionValue,
        plannedValue,
        status: "CONVERGED",
      };
    }

    return {
      field,
      snapshotValue,
      productionValue,
      plannedValue,
      status: "CONFLICT",
      resolution: "RE_RUN_AGENT",
    };
  });

  return {
    entries,
    hasDrift: entries.some((entry) => entry.status !== "UNCHANGED"),
    hasConflict: entries.some((entry) => entry.status === "CONFLICT"),
  };
}
