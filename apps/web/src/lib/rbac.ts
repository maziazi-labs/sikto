export type ConflictResolution = "DROP_STEP" | "RERUN_AGENT" | "FORCE_APPLY";

export const CONFLICT_RESOLUTIONS: readonly ConflictResolution[] = [
  "DROP_STEP",
  "RERUN_AGENT",
  "FORCE_APPLY",
];

export function isConflictResolution(
  value: unknown,
): value is ConflictResolution {
  return (
    typeof value === "string" &&
    (CONFLICT_RESOLUTIONS as readonly string[]).includes(value)
  );
}

/** `Force Apply` on a merge conflict is reserved for workspace admins. */
export function canForceApply(role: string | null | undefined): boolean {
  return role === "admin";
}

export function canResolveConflict(
  role: string | null | undefined,
  resolution: ConflictResolution,
): boolean {
  return resolution !== "FORCE_APPLY" || canForceApply(role);
}
