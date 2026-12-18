/**
 * Local HTTP + SSE server (`:4321`) for the Sikto CLI.
 *
 * Singleton probing (`GET /health`) lets multiple `stdio` MCP proxy processes
 * share one local server without `EADDRINUSE`. The server exposes the
 * StorageDriver-backed `/api/*` endpoints and serves the static `@sikto/ui`
 * SPA from `packages/ui/dist/ui` (or `build/demo`) when available, with a
 * built-in live fallback SPA otherwise.
 */

import { existsSync, statSync } from "node:fs";
import { promises as fs } from "node:fs";
import {
  createServer,
  type IncomingMessage,
  type Server,
  type ServerResponse,
} from "node:http";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  ChangeSetExistsError,
  ChangeSetNotFoundError,
  InvalidStepArgsError,
  StepNotFoundError,
  StepOmissionError,
  type ChangeSetBundle,
  type ChangeSetStatus,
  type LocalStorageDriver,
  type SiktoRealtimeEvent,
  type StagedStepInput,
} from "./storage.js";
import {
  MergeStateError,
  MergeValidationError,
  materializeRevertPr,
  mergeChangeSet,
} from "./engine.js";
import { DEMO_CHANGE_SET_ID, DEMO_ORG_ID } from "./demo.js";
import { FALLBACK_UI_HTML } from "./fallback-ui.js";

export const DEFAULT_LOCAL_PORT = 4321;
export const DEFAULT_LOCAL_HOST = "127.0.0.1";
export const LOCAL_HEALTH_SERVICE = "sikto-local";

const CHANGE_SET_STATUSES: readonly ChangeSetStatus[] = [
  "DRAFTING",
  "OPEN",
  "CONFLICT",
  "APPROVED",
  "COMMITTING",
  "MERGED",
  "PARTIAL_FAILED",
  "REJECTED",
];

const RECONCILE_DECISIONS = [
  "RECONCILE_CHECK",
  "CONFIRM_ALREADY_APPLIED",
  "CONFIRM_NOT_APPLIED",
  "SKIP_STEP",
] as const;

const CONTENT_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".map": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".txt": "text/plain; charset=utf-8",
};

export class LocalHttpError extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.name = "LocalHttpError";
    this.status = status;
  }
}

export interface LocalServerOptions {
  driver: LocalStorageDriver;
  port?: number;
  host?: string;
  /** Explicit static SPA directory, or `false` to force the inline fallback. */
  uiDir?: string | false;
  /** Override the fallback SPA HTML. */
  fallbackHtml?: string;
  sseHeartbeatMs?: number;
}

export interface LocalServerHandle {
  url: string;
  host: string;
  port: number;
  existing: boolean;
  driver: LocalStorageDriver;
  server?: Server;
  close(): Promise<void>;
}

export interface HealthResponse {
  ok: true;
  service: "sikto-local";
  protocol: 1;
  pid: number;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function encodeParam(value: string): string {
  return encodeURIComponent(value);
}

function decodeParam(raw: string): string {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw new LocalHttpError(400, "Malformed URL encoding.");
  }
}

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
): void {
  const text = JSON.stringify(body);
  res.statusCode = status;
  res.setHeader("Content-Type", "application/json; charset=utf-8");
  res.setHeader("Cache-Control", "no-store");
  res.setHeader("Content-Length", Buffer.byteLength(text));
  res.end(text);
}

function sendText(
  res: ServerResponse,
  status: number,
  text: string,
  contentType = "text/plain; charset=utf-8",
): void {
  res.statusCode = status;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Content-Length", Buffer.byteLength(text));
  res.end(text);
}

