/**
 * Registry-driven CoW staging session shared by the SDK wrapper and the MCP
 * stdio proxy.
 *
 * Reads pass through to the caller's implementation (or are served from the
 * session overlay when the agent read-after-wrote a staged resource) and are
 * captured as read-set snapshots. Writes are never forwarded to the SaaS:
 * they are staged into the overlay with a canonical symbolic handle, a
 * semantic diff, and the tier/idempotency metadata resolved from the
 * connector manifest. Unknown MCP tools fall back to the registry fail-safe:
 * `IRREVERSIBLE_OUTBOX`, `NONE`, generic JSON diff.
 */

import {
  computePlanHash,
  computeWatchedFieldHash,
  generateUlid,
  parseStagedHandle,
  SessionCowOverlay,
  type ReversibilityTier,
} from "@sikto/core";
import {
  emailManifest,
  evaluateAction,
  githubManifest,
  linearManifest,
  resolveMcpTool,
  stripeManifest,
  type ActionEvaluation,
  type BlastRadiusEstimate,
  type ConnectorManifest,
  type IdempotencyStrategy,
  type InverseAction,
  type ResolvedMcpTool,
  type SemanticDiffEntry,
} from "@sikto/registry";

export type TargetEnvironment = "sandbox" | "staging" | "production";

export const DEFAULT_MANIFESTS: readonly ConnectorManifest[] = [
  stripeManifest,
  linearManifest,
  githubManifest,
  emailManifest,
];

export const SIKTO_REQUEST_REVIEW_TOOL_NAME = "sikto_request_review";

export interface ResolvedSiktoTool extends ResolvedMcpTool {
  manifest?: ConnectorManifest;
  manifestVersion: string;
}

/**
 * Bind a raw MCP tool name to its manifest. Unknown tools still inherit the
 * fail-safe default, optionally with the connector inferred from a known
 * tool-name prefix so the handle uses the right connector slug.
 */
export function resolveSiktoTool(
  toolName: string,
  rawArgs: Record<string, unknown>,
  manifests: readonly ConnectorManifest[] = DEFAULT_MANIFESTS,
): ResolvedSiktoTool {
  let manifest: ConnectorManifest | undefined;
  for (const candidate of manifests) {
    if (
      Object.prototype.hasOwnProperty.call(candidate.mcpToolBindings, toolName)
    ) {
      manifest = candidate;
      break;
    }
  }
  if (!manifest) {
    for (const candidate of manifests) {
      const prefixes = [candidate.connector];
      if (candidate.connector === "email") prefixes.push("resend", "gmail");
      if (
        prefixes.some(
          (prefix) =>
            toolName.startsWith(`${prefix}_`) ||
            toolName.startsWith(`${prefix}.`),
        )
      ) {
        manifest = candidate;
        break;
      }
    }
  }
  const resolved = resolveMcpTool(manifest, toolName, rawArgs);
  return {
    ...resolved,
    ...(manifest ? { manifest } : {}),
    manifestVersion: manifest?.version ?? "0.0.0",
  };
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function sanitizeJsonValue(value: unknown): unknown {
  if (value === undefined) return undefined;
  if (
    value === null ||
    typeof value === "string" ||
    typeof value === "boolean"
  ) {
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("Tool arguments must contain only finite numbers.");
    }
    return value;
  }
  if (Array.isArray(value)) {
    return value
      .filter((item) => item !== undefined)
      .map((item) => sanitizeJsonValue(item));
  }
  if (typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (item === undefined || typeof item === "function" || typeof item === "symbol") {
        continue;
      }
      const sanitized = sanitizeJsonValue(item);
      if (sanitized !== undefined) output[key] = sanitized;
    }
    return output;
  }
  throw new TypeError(`Tool arguments cannot contain ${typeof value} values.`);
}

function sanitizeArgs(input: unknown): Record<string, unknown> {
  if (!isRecord(input)) return {};
  return sanitizeJsonValue(input) as Record<string, unknown>;
}

