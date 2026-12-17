export type UiMode = "sandbox" | "workspace";

/**
 * Sandbox Mode never requires login. Workspace Mode requires a WorkOS
 * session, so unauthenticated visitors are blocked there.
 */
export function canAccessMode(
  mode: UiMode,
  user: { id: string } | null,
  workosConfigured: boolean,
): boolean {
  if (mode === "sandbox") {
    return true;
  }
  return workosConfigured && user !== null;
}