function errorStatus(error: unknown): number {
  if (error instanceof LocalHttpError) return error.status;
  if (
    error instanceof ChangeSetNotFoundError ||
    error instanceof StepNotFoundError
  ) {
    return 404;
  }
  if (
    error instanceof ChangeSetExistsError ||
    error instanceof StepOmissionError ||
    error instanceof MergeStateError
  ) {
    return 409;
  }
  if (
    error instanceof InvalidStepArgsError ||
    error instanceof MergeValidationError
  ) {
    return 400;
  }
  if (
    error instanceof Error &&
    (error.name === "StrictJsonError" || error.name === "DagCycleError" || error.name === "DagDependencyError")
  ) {
    return 400;
  }
  return 500;
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function readBody(req: IncomingMessage, maxBytes = 1_000_000): Promise<string> {
  return new Promise<string>((resolve, reject) => {
    const chunks: Buffer[] = [];
    let size = 0;
    let settled = false;
    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      reject(error);
    };
    req.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > maxBytes) {
        fail(new LocalHttpError(413, "Request body is too large."));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on("end", () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString("utf8"));
    });
    req.on("error", (error) => fail(error));
  });
}

async function readJsonObject(req: IncomingMessage): Promise<Record<string, unknown>> {
  const text = await readBody(req);
  if (text.trim() === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new LocalHttpError(400, "Request body must be valid JSON.");
  }
  if (!isRecord(parsed)) {
    throw new LocalHttpError(400, "Request body must be a JSON object.");
  }
  return parsed;
}

function optionalString(value: unknown, field: string): string | undefined {
  if (value === undefined) return undefined;
  if (typeof value !== "string") {
    throw new LocalHttpError(400, `${field} must be a string.`);
  }
  return value;
}

function resolveStaticUiDir(explicit?: string | false): string | undefined {
  if (explicit === false) return undefined;
  if (explicit !== undefined) {
    if (!existsSync(explicit) || !statSync(explicit).isDirectory()) {
      throw new Error(`Static UI directory "${explicit}" does not exist.`);
    }
    return path.resolve(explicit);
  }
  const fromEnv = process.env.SIKTO_UI_DIR;
  if (fromEnv !== undefined && fromEnv.trim() !== "") {
    const resolved = path.resolve(fromEnv);
    if (existsSync(resolved) && statSync(resolved).isDirectory()) return resolved;
  }
  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const packageRoot =
    path.basename(moduleDir) === "dist" || path.basename(moduleDir) === "src"
      ? path.dirname(moduleDir)
      : moduleDir;
  const candidates = [
    // The CLI's own functional SPA (LocalHttpSseTransport, no mock data).
    path.join(packageRoot, "dist/ui"),
    // A workspace build of the shared UI demo, then the published UI layout.
    path.resolve(packageRoot, "../ui/dist/ui"),
    path.resolve(packageRoot, "../ui/build/demo"),
  ];
  for (const candidate of candidates) {
    if (
      existsSync(candidate) &&
      statSync(candidate).isDirectory() &&
      existsSync(path.join(candidate, "index.html"))
    ) {
      return candidate;
    }
  }
  return undefined;
}