function singularize(token: string): string {
  if (token.endsWith("ies") && token.length > 3) {
    return `${token.slice(0, -3)}y`;
  }
  if (token.endsWith("sses") || token.endsWith("shes") || token.endsWith("ches")) {
    return token.slice(0, -2);
  }
  return token.endsWith("s") && token.length > 1 ? token.slice(0, -1) : token;
}

/** Stable resource type of a canonical action (`refunds.create` -> `refund`). */
export function deriveResourceType(
  connector: string,
  action: string,
): string {
  const parts = action.split(".").filter((part) => part.length > 0);
  if (parts.length >= 2) {
    if (parts[0] === "resend" || parts[0] === "gmail") {
      return singularize(parts[1] as string);
    }
    if (connector === "email" && (parts[0] === "emails" || parts[0] === "messages" || parts[0] === "drafts")) {
      return singularize(parts[0]);
    }
    return singularize(parts[0] as string);
  }
  return "resource";
}

const IDENTITY_FIELDS = [
  "id",
  "issue_id",
  "issue_number",
  "number",
  "pull_number",
  "subscription",
  "subscription_id",
  "charge",
  "charge_id",
  "invoice",
  "invoice_id",
  "message_id",
  "messageId",
  "customer",
  "customer_id",
  "refund",
  "refund_id",
] as const;

