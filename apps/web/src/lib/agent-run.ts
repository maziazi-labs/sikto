/**
 * One run of the Billing Ops demo agent, end to end: Mastra agent behind
 * `withSikto`, then the staged change set written to Convex as a Business PR.
 * When that run cannot open a PR, `openBillingCase` seeds the deterministic
 * double-billing case instead.
 *
 * Kept free of TanStack Start so it can be tested directly. The server
 * function in `agent-server.ts` adds the request handling around it.
 */

import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";
import { runBillingAgentOnce, type BillingRunResult } from "@sikto/adapter-mastra";
import {
  createDoubleBillingScenario,
  DOUBLE_BILLING_TITLE,
} from "@sikto/registry";
import type { StagedChangeSet, StagedReadSnapshot } from "@sikto/sdk";

export const DEMO_ORG_ID = "demo-org";
export const DEFAULT_DEMO_SESSION_ID = "demo-session";

interface Mutation<Args, Result> {
  (args: Args): Promise<Result>;
}

export interface SeedScenarioResult {
  changeSetId: string;
  planHash?: string;
}

/** One simulated production record, as it is now. */
export interface ProductionRecord {
  connector: string;
  resourceType: string;
  resourceId: string;
  fields: Record<string, unknown>;
}

/** The Convex functions that turn a staged plan into an OPEN PR. */
export interface ConvexStagingApi {
  createDraft: Mutation<Record<string, unknown>, string>;
  stageStep: Mutation<Record<string, unknown>, unknown>;
  saveReadSnapshot: Mutation<Record<string, unknown>, unknown>;
  finalizeDraftToOpen: Mutation<
    Record<string, unknown>,
    { changeSetId: string; status: "OPEN"; planHash: string }
  >;
  /** `sandbox:seedScenario`: the deterministic Double-Billing fallback case. */
  seedScenario?: Mutation<
    { demoSessionId: string; scenario: "double-billing" },
    SeedScenarioResult
  >;
  /** `sandboxProduction:getForSession`: what production says right now. */
  readProduction?: (demoSessionId: string) => Promise<ProductionRecord[]>;
}

/** One production field, or `undefined` when it cannot be read. */
export async function readProductionField(
  api: ConvexStagingApi | undefined,
  demoSessionId: string,
  resourceId: string,
  field: string,
): Promise<unknown> {
  try {
    const records = (await api?.readProduction?.(demoSessionId)) ?? [];
    return records.find((record) => record.resourceId === resourceId)?.fields[
      field
    ];
  } catch {
    // The commit checks production again, so an unread field is safe.
    return undefined;
  }
}

const createDraftRef = makeFunctionReference<"mutation">("changeSets:createDraft");
const stageStepRef = makeFunctionReference<"mutation">("changeSets:stageStep");
const saveReadSnapshotRef = makeFunctionReference<"mutation">(
  "changeSets:saveReadSnapshot",
);
const finalizeRef = makeFunctionReference<"mutation">(
  "changeSets:finalizeDraftToOpen",
);
const seedScenarioRef = makeFunctionReference<"mutation">("sandbox:seedScenario");
const getForSessionRef = makeFunctionReference<
  "query",
  { demoSessionId: string },
  ProductionRecord[]
>("sandboxProduction:getForSession");

/** Bind the staging mutations to a Convex deployment (Sandbox Mode only). */
export function convexStagingApi(url: string): ConvexStagingApi {
  const client = new ConvexHttpClient(url);
  const call =
    (ref: typeof createDraftRef) =>
    (args: Record<string, unknown>) =>
      client.mutation(ref, args as never) as Promise<never>;
  return {
    createDraft: call(createDraftRef),
    stageStep: call(stageStepRef),
    saveReadSnapshot: call(saveReadSnapshotRef),
    finalizeDraftToOpen: call(finalizeRef),
    seedScenario: (args) =>
      client.mutation(seedScenarioRef, args as never) as Promise<SeedScenarioResult>,
    readProduction: (demoSessionId) =>
      client.query(getForSessionRef, { demoSessionId }),
  };
}

