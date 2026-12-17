/**
 * Kahn topological ordering with the 3-tier Point-of-No-Return barrier.
 *
 * The commit DAG of a change set is ordered with Kahn's algorithm driven by a
 * min-heap keyed by `(tierRank, originalIndex)`:
 *
 *   - Tier 1 `REVERSIBLE` steps are executed first (they can be reverted with
 *     a 1-click revert PR),
 *   - Tier 2 `NATIVE_DRAFT` steps come next,
 *   - Tier 3 `IRREVERSIBLE_OUTBOX` steps are quarantined behind the visual
 *     Point-of-No-Return barrier and are always executed last.
 *
 * **Causal override:** a Tier 1 step that (transitively) depends on a Tier 3
 * step cannot be executed before that Tier 3 step. Instead of breaking the
 * DAG, such a step is demoted into the `POST_BARRIER_FOLLOWUP` group below
 * the barrier.
 */

import type { ReversibilityTier } from "../types.js";

/** A node of the commit DAG. */
export interface DagStep {
  readonly stepKey: string;
  readonly dependsOnStepKeys?: readonly string[];
  readonly reversibilityTier: ReversibilityTier;
  /** Omitted steps are removed from the plan before ordering. */
  readonly omitted?: boolean;
}

/** UI grouping of an ordered step. */
export type BarrierGroup =
  | "PRE_BARRIER"
  | "POST_BARRIER"
  | "POST_BARRIER_FOLLOWUP";

export interface DagSegment {
  readonly group: BarrierGroup;
  readonly stepKeys: readonly string[];
}

export interface DagOrder {
  /** Step keys in execution order. */
  readonly order: readonly string[];
  /** The ordered steps. */
  readonly steps: readonly DagStep[];
  /** Steps executed before the Point-of-No-Return barrier. */
  readonly preBarrier: readonly string[];
  /** Steps executed behind the barrier. */
  readonly postBarrier: readonly string[];
  /** Tier 1 steps demoted below the barrier by the causal override. */
  readonly postBarrierFollowup: readonly string[];
  /** First Tier 3 step, i.e. the barrier itself. */
  readonly barrierStepKey?: string;
  /** Index of the barrier inside `order` (`order.length` when there is none). */
  readonly barrierIndex: number;
  /** Highest tier present in the plan. */
  readonly highestTier: ReversibilityTier;
  /** UI grouping of the ordered plan. */
  readonly groups: readonly DagSegment[];
}

export class DagCycleError extends Error {
  readonly cycle: readonly string[];

  constructor(cycle: readonly string[]) {
    super(
      `Cyclic dependency detected in the commit DAG: ${cycle.join(" -> ")}.`,
    );
    this.name = "DagCycleError";
    this.cycle = cycle;
  }
}

export class DagDependencyError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "DagDependencyError";
  }
}

const TIER_RANK: Record<ReversibilityTier, number> = {
  REVERSIBLE: 0,
  NATIVE_DRAFT: 1,
  IRREVERSIBLE_OUTBOX: 2,
};

/** Rank used for Tier 1 steps demoted below the barrier. */
const FOLLOWUP_RANK = 3;

interface HeapItem {
  readonly stepKey: string;
  readonly rank: number;
  readonly index: number;
}

class MinHeap {
  private readonly items: HeapItem[] = [];

  get size(): number {
    return this.items.length;
  }

  push(item: HeapItem): void {
    this.items.push(item);
    let index = this.items.length - 1;
    while (index > 0) {
      const parent = (index - 1) >> 1;
      if (!this.isLess(this.items[index], this.items[parent])) break;
      this.swap(index, parent);
      index = parent;
    }
  }

  pop(): HeapItem | undefined {
    if (this.items.length === 0) return undefined;
    const top = this.items[0] as HeapItem;
    const last = this.items.pop() as HeapItem;
    if (this.items.length > 0) {
      this.items[0] = last;
      let index = 0;
      for (;;) {
        const left = index * 2 + 1;
        const right = left + 1;
        let smallest = index;
        if (
          left < this.items.length &&
          this.isLess(this.items[left], this.items[smallest])
        ) {
          smallest = left;
        }
        if (
          right < this.items.length &&
          this.isLess(this.items[right], this.items[smallest])
        ) {
          smallest = right;
        }
        if (smallest === index) break;
        this.swap(index, smallest);
        index = smallest;
      }
    }
    return top;
  }

  private isLess(a: HeapItem, b: HeapItem): boolean {
    if (a.rank !== b.rank) return a.rank < b.rank;
    return a.index < b.index;
  }

  private swap(a: number, b: number): void {
    const tmp = this.items[a] as HeapItem;
    this.items[a] = this.items[b] as HeapItem;
    this.items[b] = tmp;
  }
}

function findCycle(
  stepKey: string,
  dependencies: ReadonlyMap<string, readonly string[]>,
  visited: Set<string>,
  stack: string[],
): string[] | undefined {
  if (stack.includes(stepKey)) {
    const start = stack.indexOf(stepKey);
    return [...stack.slice(start), stepKey];
  }
  if (visited.has(stepKey)) return undefined;

  visited.add(stepKey);
  stack.push(stepKey);
  for (const dependency of dependencies.get(stepKey) ?? []) {
    const cycle = findCycle(dependency, dependencies, visited, stack);
    if (cycle) return cycle;
  }
  stack.pop();
  return undefined;
}

/**
 * Order the commit DAG of a change set.
 *
 * @throws DagDependencyError when a step depends on an unknown step.
 * @throws DagCycleError when the dependencies are cyclic.
 */