function snapshotStepToInput(
  raw: unknown,
  index: number,
): StagedStepInput {
  if (!isRecord(raw)) {
    throw new LocalHttpError(400, `steps[${index}] must be an object.`);
  }
  const stepKey =
    typeof raw.stepKey === "string" && raw.stepKey.length > 0
      ? raw.stepKey
      : `step_${index + 1}`;
  const connector =
    typeof raw.connector === "string" ? raw.connector : "unknown";
  const action = typeof raw.action === "string" ? raw.action : "unknown";
  const tier =
    raw.reversibilityTier === "REVERSIBLE" ||
    raw.reversibilityTier === "NATIVE_DRAFT" ||
    raw.reversibilityTier === "IRREVERSIBLE_OUTBOX"
      ? raw.reversibilityTier
      : "IRREVERSIBLE_OUTBOX";
  const argsJson =
    typeof raw.argsJson === "string"
      ? raw.argsJson
      : JSON.stringify(isRecord(raw.args) ? raw.args : {});
  const semanticDiffJson =
    typeof raw.semanticDiffJson === "string"
      ? raw.semanticDiffJson
      : JSON.stringify(Array.isArray(raw.diff) ? raw.diff : []);
  const beforeSnapshotJson =
    typeof raw.beforeSnapshotJson === "string"
      ? raw.beforeSnapshotJson
      : raw.before !== undefined
        ? JSON.stringify(raw.before)
        : undefined;
  const afterSnapshotJson =
    typeof raw.afterSnapshotJson === "string"
      ? raw.afterSnapshotJson
      : raw.after !== undefined
        ? JSON.stringify(raw.after)
        : undefined;
  const status =
    raw.status === "STAGED" ||
    raw.status === "SUCCEEDED" ||
    raw.status === "FAILED" ||
    raw.status === "SKIPPED" ||
    raw.status === "DRAFTING" ||
    raw.status === "POLICY_CHECKED" ||
    raw.status === "APPROVED" ||
    raw.status === "PRECONDITION_VERIFIED" ||
    raw.status === "DISPATCHING" ||
    raw.status === "AMBIGUOUS"
      ? raw.status
      : "STAGED";
  const step: StagedStepInput = {
    stepKey,
    orderIndex:
      typeof raw.orderIndex === "number" && Number.isFinite(raw.orderIndex)
        ? raw.orderIndex
        : index + 1,
    connector,
    manifestVersion:
      typeof raw.manifestVersion === "string" ? raw.manifestVersion : "0.0.0",
    action,
    reversibilityTier: tier,
    symbolicHandle:
      typeof raw.symbolicHandle === "string" ? raw.symbolicHandle : "",
    argsJson,
    semanticDiffJson,
    dependsOnStepKeys: Array.isArray(raw.dependsOnStepKeys)
      ? raw.dependsOnStepKeys.filter(
          (key): key is string => typeof key === "string",
        )
      : [],
    omitted: raw.omitted === true,
    status,
  };
  if (beforeSnapshotJson !== undefined) step.beforeSnapshotJson = beforeSnapshotJson;
  if (afterSnapshotJson !== undefined) step.afterSnapshotJson = afterSnapshotJson;
  if (typeof raw.idempotencyKey === "string") step.idempotencyKey = raw.idempotencyKey;
  if (typeof raw.attemptNonce === "number") step.attemptNonce = raw.attemptNonce;
  if (Array.isArray(raw.editableFields)) {
    step.editableFields = raw.editableFields.filter(
      (field): field is string => typeof field === "string",
    );
  }
  if (typeof raw.lossyWarning === "string") step.lossyWarning = raw.lossyWarning;
  if (isRecord(raw.blastRadius) && typeof raw.blastRadius.summary === "string") {
    step.blastRadius = raw.blastRadius as unknown as NonNullable<
      StagedStepInput["blastRadius"]
    >;
  }
  if (isRecord(raw.inverse) && typeof raw.inverse.action === "string" && isRecord(raw.inverse.args)) {
    step.inverse = raw.inverse as unknown as StagedStepInput["inverse"];
  }
  if (Array.isArray(raw.referencesStepKeys)) {
    step.referencesStepKeys = raw.referencesStepKeys.filter(
      (key): key is string => typeof key === "string",
    );
  }
  if (typeof raw.failSafe === "boolean") step.failSafe = raw.failSafe;
  if (Array.isArray(raw.postCommitCasPreconditions)) {
    step.postCommitCasPreconditions = raw.postCommitCasPreconditions.filter(
      (entry): entry is { field: string; expected: unknown } =>
        isRecord(entry) && typeof entry.field === "string",
    );
  }
  return step;
}

