export type ConflictResolution = "DROP_STEP" | "RERUN_AGENT" | "FORCE_APPLY";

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