/** `{ "a.b": 1 }` to `{ a: { b: 1 } }`: Convex re-reads watched fields by path. */
function unflatten(values: Record<string, unknown>): Record<string, unknown> {
  const root: Record<string, unknown> = {};
  for (const [path, value] of Object.entries(values)) {
    const keys = path.split(".");
    let node = root;
    keys.slice(0, -1).forEach((key) => {
      const next = node[key];
      node = (
        typeof next === "object" && next !== null ? next : (node[key] = {})
      ) as Record<string, unknown>;
    });
    node[keys[keys.length - 1] as string] = value;
  }
  return root;
}

function stepHandle(step: StagedChangeSet["steps"][number]): string {
  return step.symbolicHandle ?? `staged://${step.connector}/step/${step.stepKey}`;
}

function snapshotArgs(
  convexChangeSetId: string,
  snapshot: StagedReadSnapshot,
  demoSessionId: string,
) {
  return {
    changeSetId: convexChangeSetId,
    connector: snapshot.connector,
    resourceType: snapshot.resourceType,
    resourceId: snapshot.resourceId,
    watchedFields: snapshot.watchedFields,
    record: unflatten(snapshot.watchedValues),
    ...(snapshot.etagOrUpdatedAt ? { etagOrUpdatedAt: snapshot.etagOrUpdatedAt } : {}),
    demoSessionId,
  };
}

type StagedStep = StagedChangeSet["steps"][number];

function targetId(args: Record<string, unknown>): unknown {
  return args.subscription ?? args.charge ?? args.id;
}

/**
 * The simulated production record a step changes, or `undefined` when the step
 * targets anything else.
 *
 * The model may write without reading first. Then the PR would have no
 * before-snapshot to revert to and no precondition to conflict on, so the
 * sandbox reads the record from the same simulator that seeds the demo.
 */
function simulatedRecord(step: StagedStep): Record<string, unknown> | undefined {
  const id = targetId(step.args);
  if (id === undefined) return undefined;
  return createDoubleBillingScenario().steps.find(
    (known) =>
      known.connector === step.connector &&
      known.action === step.action &&
      targetId(known.args) === id,
  )?.before as Record<string, unknown> | undefined;
}

/** The charge reads the staged refunds depend on, one per charge. */
function refundReads(steps: readonly StagedStep[]) {
  return steps.flatMap((step) => {
    const record =
      step.action === "refunds.create" ? simulatedRecord(step) : undefined;
    if (!record) return [];
    return [
      {
        connector: step.connector,
        resourceType: "charge",
        resourceId: String(targetId(step.args)),
        watchedFields: ["charge.amount_refunded"],
        record,
      },
    ];
  });
}

export interface PushedChangeSet {
  changeSetId: string;
  planHash: string;
  stepKeys: string[];
}

/**
 * Write a flushed change set to Convex as one DRAFTING PR, then open it.
 *
 * The PR always lives in Sandbox Mode (`demo-org`), so it targets the `sandbox`
 * environment: the drift and failure controls refuse anything else.
 *
 * Steps keep their key and order. Convex builds its own idempotency keys and
 * plan hash, so the hash of the returned PR is the one to approve.
 */