async function handleApi(
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
  driver: LocalStorageDriver,
): Promise<boolean> {
  const method = req.method ?? "GET";
  const pathname = url.pathname;

  if (method === "GET" && pathname === "/health") {
    const body: HealthResponse = {
      ok: true,
      service: "sikto-local",
      protocol: 1,
      pid: process.pid,
    };
    sendJson(res, 200, body);
    return true;
  }

  if (pathname === "/api/changesets") {
    if (method === "GET") {
      const orgId = url.searchParams.get("orgId") ?? DEMO_ORG_ID;
      const sessionId = url.searchParams.get("sessionId") ?? undefined;
      const statusParam = url.searchParams.get("status");
      if (
        statusParam !== null &&
        !CHANGE_SET_STATUSES.includes(statusParam as ChangeSetStatus)
      ) {
        throw new LocalHttpError(400, `Unknown change set status "${statusParam}".`);
      }
      const list = await driver.listChangeSets({
        orgId,
        ...(sessionId !== null && sessionId !== undefined ? { sessionId } : {}),
        ...(statusParam !== null
          ? { status: statusParam as ChangeSetStatus }
          : {}),
      });
      sendJson(res, 200, list);
      return true;
    }
    if (method === "POST") {
      const body = await readJsonObject(req);
      const orgId = optionalString(body.orgId, "orgId") ?? DEMO_ORG_ID;
      const title = optionalString(body.title, "title") ?? "Untitled change set";
      const targetEnvironment =
        body.targetEnvironment === "sandbox" ||
        body.targetEnvironment === "staging" ||
        body.targetEnvironment === "production"
          ? body.targetEnvironment
          : "sandbox";
      const kind =
        body.kind === "NORMAL" || body.kind === "REVERT" || body.kind === "RECOVERY"
          ? body.kind
          : "NORMAL";
      const status =
        typeof body.status === "string" &&
        CHANGE_SET_STATUSES.includes(body.status as ChangeSetStatus)
          ? (body.status as ChangeSetStatus)
          : "DRAFTING";
      const fallbackTier =
        body.highestTier === "REVERSIBLE" ||
        body.highestTier === "NATIVE_DRAFT" ||
        body.highestTier === "IRREVERSIBLE_OUTBOX"
          ? body.highestTier
          : "REVERSIBLE";
        const created = await driver.createChangeSet({
          orgId,
          ...(typeof body.changeSetId === "string"
            ? { changeSetId: body.changeSetId }
            : {}),
          kind,
          targetEnvironment,
          title,
          ...(typeof body.agentId === "string" ? { agentId: body.agentId } : {}),
          ...(typeof body.sessionId === "string"
            ? { sessionId: body.sessionId }
            : {}),
          status,
          ...(typeof body.revision === "number"
            ? { revision: body.revision }
            : {}),
          ...(typeof body.planHash === "string"
            ? { planHash: body.planHash }
            : {}),
          // When steps are supplied their aggregate cost/tier are derived
          // from the staged steps in appendStep, avoiding double counting an
          // SDK snapshot's already-aggregated metadata.
          ...(!Array.isArray(body.steps) || body.steps.length === 0
            ? {
                ...(typeof body.estimatedCostUsd === "number"
                  ? { estimatedCostUsd: body.estimatedCostUsd }
                  : {}),
                ...(body.highestTier === "REVERSIBLE" ||
                body.highestTier === "NATIVE_DRAFT" ||
                body.highestTier === "IRREVERSIBLE_OUTBOX"
                  ? { highestTier: fallbackTier }
                  : {}),
              }
            : {}),
          simulatedDrift: body.simulatedDrift === true,
          ...(typeof body.simulatedFailureStepKey === "string"
            ? { simulatedFailureStepKey: body.simulatedFailureStepKey }
            : {}),
          ...(typeof body.parentChangeSetId === "string"
            ? { parentChangeSetId: body.parentChangeSetId }
            : {}),
          ...(typeof body.inheritedBindingsJson === "string"
            ? { inheritedBindingsJson: body.inheritedBindingsJson }
            : {}),
        });

      if (Array.isArray(body.readSetSnapshots)) {
        for (const [index, raw] of body.readSetSnapshots.entries()) {
          if (!isRecord(raw)) {
            throw new LocalHttpError(
              400,
              `readSetSnapshots[${index}] must be an object.`,
            );
          }
          await driver.saveReadSnapshot(created.changeSetId, {
            connector: typeof raw.connector === "string" ? raw.connector : "unknown",
            resourceType:
              typeof raw.resourceType === "string" ? raw.resourceType : "resource",
            resourceId: typeof raw.resourceId === "string" ? raw.resourceId : "",
            watchedFields: Array.isArray(raw.watchedFields)
              ? raw.watchedFields.filter(
                  (field): field is string => typeof field === "string",
                )
              : [],
            watchedValuesJson:
              typeof raw.watchedValuesJson === "string"
                ? raw.watchedValuesJson
                : JSON.stringify(isRecord(raw.watchedValues) ? raw.watchedValues : {}),
            fieldHash: typeof raw.fieldHash === "string" ? raw.fieldHash : "",
            ...(typeof raw.etagOrUpdatedAt === "string"
              ? { etagOrUpdatedAt: raw.etagOrUpdatedAt }
              : {}),
            ...(typeof raw.capturedAt === "number"
              ? { capturedAt: raw.capturedAt }
              : {}),
          });
        }
      }

      if (Array.isArray(body.steps)) {
        for (const [index, raw] of body.steps.entries()) {
          await driver.appendStep(
            created.changeSetId,
            snapshotStepToInput(raw, index),
          );
        }
      }

      sendJson(res, 201, await driver.getChangeSet(created.changeSetId));
      return true;
    }
    return false;
  }

  if (pathname === "/api/events") {
    if (method !== "GET") return false;
    // Handled by the SSE caller in the main request handler.
    return false;
  }

  if (pathname === "/api/demo/toggle-drift" && method === "POST") {
    const body = await readJsonObject(req);
    const targetId =
      typeof body.changeSetId === "string" ? body.changeSetId : DEMO_CHANGE_SET_ID;
    const bundle = await driver.getChangeSet(targetId);
    const record = bundle.changeSet;

    const hasDrift = Object.prototype.hasOwnProperty.call(body, "simulatedDrift");
    const hasFailure = Object.prototype.hasOwnProperty.call(
      body,
      "simulatedFailureStepKey",
    );
    if (hasDrift && typeof body.simulatedDrift !== "boolean") {
      throw new LocalHttpError(400, "simulatedDrift must be a boolean.");
    }
    if (
      hasFailure &&
      body.simulatedFailureStepKey !== null &&
      typeof body.simulatedFailureStepKey !== "string"
    ) {
      throw new LocalHttpError(
        400,
        "simulatedFailureStepKey must be a step key or null.",
      );
    }
    const nextDrift = hasDrift
      ? (body.simulatedDrift as boolean)
      : hasFailure
        ? record.simulatedDrift
        : !record.simulatedDrift;
    let nextFailure: string | null = record.simulatedFailureStepKey ?? null;
    if (hasFailure) {
      nextFailure = body.simulatedFailureStepKey as string | null;
    }
    if (
      nextFailure !== null &&
      !bundle.steps.some((step) => step.stepKey === nextFailure)
    ) {
      throw new LocalHttpError(
        400,
        `Unknown simulatedFailureStepKey "${nextFailure}".`,
      );
    }

    await driver.resetExecution(targetId);
    const patch: Record<string, unknown> = {
      simulatedDrift: nextDrift,
      status: "OPEN",
    };
    if (hasFailure) {
      patch.simulatedFailureStepKey =
        nextFailure === null ? undefined : nextFailure;
    }
    await driver.updateChangeSet(
      targetId,
      patch as Parameters<LocalStorageDriver["updateChangeSet"]>[1],
    );
    sendJson(res, 200, await driver.getChangeSet(targetId));
    return true;
  }

  const revertMatch = /^\/api\/changesets\/([^/]+)\/revert$/.exec(pathname);
  if (revertMatch && method === "POST") {
    const id = decodeParam(revertMatch[1] as string);
    sendJson(res, 200, await materializeRevertPr(driver, id));
    return true;
  }

  const mergeMatch = /^\/api\/changesets\/([^/]+)\/merge$/.exec(pathname);
  if (mergeMatch && method === "POST") {
    const id = decodeParam(mergeMatch[1] as string);
    // Drain an optional body so keep-alive connections stay clean.
    await readBody(req);
    sendJson(res, 200, await mergeChangeSet(driver, id));
    return true;
  }

  const reconcileMatch =
    /^\/api\/changesets\/([^/]+)\/reconcile\/([^/]+)$/.exec(pathname);
  if (reconcileMatch && method === "POST") {
    const id = decodeParam(reconcileMatch[1] as string);
    const stepKey = decodeParam(reconcileMatch[2] as string);
    const body = await readJsonObject(req);
    const decision = body.decision;
    if (
      typeof decision !== "string" ||
      !RECONCILE_DECISIONS.includes(decision as (typeof RECONCILE_DECISIONS)[number])
    ) {
      throw new LocalHttpError(
        400,
        `decision must be one of ${RECONCILE_DECISIONS.join(", ")}.`,
      );
    }
    const bundle = await driver.getChangeSet(id);
    const step = bundle.steps.find((candidate) => candidate.stepKey === stepKey);
    if (!step) throw new StepNotFoundError(id, stepKey);
    await driver.transitionStepStatus(id, stepKey, {
      status: step.status,
      reconciliationStatus: decision,
    });
    sendJson(res, 200, {
      changeSetId: id,
      stepKey,
      reconciliationStatus: decision,
    });
    return true;
  }

  const stepMatch =
    /^\/api\/changesets\/([^/]+)\/steps\/([^/]+)$/.exec(pathname);
  if (stepMatch && method === "GET") {
    const id = decodeParam(stepMatch[1] as string);
    const stepKey = decodeParam(stepMatch[2] as string);
    const bundle = await driver.getChangeSet(id);
    const step = bundle.steps.find((candidate) => candidate.stepKey === stepKey);
    if (!step) throw new StepNotFoundError(id, stepKey);
    sendJson(res, 200, step);
    return true;
  }
  if (stepMatch && method === "PATCH") {
    const id = decodeParam(stepMatch[1] as string);
    const stepKey = decodeParam(stepMatch[2] as string);
    const body = await readJsonObject(req);
    let argsJson: string | undefined;
    if (body.args !== undefined) {
      if (!isRecord(body.args)) {
        throw new LocalHttpError(400, "args must be a JSON object.");
      }
      argsJson = JSON.stringify(body.args);
    } else if (body.argsJson !== undefined) {
      if (typeof body.argsJson !== "string") {
        throw new LocalHttpError(400, "argsJson must be a string.");
      }
      argsJson = body.argsJson;
    }
    let omitted: boolean | undefined;
    if (body.omitted !== undefined) {
      if (typeof body.omitted !== "boolean") {
        throw new LocalHttpError(400, "omitted must be a boolean.");
      }
      omitted = body.omitted;
    }
    const actorId =
      typeof body.actorId === "string" && body.actorId.length > 0
        ? body.actorId
        : "reviewer_local";
    const patch: { argsJson?: string; omitted?: boolean; actorId: string } = {
      actorId,
    };
    if (argsJson !== undefined) patch.argsJson = argsJson;
    if (omitted !== undefined) patch.omitted = omitted;
    const result = await driver.updateStepArgs(id, stepKey, patch);
    sendJson(res, 200, result);
    return true;
  }

  const changeSetMatch = /^\/api\/changesets\/([^/]+)$/.exec(pathname);
  if (changeSetMatch && method === "GET") {
    const id = decodeParam(changeSetMatch[1] as string);
    sendJson(res, 200, await driver.getChangeSet(id));
    return true;
  }

  if (pathname.startsWith("/api/")) {
    sendJson(res, 404, { error: `No API route for ${method} ${pathname}.` });
    return true;
  }
  return false;
}