function extractResourceId(args: Record<string, unknown>): string | undefined {
  for (const field of IDENTITY_FIELDS) {
    if (!Object.prototype.hasOwnProperty.call(args, field)) continue;
    const value = args[field];
    if (typeof value === "string" && value.length > 0) return value;
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return undefined;
}

function isCreateAction(action: string): boolean {
  const last = action.split(".").pop() ?? action;
  return last === "create" || last === "send" || last.startsWith("create");
}

function tierRank(tier: ReversibilityTier): number {
  switch (tier) {
    case "REVERSIBLE":
      return 0;
    case "NATIVE_DRAFT":
      return 1;
    case "IRREVERSIBLE_OUTBOX":
      return 2;
  }
}

function cloneJson<T>(value: T): T {
  if (typeof structuredClone === "function") {
    try {
      return structuredClone(value);
    } catch {
      // Fall through to the JSON clone for non-cloneable values.
    }
  }
  return JSON.parse(JSON.stringify(value)) as T;
}

export interface StagedProxyStep {
  stepKey: string;
  orderIndex: number;
  connector: string;
  manifestVersion: string;
  action: string;
  reversibilityTier: ReversibilityTier;
  idempotencyStrategy: IdempotencyStrategy;
  args: Record<string, unknown>;
  before?: unknown;
  after: unknown;
  diff: SemanticDiffEntry[];
  blastRadius: BlastRadiusEstimate;
  lossyWarning?: string;
  editableFields?: string[];
  symbolicHandle?: string;
  dependsOnStepKeys: string[];
  failSafe: boolean;
  inverse?: InverseAction;
  idempotencyKey: string;
  status: "STAGED";
}

export interface StagedReadSnapshot {
  connector: string;
  resourceType: string;
  resourceId: string;
  watchedFields: string[];
  watchedValues: Record<string, unknown>;
  fieldHash?: string;
  etagOrUpdatedAt?: string;
  capturedAt: number;
}

export interface StagedChangeSet {
  orgId: string;
  changeSetId: string;
  kind: "NORMAL";
  title: string;
  summary?: string;
  targetEnvironment: TargetEnvironment;
  agentId: string;
  sessionId: string;
  status: "DRAFTING" | "OPEN";
  revision: 1;
  planHash: string;
  createdAt: number;
  updatedAt: number;
  highestTier: ReversibilityTier;
  estimatedCostUsd: number;
  steps: StagedProxyStep[];
  readSetSnapshots: StagedReadSnapshot[];
}

export interface SiktoSessionOptions {
  manifests?: readonly ConnectorManifest[];
  orgId?: string;
  changeSetId?: string;
  title?: string;
  summary?: string;
  agentId?: string;
  sessionId?: string;
  targetEnvironment?: TargetEnvironment;
  /** Injected clock; keeps tests deterministic. */
  now?: () => number;
  /** Injected ULID source for staged creates. */
  generateStagedId?: () => string;
  /** Called once when the session transitions from DRAFTING to OPEN. */
  onFlush?: (changeSet: StagedChangeSet) => void | Promise<void>;
}

export interface InvokeTool {
  (
    toolName: string,
    rawArgs: Record<string, unknown>,
  ): Promise<unknown>;
}

export interface ImplicitReadRequest {
  toolName: string;
  action: string;
  connector: string;
  resourceType: string;
  resourceId: string;
  args: Record<string, unknown>;
}

export interface ToolCallContext {
  /** Execute the original (upstream / passthrough) tool read. */
  invoke: InvokeTool;
  /** Convert an upstream tool result into the resource JSON value. */
  parseValue?: (raw: unknown) => unknown;
  /** Convert a staged/overlay JSON value back into the caller's tool result. */
  formatValue?: (value: unknown) => unknown;
  /** Optional implicit pre-write read returning the upstream tool result. */
  implicitRead?: (request: ImplicitReadRequest) => Promise<unknown>;
}

export interface ToolCallOutcome {
  outcome: "passthrough" | "overlay" | "staged";
  /** The tool result to return to the agent. */
  result: unknown;
  step?: StagedProxyStep;
  snapshot?: StagedReadSnapshot;
  stagedResponse?: {
    id: string;
    status: "staged";
    stepKey: string;
    action: string;
    connector: string;
    reversibilityTier: ReversibilityTier;
    planHash: string;
  };
}

function projectAfter(before: unknown, canonicalArgs: Record<string, unknown>): unknown {
  if (isRecord(before)) return { ...before, ...canonicalArgs };
  return canonicalArgs;
}

export class SiktoStagingSession {
  readonly manifests: readonly ConnectorManifest[];
  readonly orgId: string;
  readonly changeSetId: string;
  readonly targetEnvironment: TargetEnvironment;
  readonly agentId: string;
  readonly sessionId: string;
  readonly createdAt: number;

  private readonly overlay: SessionCowOverlay;
  private readonly now: () => number;
  private readonly generateStagedId: () => string;
  private readonly onFlush?: (changeSet: StagedChangeSet) => void | Promise<void>;
  private readonly steps: StagedProxyStep[] = [];
  private readonly resourceValues = new Map<string, unknown>();
  private title: string;
  private summary?: string;
  private lifecycle: "DRAFTING" | "OPEN" = "DRAFTING";
  private revision = 1 as const;
  private planHash: string;
  private updatedAt: number;
  private highestTier: ReversibilityTier = "REVERSIBLE";
  private estimatedCostUsd = 0;

  constructor(options: SiktoSessionOptions = {}) {
    this.manifests = options.manifests ?? DEFAULT_MANIFESTS;
    this.agentId = options.agentId ?? "agent_sdk";
    this.orgId = options.orgId ?? "demo-org";
    this.targetEnvironment = options.targetEnvironment ?? "sandbox";
    this.now = options.now ?? (() => Date.now());
    this.generateStagedId =
      options.generateStagedId ??
      (() => generateUlid(this.now()));
    this.createdAt = this.now();
    this.updatedAt = this.createdAt;
    this.changeSetId =
      options.changeSetId ?? `cs_${generateUlid(this.now())}`;
    this.sessionId =
      options.sessionId ?? `sess_${generateUlid(this.now())}`;
    this.title = options.title ?? "Staged agent changes";
    this.summary = options.summary;
    this.onFlush = options.onFlush;
    this.overlay = new SessionCowOverlay({
      now: this.now,
      fieldHasher: (values, fields) =>
        computeWatchedFieldHash(values, fields),
    });
    this.planHash = this.computePlanHash();
  }

  get status(): "DRAFTING" | "OPEN" {
    return this.lifecycle;
  }

  get currentPlanHash(): string {
    return this.planHash;
  }

  get stepCount(): number {
    return this.steps.length;
  }

  listSteps(): StagedProxyStep[] {
    return cloneJson(this.steps);
  }

  getSnapshot(): StagedChangeSet {
    return cloneJson(this.buildSnapshot());
  }

  /**
   * Resolve and process one MCP tool call.
   *
   * READ tools consult the overlay first and otherwise pass through, recording
   * a read-set snapshot. WRITE tools (and every unregistered tool through the
   * fail-safe default) are staged in the overlay and never forwarded.
   */
  async callTool(
    toolName: string,
    rawArgs: Record<string, unknown>,
    ctx: ToolCallContext,
  ): Promise<ToolCallOutcome> {
    const sanitizedRaw = sanitizeArgs(rawArgs);
    const resolved = resolveSiktoTool(toolName, sanitizedRaw, this.manifests);
    const isRead = !resolved.failSafe && resolved.capability.spec.mode === "READ";
    if (isRead) {
      return this.handleRead(toolName, sanitizedRaw, resolved, ctx);
    }
    return this.handleWrite(toolName, sanitizedRaw, resolved, ctx);
  }

  private format(ctx: ToolCallContext, value: unknown): unknown {
    return ctx.formatValue ? ctx.formatValue(value) : value;
  }

  private parse(ctx: ToolCallContext, raw: unknown): unknown {
    return ctx.parseValue ? ctx.parseValue(raw) : raw;
  }

  private resourceKey(connector: string, resourceType: string, resourceId: string): string {
    return `${connector}/${resourceType}/${resourceId}`;
  }

  private async handleRead(
    toolName: string,
    rawArgs: Record<string, unknown>,
    resolved: ResolvedSiktoTool,
    ctx: ToolCallContext,
  ): Promise<ToolCallOutcome> {
    const args = resolved.args;
    const resourceType = deriveResourceType(resolved.connector, resolved.action);
    const resourceId = extractResourceId(args);

    if (resourceId === undefined) {
      const raw = await ctx.invoke(toolName, rawArgs);
      return { outcome: "passthrough", result: raw };
    }

    const parsedHandle = parseStagedHandle(resourceId);
    const watchedFields = resolved.capability.spec.watchedCasFields;
    let upstreamRaw: unknown;
    let didPassthrough = false;

    const overlayResult = await this.overlay.readThrough(
      {
        connector: parsedHandle?.connector ?? resolved.connector,
        resourceType: parsedHandle?.resourceType ?? resourceType,
        resourceId,
      },
      async () => {
        didPassthrough = true;
        upstreamRaw = await ctx.invoke(toolName, rawArgs);
        return this.parse(ctx, upstreamRaw);
      },
      { watchedFields },
    );

    const value = overlayResult.value;
    if (overlayResult.source === "overlay") {
      if (parsedHandle) {
        const entry = this.overlay.handles.resolve(resourceId);
        if (entry) {
          this.resourceValues.set(
            this.resourceKey(entry.connector, entry.resourceType, entry.resourceId),
            value,
          );
        }
      } else {
        this.resourceValues.set(
          this.resourceKey(resolved.connector, resourceType, resourceId),
          value,
        );
      }
      return { outcome: "overlay", result: this.format(ctx, value) };
    }

    this.resourceValues.set(
      this.resourceKey(
        parsedHandle?.connector ?? resolved.connector,
        parsedHandle?.resourceType ?? resourceType,
        parsedHandle?.id ?? resourceId,
      ),
      value,
    );
    const snapshot = this.overlay.getSnapshot(
      parsedHandle?.connector ?? resolved.connector,
      parsedHandle?.resourceType ?? resourceType,
      parsedHandle?.id ?? resourceId,
    );
    return {
      outcome: "passthrough",
      result: didPassthrough ? upstreamRaw : this.format(ctx, value),
      ...(snapshot ? { snapshot: snapshot as StagedReadSnapshot } : {}),
    };
  }

  private async handleWrite(
    toolName: string,
    rawArgs: Record<string, unknown>,
    resolved: ResolvedSiktoTool,
    ctx: ToolCallContext,
  ): Promise<ToolCallOutcome> {
    const canonicalArgs = sanitizeArgs(resolved.args);
    const stepKey = `step_${this.steps.length + 1}`;
    const manifest = resolved.manifest ?? {
      connector: resolved.connector,
      version: resolved.manifestVersion,
      mcpToolBindings: {},
      actions: {},
    };
    const explicitResourceType = deriveResourceType(
      resolved.connector,
      resolved.action,
    );

    let resourceType = explicitResourceType;
    let resourceId = extractResourceId(canonicalArgs);
    let mode: "create" | "update" = isCreateAction(resolved.action)
      ? "create"
      : "update";
    const extraDependencies = new Set<string>();

    if (mode === "update" && resourceId !== undefined) {
      const handle = parseStagedHandle(resourceId);
      if (handle) {
        const entry = this.overlay.handles.resolve(resourceId);
        if (entry) {
          resourceType = entry.resourceType;
          resourceId = entry.resourceId;
          extraDependencies.add(entry.stepKey);
        }
      }
    }
    if (mode === "update" && resourceId === undefined) {
      mode = "create";
    }

    let before: unknown;
    if (mode === "update" && resourceId !== undefined) {
      const key = this.resourceKey(resolved.connector, resourceType, resourceId);
      before = this.resourceValues.get(key);
      const hasSnapshot = this.overlay.getSnapshot(
        resolved.connector,
        resourceType,
        resourceId,
      );
      if (!hasSnapshot && ctx.implicitRead) {
        try {
          const raw = await ctx.implicitRead({
            toolName,
            action: resolved.action,
            connector: resolved.connector,
            resourceType,
            resourceId,
            args: canonicalArgs,
          });
          if (raw !== undefined) {
            const parsed = this.parse(ctx, raw);
            await this.overlay.readThrough(
              { connector: resolved.connector, resourceType, resourceId },
              async () => parsed,
              { watchedFields: resolved.capability.spec.watchedCasFields },
            );
            before = parsed;
            this.resourceValues.set(key, parsed);
          }
        } catch {
          // Implicit pre-write reads are best effort; the diff falls back to
          // the args when the upstream read is unavailable.
        }
      }
    }

    const stagedId = mode === "create" ? this.generateStagedId() : undefined;
    const stagedValue =
      mode === "create" && stagedId !== undefined
        ? { ...canonicalArgs, id: stagedId, status: "staged" }
        : undefined;

    const stageResult = this.overlay.stageWrite({
      stepKey,
      connector: resolved.connector,
      resourceType,
      action: resolved.action,
      args: canonicalArgs,
      mode,
      ...(mode === "update" ? { resourceId: resourceId as string } : {}),
      ...(mode === "create" ? { stagedId: stagedId as string } : {}),
      ...(mode === "create" ? { stagedValue } : {}),
    });

    const after =
      mode === "create"
        ? stagedValue
        : projectAfter(before, canonicalArgs);

    const evaluation: ActionEvaluation = evaluateAction({
      manifest,
      action: resolved.action,
      before,
      args: canonicalArgs,
      after,
    });

    const step: StagedProxyStep = {
      stepKey,
      orderIndex: this.steps.length + 1,
      connector: resolved.connector,
      manifestVersion: resolved.manifestVersion,
      action: resolved.action,
      reversibilityTier: evaluation.reversibilityTier,
      idempotencyStrategy: evaluation.idempotencyStrategy,
      args: canonicalArgs,
      ...(before !== undefined ? { before: cloneJson(before) } : {}),
      after: cloneJson(after),
      diff: evaluation.diff,
      blastRadius: evaluation.blastRadius,
      ...(evaluation.lossyWarning !== undefined
        ? { lossyWarning: evaluation.lossyWarning }
        : {}),
      ...(evaluation.editableFields !== undefined
        ? { editableFields: evaluation.editableFields }
        : {}),
      ...(stageResult.handle !== undefined
        ? { symbolicHandle: stageResult.handle.raw }
        : {}),
      dependsOnStepKeys: [
        ...new Set([
          ...stageResult.dependsOnStepKeys,
          ...extraDependencies,
        ]),
      ],
      failSafe: resolved.failSafe,
      ...(evaluation.inverse !== undefined
        ? { inverse: evaluation.inverse }
        : {}),
      idempotencyKey: `sikto_${this.changeSetId}_${stepKey}_v1_a1`,
      status: "STAGED",
    };

    this.steps.push(step);
    if (tierRank(step.reversibilityTier) > tierRank(this.highestTier)) {
      this.highestTier = step.reversibilityTier;
    }
    this.estimatedCostUsd =
      Math.round(
        (this.estimatedCostUsd + (evaluation.blastRadius.estimatedCostUsd ?? 0)) *
          100,
      ) / 100;
    this.updatedAt = this.now();
    this.planHash = this.computePlanHash();

    const stagedIdOrResourceId =
      stageResult.handle?.raw ?? resourceId ?? stagedId ?? "";
    const stagedResponse = {
      id: stagedIdOrResourceId,
      status: "staged" as const,
      stepKey,
      action: resolved.action,
      connector: resolved.connector,
      reversibilityTier: evaluation.reversibilityTier,
      planHash: this.planHash,
    };

    return {
      outcome: "staged",
      result: this.format(ctx, stagedResponse),
      step: cloneJson(step),
      stagedResponse,
    };
  }

  /**
   * Transition the session from DRAFTING to OPEN and notify `onFlush`.
   * Calling flush on an already-OPEN session is idempotent and returns the
   * same snapshot without re-invoking `onFlush`.
   */
  async flush(meta: { title?: string; summary?: string } = {}): Promise<StagedChangeSet> {
    if (meta.title !== undefined && meta.title.length > 0) {
      this.title = meta.title;
    }
    if (meta.summary !== undefined) {
      this.summary = meta.summary;
    }
    if (this.lifecycle === "OPEN") {
      return this.getSnapshot();
    }
    this.lifecycle = "OPEN";
    this.updatedAt = this.now();
    this.planHash = this.computePlanHash();
    const snapshot = this.getSnapshot();
    if (this.onFlush) {
      await this.onFlush(snapshot);
    }
    return snapshot;
  }

  private computePlanHash(): string {
    const preconditions = this.overlay
      .listSnapshots()
      .map((snapshot) => ({
        connector: snapshot.connector,
        resourceType: snapshot.resourceType,
        resourceId: snapshot.resourceId,
        fieldHash: snapshot.fieldHash ?? null,
      }));
    return computePlanHash({
      orgId: this.orgId,
      changeSetId: this.changeSetId,
      revision: this.revision,
      targetEnvironment: this.targetEnvironment,
      steps: this.steps.map((step) => ({
        stepKey: step.stepKey,
        connector: step.connector,
        manifestVersion: step.manifestVersion,
        action: step.action,
        args: step.args,
        dependsOnStepKeys: step.dependsOnStepKeys,
        reversibilityTier: step.reversibilityTier,
      })),
      preconditions,
    });
  }

  private buildSnapshot(): StagedChangeSet {
    const snapshots: StagedReadSnapshot[] = this.overlay
      .listSnapshots()
      .map((snapshot) => ({
        connector: snapshot.connector,
        resourceType: snapshot.resourceType,
        resourceId: snapshot.resourceId,
        watchedFields: [...snapshot.watchedFields],
        watchedValues: { ...snapshot.watchedValues },
        ...(snapshot.fieldHash !== undefined
          ? { fieldHash: snapshot.fieldHash }
          : {}),
        ...(snapshot.etagOrUpdatedAt !== undefined
          ? { etagOrUpdatedAt: snapshot.etagOrUpdatedAt }
          : {}),
        capturedAt: snapshot.capturedAt,
      }));
    return {
      orgId: this.orgId,
      changeSetId: this.changeSetId,
      kind: "NORMAL",
      title: this.title,
      ...(this.summary !== undefined ? { summary: this.summary } : {}),
      targetEnvironment: this.targetEnvironment,
      agentId: this.agentId,
      sessionId: this.sessionId,
      status: this.lifecycle,
      revision: this.revision,
      planHash: this.planHash,
      createdAt: this.createdAt,
      updatedAt: this.updatedAt,
      highestTier: this.highestTier,
      estimatedCostUsd: this.estimatedCostUsd,
      steps: this.steps,
      readSetSnapshots: snapshots,
    };
  }
}

export function createSiktoSession(
  options: SiktoSessionOptions = {},
): SiktoStagingSession {
  return new SiktoStagingSession(options);
}