export async function pushChangeSetToConvex(
  api: ConvexStagingApi,
  changeSet: StagedChangeSet,
  demoSessionId: string = DEFAULT_DEMO_SESSION_ID,
): Promise<PushedChangeSet> {
  const changeSetId = await api.createDraft({
    orgId: DEMO_ORG_ID,
    targetEnvironment: "sandbox",
    title: changeSet.title,
    agentId: changeSet.agentId,
    sessionId: demoSessionId,
    planHash: changeSet.planHash,
    highestTier: changeSet.highestTier,
    demoSessionId,
  });
  // The agent's own read wins when it captured the watched field.
  const charges = refundReads(changeSet.steps).filter(
    (read) =>
      !changeSet.readSetSnapshots.some(
        (own) =>
          own.resourceId === read.resourceId &&
          own.watchedValues["charge.amount_refunded"] !== undefined,
      ),
  );
  for (const snapshot of changeSet.readSetSnapshots) {
    if (charges.some((read) => read.resourceId === snapshot.resourceId)) continue;
    await api.saveReadSnapshot(snapshotArgs(changeSetId, snapshot, demoSessionId));
  }
  for (const read of charges) {
    await api.saveReadSnapshot({ changeSetId, ...read, demoSessionId });
  }
  for (const step of changeSet.steps) {
    const before = step.before ?? simulatedRecord(step);
    await api.stageStep({
      changeSetId,
      stepKey: step.stepKey,
      connector: step.connector,
      manifestVersion: step.manifestVersion,
      action: step.action,
      reversibilityTier: step.reversibilityTier,
      symbolicHandle: stepHandle(step),
      argsJson: JSON.stringify(step.args),
      ...(before !== undefined
        ? { beforeSnapshotJson: JSON.stringify(before) }
        : {}),
      semanticDiffJson: JSON.stringify(step.diff),
      dependsOnStepKeys: step.dependsOnStepKeys,
      orderIndex: step.orderIndex,
      demoSessionId,
    });
  }
  const opened = await api.finalizeDraftToOpen({ changeSetId, demoSessionId });
  return {
    changeSetId: opened.changeSetId,
    planHash: opened.planHash,
    stepKeys: changeSet.steps.map((step) => step.stepKey),
  };
}

export interface MastraRunInput {
  demoSessionId?: string;
}

export interface MastraRunEnv {
  OPENAI_API_KEY?: string | undefined;
  OPENAI_MODEL?: string | undefined;
  SENTRY_DSN?: string | undefined;
  SENTRY_ENVIRONMENT?: string | undefined;
  CONVEX_URL?: string | undefined;
  VITE_CONVEX_URL?: string | undefined;
}

export interface MastraRunResult {
  mode: BillingRunResult["mode"];
  /** Wall-clock time of the whole run, including the Convex writes. */
  durationMs: number;
  changeSet: StagedChangeSet;
  /** Set when the plan was written to Convex. */
  pushed?: PushedChangeSet;
  /** Why the plan was not written to Convex, when it was not. */
  pushSkippedReason?: string;
}

/** Run the Mastra agent once and, if Convex is configured, open its PR there. */
export async function runMastraBillingAgent(
  input: MastraRunInput = {},
  env: MastraRunEnv = process.env,
  api?: ConvexStagingApi,
): Promise<MastraRunResult> {
  const startedAt = Date.now();
  const demoSessionId = input.demoSessionId?.trim() || DEFAULT_DEMO_SESSION_ID;
  const staging = api ?? stagingApiFromEnv(env);
  const refunded = await readProductionField(
    staging,
    demoSessionId,
    "ch_456",
    "charge.amount_refunded",
  );
  const run = await runBillingAgentOnce({
    chargeRefunded: typeof refunded === "number" && refunded > 0,
    openaiApiKey: env.OPENAI_API_KEY,
    model: env.OPENAI_MODEL,
    sentryDsn: env.SENTRY_DSN,
    ...(env.SENTRY_ENVIRONMENT ? { environment: env.SENTRY_ENVIRONMENT } : {}),
    // The Mastra run wears the same title as the case the visitor knows.
    run: { sessionId: demoSessionId, title: DOUBLE_BILLING_TITLE },
  });

  if (!staging) {
    return {
      mode: run.mode,
      durationMs: Date.now() - startedAt,
      changeSet: run.changeSet,
      pushSkippedReason: "CONVEX_URL is not set; the plan was staged in memory only.",
    };
  }
  const pushed = await pushChangeSetToConvex(staging, run.changeSet, demoSessionId);
  return {
    mode: run.mode,
    durationMs: Date.now() - startedAt,
    changeSet: run.changeSet,
    pushed,
  };
}