async function serveStatic(
  req: IncomingMessage,
  res: ServerResponse,
  pathname: string,
  uiDir: string | undefined,
  fallbackHtml: string,
): Promise<void> {
  const method = req.method ?? "GET";
  if (method !== "GET" && method !== "HEAD") {
    sendText(res, 405, "Method Not Allowed");
    return;
  }
  let decoded: string;
  try {
    decoded = decodeURIComponent(pathname);
  } catch {
    sendText(res, 400, "Bad Request");
    return;
  }
  if (decoded.includes("\0")) {
    sendText(res, 400, "Bad Request");
    return;
  }
  if (decoded.split("/").some((segment) => segment === "..")) {
    sendText(res, 403, "Forbidden");
    return;
  }

  if (!uiDir) {
    if (decoded === "/" || decoded === "/index.html" || path.extname(decoded) === "") {
      res.statusCode = 200;
      res.setHeader("Content-Type", "text/html; charset=utf-8");
      res.setHeader("Cache-Control", "no-store");
      res.setHeader("Content-Length", Buffer.byteLength(fallbackHtml));
      res.end(method === "HEAD" ? undefined : fallbackHtml);
      return;
    }
    sendText(res, 404, "Not Found");
    return;
  }

  const root = path.resolve(uiDir);
  const relative = decoded.replace(/^\/+/, "") || "index.html";
  const target = path.resolve(root, relative);
  if (target !== root && !target.startsWith(root + path.sep)) {
    sendText(res, 403, "Forbidden");
    return;
  }

  const tryFile = async (filePath: string): Promise<Buffer | undefined> => {
    try {
      const stats = await fs.stat(filePath);
      if (stats.isDirectory()) return undefined;
      return await fs.readFile(filePath);
    } catch {
      return undefined;
    }
  };

  let filePath = target;
  let body = await tryFile(filePath);
  if (!body) {
    // SPA fallback for extension-less client routes.
    if (path.extname(relative) === "") {
      filePath = path.join(root, "index.html");
      body = await tryFile(filePath);
    }
  }
  if (!body) {
    sendText(res, 404, "Not Found");
    return;
  }
  const contentType =
    CONTENT_TYPES[path.extname(filePath).toLowerCase()] ??
    "application/octet-stream";
  res.statusCode = 200;
  res.setHeader("Content-Type", contentType);
  res.setHeader("Cache-Control", "no-cache");
  res.setHeader("Content-Length", body.length);
  res.end(method === "HEAD" ? undefined : body);
}