export function orderCommitDag(steps: readonly DagStep[]): DagOrder {
  const allKeys = new Set<string>();
  for (const step of steps) {
    if (allKeys.has(step.stepKey)) {
      throw new DagDependencyError(`Duplicate step key "${step.stepKey}".`);
    }
    allKeys.add(step.stepKey);
  }

  const active = steps
    .map((step, index) => ({ step, index }))
    .filter(({ step }) => step.omitted !== true);

  const byKey = new Map(active.map(({ step }) => [step.stepKey, step]));
  const indexByKey = new Map(active.map(({ step, index }) => [step.stepKey, index]));

  const dependencies = new Map<string, readonly string[]>();
  const dependents = new Map<string, string[]>();
  for (const { step } of active) {
    const resolved: string[] = [];
    for (const dependency of step.dependsOnStepKeys ?? []) {
      if (!allKeys.has(dependency)) {
        throw new DagDependencyError(
          `Step "${step.stepKey}" depends on unknown step "${dependency}".`,
        );
      }
      // Dependencies on omitted steps are dropped: the omitted step is not
      // part of the plan any more.
      if (!byKey.has(dependency)) continue;
      if (!resolved.includes(dependency)) resolved.push(dependency);
    }
    dependencies.set(step.stepKey, resolved);
    for (const dependency of resolved) {
      const list = dependents.get(dependency) ?? [];
      list.push(step.stepKey);
      dependents.set(dependency, list);
    }
  }

  // Causal override: a Tier 1 step with a Tier 3 ancestor is demoted below
  // the barrier.
  const hasTier3Ancestor = new Map<string, boolean>();
  const computeHasTier3Ancestor = (stepKey: string): boolean => {
    const cached = hasTier3Ancestor.get(stepKey);
    if (cached !== undefined) return cached;
    hasTier3Ancestor.set(stepKey, false);
    let result = false;
    for (const dependency of dependencies.get(stepKey) ?? []) {
      const dependencyStep = byKey.get(dependency) as DagStep;
      if (
        dependencyStep.reversibilityTier === "IRREVERSIBLE_OUTBOX" ||
        computeHasTier3Ancestor(dependency)
      ) {
        result = true;
        break;
      }
    }
    hasTier3Ancestor.set(stepKey, result);
    return result;
  };
  for (const { step } of active) computeHasTier3Ancestor(step.stepKey);

  const effectiveRank = new Map<string, number>();
  for (const { step } of active) {
    const demoted =
      step.reversibilityTier === "REVERSIBLE" &&
      hasTier3Ancestor.get(step.stepKey) === true;
    effectiveRank.set(
      step.stepKey,
      demoted ? FOLLOWUP_RANK : TIER_RANK[step.reversibilityTier],
    );
  }

  const indegree = new Map<string, number>();
  const heap = new MinHeap();
  for (const { step } of active) {
    const count = (dependencies.get(step.stepKey) ?? []).length;
    indegree.set(step.stepKey, count);
    if (count === 0) {
      heap.push({
        stepKey: step.stepKey,
        rank: effectiveRank.get(step.stepKey) as number,
        index: indexByKey.get(step.stepKey) as number,
      });
    }
  }

  const order: string[] = [];
  while (heap.size > 0) {
    const item = heap.pop() as HeapItem;
    order.push(item.stepKey);
    for (const dependent of dependents.get(item.stepKey) ?? []) {
      const remaining = (indegree.get(dependent) as number) - 1;
      indegree.set(dependent, remaining);
      if (remaining === 0) {
        heap.push({
          stepKey: dependent,
          rank: effectiveRank.get(dependent) as number,
          index: indexByKey.get(dependent) as number,
        });
      }
    }
  }

  if (order.length !== active.length) {
    const emitted = new Set(order);
    const remaining = active
      .filter(({ step }) => !emitted.has(step.stepKey))
      .map(({ step }) => step.stepKey);
    const visited = new Set<string>();
    for (const stepKey of remaining) {
      const cycle = findCycle(stepKey, dependencies, visited, []);
      if (cycle) throw new DagCycleError(cycle);
    }
    throw new DagCycleError(remaining);
  }

  const orderedSteps = order.map(
    (stepKey) => byKey.get(stepKey) as DagStep,
  );

  const barrierIndex = orderedSteps.findIndex(
    (step) => step.reversibilityTier === "IRREVERSIBLE_OUTBOX",
  );
  const effectiveBarrierIndex =
    barrierIndex === -1 ? orderedSteps.length : barrierIndex;

  const preBarrier = order.slice(0, effectiveBarrierIndex);
  const postBarrier = order.slice(effectiveBarrierIndex);
  const followup = postBarrier.filter(
    (stepKey) => effectiveRank.get(stepKey) === FOLLOWUP_RANK,
  );

  const highestTier = orderedSteps.reduce<ReversibilityTier>(
    (highest, step) =>
      TIER_RANK[step.reversibilityTier] > TIER_RANK[highest]
        ? step.reversibilityTier
        : highest,
    "REVERSIBLE",
  );

  const groups: DagSegment[] = [
    { group: "PRE_BARRIER", stepKeys: preBarrier },
    {
      group: "POST_BARRIER",
      stepKeys: postBarrier.filter((stepKey) => !followup.includes(stepKey)),
    },
    { group: "POST_BARRIER_FOLLOWUP", stepKeys: followup },
  ];

  return {
    order,
    steps: orderedSteps,
    preBarrier,
    postBarrier,
    postBarrierFollowup: followup,
    barrierStepKey:
      barrierIndex === -1 ? undefined : orderedSteps[barrierIndex]?.stepKey,
    barrierIndex: effectiveBarrierIndex,
    highestTier,
    groups,
  };
}
