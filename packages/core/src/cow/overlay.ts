/**
 * Session CoW overlay.
 *
 * The overlay is the speculative write layer of Sikto:
 *
 *   - every write performed by an agent is *staged* (copy-on-write) instead of
 *     being forwarded to the SaaS,
 *   - every read first checks the overlay so that an agent reads its own
 *     staged writes (read-after-write) instead of hitting a 404,
 *   - reads that miss the overlay are forwarded to the SaaS and recorded as a
 *     `readSetSnapshot` used later as a CAS precondition.
 *
 * The overlay is deliberately transport agnostic: the caller supplies the
 * passthrough function that performs the real SaaS read.
 */

import {
  INTEGER_FIELD_SENTINEL,
  createStagedHandle,
  parseStagedHandle,
  type StagedHandle,
} from "./handles.js";
import { StagedHandleTable, type StagedHandleEntry } from "./handle-table.js";
import {
  extractCausalEdges,
  isPlainObject,
  resolveHandles,
  type HandleResolutionResult,
} from "./resolver.js";

export interface OverlayReadRequest {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
}

export interface ReadSetSnapshot {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly watchedFields: readonly string[];
  readonly watchedValues: Record<string, unknown>;
  /** Hash of the watched values; produced by the injected CAS field hasher. */
  readonly fieldHash?: string;
  readonly etagOrUpdatedAt?: string;
  readonly capturedAt: number;
}

export type FieldHasher = (
  watchedValues: Record<string, unknown>,
  watchedFields: readonly string[],
) => string;

export interface SessionCowOverlayOptions {
  /** Injected CAS field hasher (see the CAS module). */
  readonly fieldHasher?: FieldHasher;
  /** Injected clock, keeps tests deterministic. */
  readonly now?: () => number;
}

export interface StageWriteInput {
  readonly stepKey: string;
  readonly connector: string;
  readonly resourceType: string;
  readonly action: string;
  readonly args: Record<string, unknown>;
  readonly mode: "create" | "update";
  /** Resource id for an update; optional for a create (defaults to `stagedId`). */
  readonly resourceId?: string;
  /** ULID of the staged resource, required for a create. */
  readonly stagedId?: string;
  /**
   * Typed value the agent observes (e.g. a number sentinel). Defaults to the
   * staged id, or to the allocated sentinel for a strict-integer identity.
   */
  readonly stagedValue?: unknown;
  /**
   * The created resource has a strict integer identity (e.g. a GitHub issue
   * number) that is only known after the commit. The overlay allocates a
   * deterministic sentinel for it (`-900001`, `-900002`, …).
   */
  readonly strictIntegerIdentity?: boolean;
  /** JSON pointer of the staged handle, defaults to `#id`. */
  readonly pointer?: string;
}

export interface StagedStepRecord {
  readonly stepKey: string;
  readonly connector: string;
  readonly resourceType: string;
  readonly action: string;
  readonly mode: "create" | "update";
  readonly resourceId: string;
  /** Canonical handle for a created resource. */
  readonly handle?: StagedHandle;
  /** Raw args as staged by the agent (handles are still symbolic). */
  readonly args: Record<string, unknown>;
  /** Causal edges extracted from the args. */
  readonly dependsOnStepKeys: readonly string[];
  /** Typed staged value returned to the agent. */
  readonly stagedValue: unknown;
  /** Snapshot captured before the write (implicit pre-write read). */
  readonly beforeSnapshot?: ReadSetSnapshot;
  readonly status: "STAGED";
}

export interface OverlayReadResult {
  readonly source: "overlay" | "passthrough";
  readonly value: unknown;
  readonly snapshot?: ReadSetSnapshot;
}

export interface StageWriteResult {
  readonly step: StagedStepRecord;
  readonly handle?: StagedHandle;
  readonly dependsOnStepKeys: readonly string[];
}

/** A resolved read target: the resource the read actually addresses. */
interface ReadTarget {
  readonly connector: string;
  readonly resourceType: string;
  readonly resourceId: string;
  readonly pointer?: string;
}

function resourceKey(
  connector: string,
  resourceType: string,
  resourceId: string,
): string {
  return `${connector}/${resourceType}/${resourceId}`;
}

export class SessionCowOverlay {
  readonly handles = new StagedHandleTable();

  private readonly stagedResources = new Map<string, unknown>();
  private readonly lastReadValues = new Map<string, unknown>();
  private readonly snapshots = new Map<string, ReadSetSnapshot>();
  private readonly steps = new Map<string, StagedStepRecord>();
  private readonly fieldHasher?: FieldHasher;
  private readonly now: () => number;
  private nextSentinel = INTEGER_FIELD_SENTINEL;