function handleSse(
  req: IncomingMessage,
  res: ServerResponse,
  driver: LocalStorageDriver,
  heartbeatMs: number,
  active: Set<ServerResponse>,
): void {
  res.statusCode = 200;
  res.setHeader("Content-Type", "text/event-stream; charset=utf-8");
  res.setHeader("Cache-Control", "no-cache, no-transform");
  res.setHeader("Connection", "keep-alive");
  res.setHeader("X-Accel-Buffering", "no");
  if (typeof res.flushHeaders === "function") res.flushHeaders();
  res.write("event: connected\ndata: {\"ok\":true}\n\n");
  active.add(res);

  const sendEvent = (event: SiktoRealtimeEvent): void => {
    if (res.writableEnded) return;
    res.write(`event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`);
  };
  const unsubscribe = driver.subscribe("*", sendEvent);
  const heartbeat = setInterval(() => {
    if (!res.writableEnded) res.write(": ping\n\n");
  }, heartbeatMs);
  if (typeof heartbeat.unref === "function") heartbeat.unref();

  const cleanup = (): void => {
    clearInterval(heartbeat);
    unsubscribe();
    active.delete(res);
  };
  req.on("close", cleanup);
  res.on("close", cleanup);
  res.on("error", cleanup);
}

async function handleRequest(
  req: IncomingMessage,
  res: ServerResponse,
  options: {
    driver: LocalStorageDriver;
    uiDir: string | undefined;
    fallbackHtml: string;
    sseHeartbeatMs: number;
    sseClients: Set<ServerResponse>;
  },
): Promise<void> {
  const method = req.method ?? "GET";
  let url: URL;
  try {
    url = new URL(req.url ?? "/", "http://127.0.0.1");
  } catch {
    sendJson(res, 400, { error: "Malformed request URL." });
    return;
  }

  if (method === "OPTIONS") {
    res.statusCode = 204;
    res.setHeader("Allow", "GET, HEAD, POST, PATCH, OPTIONS");
    res.end();
    return;
  }

  if (url.pathname === "/api/events") {
    if (method !== "GET") {
      sendJson(res, 405, { error: "Use GET for the SSE stream." });
      return;
    }
    handleSse(req, res, options.driver, options.sseHeartbeatMs, options.sseClients);
    return;
  }

  try {
    if (url.pathname === "/health" || url.pathname.startsWith("/api/")) {
      const handled = await handleApi(req, res, url, options.driver);
      if (!handled) {
        sendJson(res, 404, {
          error: `No API route for ${method} ${url.pathname}.`,
        });
      }
      return;
    }
    await serveStatic(
      req,
      res,
      url.pathname,
      options.uiDir,
      options.fallbackHtml,
    );
  } catch (error) {
    const status = errorStatus(error);
    if (status === 500) {
      console.error("Sikto local server error:", error);
    }
    if (!res.headersSent) {
      sendJson(res, status, {
        error: status === 500 ? "Internal server error." : errorMessage(error),
      });
    } else if (!res.writableEnded) {
      res.end();
    }
  }
}

