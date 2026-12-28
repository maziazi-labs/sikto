/** Brief of the demo campaign; the scripted plan has a prompt for each job. */
export const HEDRA_DEMO_BRIEF = "Cold brew launch ad";

export interface OpenHedraPrOptions {
  /** The visitor's Hedra key. Without one the run is simulated. */
  apiKey?: string;
  /** Runs the Hedra agent and stages its plan as one pull request. */
  run: () => Promise<{ changeSetId?: string }>;
  /** Opens the seeded campaign. Absent when Convex is not configured. */
  seed?: () => Promise<string>;
}

/**
 * Open the Hedra campaign as one pull request.
 *
 * A keyless run that fails or opens nothing falls back to the seeded
 * campaign, so the visitor still lands on a pull request. A run with a
 * visitor key never falls back: its error is shown, because a simulated
 * campaign must not stand in for a live one.
 */
export async function openHedraPr({
  apiKey,
  run,
  seed,
}: OpenHedraPrOptions): Promise<string | undefined> {
  if (apiKey || !seed) return (await run()).changeSetId;
  try {
    const { changeSetId } = await run();
    if (changeSetId) return changeSetId;
  } catch {
    // Fall through to the seeded campaign.
  }
  return seed();
}