  constructor(options: SessionCowOverlayOptions = {}) {
    this.fieldHasher = options.fieldHasher;
    this.now = options.now ?? (() => Date.now());
  }

  /** All staged steps in staging order. */
  listSteps(): StagedStepRecord[] {
    return [...this.steps.values()];
  }

  /** All registered staged handles. */
  listHandles(): StagedHandleEntry[] {
    return this.handles.list();
  }

  /** All captured read-set snapshots. */
  listSnapshots(): ReadSetSnapshot[] {
    return [...this.snapshots.values()];
  }

  /** Snapshot captured for a resource, if any. */
  getSnapshot(
    connector: string,
    resourceType: string,
    resourceId: string,
  ): ReadSetSnapshot | undefined {
    return this.snapshots.get(resourceKey(connector, resourceType, resourceId));
  }

  /**
   * Allocate the next deterministic strict-integer sentinel of this session.
   *
   * The sentinels are allocated in sequence (`-900001`, `-900002`, …) so two
   * staged resources with an integer identity never collide.
   */
  allocateIntegerSentinel(): number {
    const sentinel = this.nextSentinel;
    this.nextSentinel -= 1;
    return sentinel;
  }

  /**
   * Read a resource.
   *
   * The overlay is consulted first (read-your-own-staged-writes). A read that
   * addresses a staged resource through its symbolic handle
   * (`staged://...`) or through its strict-integer sentinel is resolved to
   * the staged resource and served from the overlay as well.
   *
   * On a miss the read is forwarded to the SaaS through `passthrough` and the
   * observed values are recorded as a CAS precondition snapshot.
   */
  async readThrough(
    request: OverlayReadRequest,
    passthrough: (request: OverlayReadRequest) => Promise<unknown>,
    options: {
      readonly watchedFields?: readonly string[];
      readonly etagOrUpdatedAt?: string;
    } = {},
  ): Promise<OverlayReadResult> {
    const target = this.resolveReadTarget(request);
    const key = resourceKey(
      target.connector,
      target.resourceType,
      target.resourceId,
    );

    if (this.stagedResources.has(key)) {
      const staged = this.stagedResources.get(key);
      return {
        source: "overlay",
        value: applyPointer(staged, target.pointer),
      };
    }

    const value = await passthrough({
      connector: target.connector,
      resourceType: target.resourceType,
      resourceId: target.resourceId,
    });
    this.lastReadValues.set(key, value);
    const snapshot = this.captureSnapshot(
      {
        connector: target.connector,
        resourceType: target.resourceType,
        resourceId: target.resourceId,
      },
      value,
      options.watchedFields ?? [],
      options.etagOrUpdatedAt,
    );
    this.snapshots.set(key, snapshot);
    return { source: "passthrough", value, snapshot };
  }

  /**
   * Stage a write in the overlay.
   *
   * Creates register a canonical symbolic handle; updates shadow the mutated
   * resource so later reads observe the staged (post-write) state. An update
   * without an explicit `stagedValue` merges its args into the value the
   * overlay already holds (or into the last value read from the SaaS), so
   * consecutive updates accumulate instead of replacing each other.
   */
  stageWrite(input: StageWriteInput): StageWriteResult {
    const dependsOnStepKeys = extractCausalEdges(input.args, this.handles);

    let handle: StagedHandle | undefined;
    let resourceId = input.resourceId ?? "";
    let sentinel: number | undefined;

    if (input.mode === "create") {
      if (!input.stagedId) {
        throw new Error(
          `Staged create "${input.stepKey}" requires a stagedId (ULID) for the symbolic handle.`,
        );
      }
      handle = createStagedHandle(
        input.connector,
        input.resourceType,
        input.stagedId,
        input.pointer,
      );
      resourceId = input.stagedId;
      if (input.strictIntegerIdentity && input.stagedValue === undefined) {
        sentinel = this.allocateIntegerSentinel();
      }
    } else {
      if (!input.resourceId) {
        throw new Error(
          `Staged update "${input.stepKey}" requires the resourceId of the mutated resource.`,
        );
      }
      resourceId = input.resourceId;
    }

    const key = resourceKey(input.connector, input.resourceType, resourceId);
    const stagedValue =
      input.stagedValue ??
      (input.mode === "create"
        ? (sentinel ?? input.stagedId)
        : mergeStagedValue(
            this.stagedResources.has(key)
              ? this.stagedResources.get(key)
              : this.lastReadValues.get(key),
            input.args,
          ));

    if (handle) {
      const entry = this.handles.registerHandle(
        handle,
        input.stepKey,
        stagedValue,
      );
      if (sentinel !== undefined) {
        this.handles.registerSentinel(sentinel, entry);
      } else if (isSentinelValue(stagedValue)) {
        // A manually provided sentinel is bound to the handle as well.
        this.handles.registerSentinel(stagedValue as number, entry);
      }
    }

    this.stagedResources.set(key, stagedValue);

    const step: StagedStepRecord = {
      stepKey: input.stepKey,
      connector: input.connector,
      resourceType: input.resourceType,
      action: input.action,
      mode: input.mode,
      resourceId,
      handle,
      args: input.args,
      dependsOnStepKeys,
      stagedValue,
      beforeSnapshot: this.getSnapshot(
        input.connector,
        input.resourceType,
        resourceId,
      ),
      status: "STAGED",
    };
    this.steps.set(input.stepKey, step);

    return { step, handle, dependsOnStepKeys };
  }