export interface StartLocalServerOptions extends LocalServerOptions {}

export async function startLocalServer(
  options: StartLocalServerOptions,
): Promise<LocalServerHandle> {
  const host = options.host ?? DEFAULT_LOCAL_HOST;
  const requestedPort = options.port ?? DEFAULT_LOCAL_PORT;
  const uiDir = resolveStaticUiDir(options.uiDir);
  const fallbackHtml = options.fallbackHtml ?? FALLBACK_UI_HTML;
  const sseHeartbeatMs = options.sseHeartbeatMs ?? 15_000;
  const sseClients = new Set<ServerResponse>();

  const server = createServer((req, res) => {
    void handleRequest(req, res, {
      driver: options.driver,
      uiDir,
      fallbackHtml,
      sseHeartbeatMs,
      sseClients,
    }).catch((error: unknown) => {
      console.error("Sikto local server handler failed:", error);
      if (!res.headersSent) sendJson(res, 500, { error: "Internal server error." });
      else if (!res.writableEnded) res.end();
    });
  });

  await new Promise<void>((resolve, reject) => {
    const onError = (error: Error): void => {
      server.off("listening", onListening);
      reject(error);
    };
    const onListening = (): void => {
      server.off("error", onError);
      resolve();
    };
    server.once("error", onError);
    server.once("listening", onListening);
    server.listen(requestedPort, host);
  });

  const address = server.address();
  const port =
    typeof address === "object" && address !== null
      ? address.port
      : requestedPort;
  const displayHost = host === "0.0.0.0" || host === "::" ? "127.0.0.1" : host;

  let closed = false;
  return {
    url: `http://${displayHost}:${port}`,
    host: displayHost,
    port,
    existing: false,
    driver: options.driver,
    server,
    close: async () => {
      if (closed) return;
      closed = true;
      for (const client of sseClients) {
        try {
          client.end();
          client.destroy();
        } catch {
          // Ignore already-closed streams.
        }
      }
      sseClients.clear();
      await new Promise<void>((resolve) => {
        server.close(() => resolve());
        const withConnections = server as Server & {
          closeAllConnections?: () => void;
        };
        withConnections.closeAllConnections?.();
      });
    },
  };
}