function stagingApiFromEnv(env: MastraRunEnv): ConvexStagingApi | undefined {
  const convexUrl = env.CONVEX_URL?.trim() || env.VITE_CONVEX_URL?.trim();
  return convexUrl ? convexStagingApi(convexUrl) : undefined;
}

export interface OpenBillingCaseOptions extends MastraRunInput {
  env?: MastraRunEnv;
  api?: ConvexStagingApi;
  /** Denied decision of the shared 10-runs-per-hour limit: seed without the model. */
  rateLimitRetryAfterMs?: number;
  /** Test seam: replaces the Mastra run. */
  runAgent?: () => Promise<MastraRunResult>;
}

export interface OpenedBillingCase {
  /**
   * `mastra` when the agent's own plan was pushed; `seeded` on fallback;
   * `unstaged` when no Convex deployment is configured and nothing opened.
   */
  source: "mastra" | "seeded" | "unstaged";
  /** Absent when Convex is not configured: the plan stayed in memory. */
  changeSetId?: string;
  planHash: string;
  stepKeys: string[];
  mode: MastraRunResult["mode"];
  durationMs: number;
  /** Why the deterministic case was seeded instead of the agent's PR. */
  fallbackReason?: string;
}

/**
 * Open the Double-Billing case as one pull request.
 *
 * Runs the Mastra agent and pushes its plan to Convex. When the run fails or
 * is rate limited (the 10-runs-per-hour limit shared with the Hedra agent), or
 * comes back without a pushed change set, `sandbox:seedScenario` opens the
 * deterministic case instead, so the visitor always lands on a pull request
 * and never on an error page.
 */
export async function openBillingCase(
  options: OpenBillingCaseOptions = {},
): Promise<OpenedBillingCase> {
  const startedAt = Date.now();
  const demoSessionId = options.demoSessionId?.trim() || DEFAULT_DEMO_SESSION_ID;
  const scenario = createDoubleBillingScenario();

  let fallbackReason: string | undefined;
  if (options.rateLimitRetryAfterMs !== undefined) {
    fallbackReason = `Rate limit reached: 10 agent runs per hour. Try again in ${Math.ceil(options.rateLimitRetryAfterMs / 60_000)} minute(s).`;
  } else {
    try {
      const run = await (
        options.runAgent ??
        (() => runMastraBillingAgent({ demoSessionId }, options.env, options.api))
      )();
      if (run.pushed) {
        return {
          source: "mastra",
          changeSetId: run.pushed.changeSetId,
          planHash: run.pushed.planHash,
          stepKeys: run.pushed.stepKeys,
          mode: run.mode,
          durationMs: Date.now() - startedAt,
        };
      }
      fallbackReason =
        run.pushSkippedReason ?? "The agent run opened no pull request.";
    } catch (error) {
      fallbackReason = error instanceof Error ? error.message : String(error);
    }
  }

  const staging = options.api ?? stagingApiFromEnv(options.env ?? process.env);
  const stepKeys = scenario.steps.map((step) => step.stepKey);
  if (!staging?.seedScenario) {
    // No Convex deployment to seed into: keep the plan in memory, as the
    // agent-only path did before, and let the caller seed client-side.
    return {
      source: "unstaged",
      planHash: scenario.planHash,
      stepKeys,
      mode: "mock",
      durationMs: Date.now() - startedAt,
      fallbackReason:
        fallbackReason ??
        "CONVEX_URL is not set; the deterministic case could not be seeded.",
    };
  }
  const seeded = await staging.seedScenario({
    demoSessionId,
    scenario: "double-billing",
  });
  return {
    source: "seeded",
    changeSetId: seeded.changeSetId,
    planHash: seeded.planHash ?? scenario.planHash,
    stepKeys,
    mode: "mock",
    durationMs: Date.now() - startedAt,
    fallbackReason:
      fallbackReason ?? "The agent run opened no pull request.",
  };
}