  /**
   * Resolve the symbolic handles of a staged payload against the overlay.
   */
  resolve(
    payload: unknown,
    options: {
      readonly mode?: "staged" | "commit";
      readonly bindings?: ReadonlyMap<string, unknown>;
      readonly requireBindings?: boolean;
    } = {},
  ): HandleResolutionResult {
    return resolveHandles(payload, this.handles, options);
  }

  /**
   * Substitute the symbolic handles of a staged payload with the production
   * values bound at commit time.
   */
  substituteForCommit(
    payload: unknown,
    bindings: ReadonlyMap<string, unknown>,
  ): HandleResolutionResult {
    return resolveHandles(payload, this.handles, { mode: "commit", bindings });
  }

  /**
   * Resolve the resource a read actually addresses: a staged handle or a
   * strict-integer sentinel is mapped onto the staged resource it stands for.
   */
  private resolveReadTarget(request: OverlayReadRequest): ReadTarget {
    const raw = request.resourceId;

    if (parseStagedHandle(raw)) {
      const entry = this.handles.resolve(raw);
      if (entry) {
        return {
          connector: entry.connector,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId,
          pointer: entry.pointer,
        };
      }
    }

    const asNumber = Number(raw);
    if (raw.trim() !== "" && Number.isInteger(asNumber)) {
      const entry = this.handles.resolveSentinel(asNumber);
      if (entry) {
        return {
          connector: entry.connector,
          resourceType: entry.resourceType,
          resourceId: entry.resourceId,
          pointer: entry.pointer,
        };
      }
    }

    return {
      connector: request.connector,
      resourceType: request.resourceType,
      resourceId: raw,
    };
  }

  private captureSnapshot(
    request: OverlayReadRequest,
    value: unknown,
    watchedFields: readonly string[],
    etagOrUpdatedAt?: string,
  ): ReadSetSnapshot {
    const watchedValues: Record<string, unknown> = {};
    for (const field of watchedFields) {
      watchedValues[field] = readField(value, field);
    }
    return {
      connector: request.connector,
      resourceType: request.resourceType,
      resourceId: request.resourceId,
      watchedFields: [...watchedFields],
      watchedValues,
      fieldHash: this.fieldHasher?.(watchedValues, watchedFields),
      etagOrUpdatedAt,
      capturedAt: this.now(),
    };
  }
}

/**
 * True when a value is shaped like a strict-integer sentinel (`-900001`,
 * `-900002`, …).
 */
export function isSentinelValue(value: unknown): value is number {
  return (
    typeof value === "number" &&
    Number.isInteger(value) &&
    value <= INTEGER_FIELD_SENTINEL
  );
}

/**
 * Merge the args of an update into the value the overlay already holds.
 */
function mergeStagedValue(
  base: unknown,
  args: Record<string, unknown>,
): unknown {
  if (isPlainObject(base)) {
    return { ...base, ...args };
  }
  return args;
}

/**
 * Apply a handle pointer to a staged value. The default pointer `#id` points
 * at the staged value itself, every other pointer selects a field of it.
 */
export function applyPointer(value: unknown, pointer?: string): unknown {
  if (!pointer || pointer === "#" || pointer === "#id") return value;
  return readJsonPointer(value, pointer);
}

/**
 * Read a (possibly nested) field from a record using a dotted path.
 */
export function readField(record: unknown, path: string): unknown {
  if (record === null || typeof record !== "object") return undefined;
  const segments = path.split(".");
  let current: unknown = record;
  for (const segment of segments) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}

/**
 * Read a JSON pointer (`#/a/b`) from a value.
 */
export function readJsonPointer(value: unknown, pointer: string): unknown {
  const segments = pointer
    .replace(/^#/, "")
    .split("/")
    .filter((segment) => segment.length > 0)
    .map((segment) => segment.replace(/~1/g, "/").replace(/~0/g, "~"));

  let current: unknown = value;
  for (const segment of segments) {
    if (current === null || typeof current !== "object") return undefined;
    current = (current as Record<string, unknown>)[segment];
  }
  return current;
}