export async function probeLocalServer(options: {
  port?: number;
  host?: string;
  timeoutMs?: number;
} = {}): Promise<HealthResponse | null> {
  const port = options.port ?? DEFAULT_LOCAL_PORT;
  const host = options.host ?? DEFAULT_LOCAL_HOST;
  const timeoutMs = options.timeoutMs ?? 500;
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const response = await fetch(`http://${host}:${port}/health`, {
      signal: controller.signal,
      headers: { accept: "application/json" },
    });
    if (!response.ok) return null;
    const body = (await response.json()) as Partial<HealthResponse>;
    if (
      body.ok === true &&
      body.service === LOCAL_HEALTH_SERVICE &&
      body.protocol === 1
    ) {
      return body as HealthResponse;
    }
    return null;
  } catch {
    return null;
  } finally {
    clearTimeout(timeout);
  }
}

/**
 * Ensure exactly one Sikto local server is listening on `port`.
 *
 * Probes `/health` first; on a race with another process binding first
 * (`EADDRINUSE`), re-probes and reuses the healthy singleton instead of
 * failing. Multiple MCP proxies therefore never collide.
 */
export async function ensureLocalServer(
  options: StartLocalServerOptions,
): Promise<LocalServerHandle> {
  const host = options.host ?? DEFAULT_LOCAL_HOST;
  const port = options.port ?? DEFAULT_LOCAL_PORT;

  if (port !== 0) {
    const existingHealth = await probeLocalServer({ port, host });
    if (existingHealth) {
      return {
        url: `http://${host}:${port}`,
        host,
        port,
        existing: true,
        driver: options.driver,
        close: async () => undefined,
      };
    }
  }

  try {
    return await startLocalServer({ ...options, host, port });
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code !== "EADDRINUSE" || port === 0) {
      throw error;
    }
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const health = await probeLocalServer({ port, host, timeoutMs: 300 });
      if (health) {
        return {
          url: `http://${host}:${port}`,
          host,
          port,
          existing: true,
          driver: options.driver,
          close: async () => undefined,
        };
      }
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    throw error;
  }
}
