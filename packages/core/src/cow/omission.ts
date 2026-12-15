/**
 * DAG omit integrity.
 *
 * A step may only be omitted (`omitted: true`) when no other *active* step of
 * the same change set depends on it. Omitting a dependency would break the
 * commit DAG, so the request is rejected instead of silently corrupting it.
 */

export interface OmittableStep {
  readonly stepKey: string;
  readonly dependsOnStepKeys?: readonly string[];
  readonly omitted?: boolean;
}

export interface OmissionConflict {
  /** The step that is being omitted. */
  readonly stepKey: string;
  /** The active step that still depends on it. */
  readonly dependentStepKey: string;
}

export class OmitIntegrityError extends Error {
  readonly conflicts: readonly OmissionConflict[];

  constructor(conflicts: readonly OmissionConflict[]) {
    const detail = conflicts
      .map((c) => `${c.stepKey} <- ${c.dependentStepKey}`)
      .join(", ");
    super(
      `Cannot omit step(s) with active dependents: ${detail}. ` +
        "Omit or rewire the dependent steps first.",
    );
    this.name = "OmitIntegrityError";
    this.conflicts = conflicts;
  }
}

/** Find every active step that depends on the given step. */
export function findActiveDependents(
  steps: readonly OmittableStep[],
  stepKey: string,
): string[] {
  return steps
    .filter((step) => step.stepKey !== stepKey && step.omitted !== true)
    .filter((step) => (step.dependsOnStepKeys ?? []).includes(stepKey))
    .map((step) => step.stepKey);
}

/** All conflicts for a candidate omission. */
export function findOmissionConflicts(
  steps: readonly OmittableStep[],
  stepKey: string,
): OmissionConflict[] {
  return findActiveDependents(steps, stepKey).map((dependentStepKey) => ({
    stepKey,
    dependentStepKey,
  }));
}

/**
 * Validate that a step may be omitted. Throws `OmitIntegrityError` when an
 * active step still depends on it.
 */
export function assertCanOmit(
  steps: readonly OmittableStep[],
  stepKey: string,
): void {
  const conflicts = findOmissionConflicts(steps, stepKey);
  if (conflicts.length > 0) {
    throw new OmitIntegrityError(conflicts);
  }
}

/**
 * Mark a step as omitted after validating the DAG integrity.
 */
export function applyOmission<T extends OmittableStep>(
  steps: readonly T[],
  stepKey: string,
): T[] {
  assertCanOmit(steps, stepKey);
  return steps.map((step) =>
    step.stepKey === stepKey ? ({ ...step, omitted: true } as T) : step,
  );
}
