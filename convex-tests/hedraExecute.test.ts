import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/node";

import * as hedra from "../convex/hedra.js";
import {
  SIGNING_KEY,
  actionHandler,
  approve,
  approveAndLock,
  createActionHarness,
  executeAction,
  finalizeDraftToOpen,
  createDraft,
  row,
  stageStep,
  stepRow,
  withScheduler,
} from "./harness.js";
import { createMockCtx } from "./mockConvex.js";

vi.mock("@sentry/node", () => ({
  getClient: vi.fn(),
  init: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(),
}));

const API_KEY = "key_id:secret_value_123";
const SENTRY_EVENT_ID = "evt_hedra_402";
const mocked = vi.mocked(Sentry);

const executeApproved = actionHandler(hedra.executeApproved);

interface SeededStep {
  stepKey: string;
  action: string;
  dependsOnStepKeys: string[];
  args: Record<string, unknown>;
  connector?: string;
}

const HEDRA_STEPS: SeededStep[] = [
  {
    stepKey: "step_1",
    action: "hedra.video.generate",
    dependsOnStepKeys: [],
    args: {
      model: "veo-3",
      quality: "fast",
      duration: 4000,
      prompt: "Promo video for Sikto",
    },
  },
  {
    stepKey: "step_2",
    action: "hedra.audio.generate",
    dependsOnStepKeys: ["step_1"],
    args: {
      model: "elevenlabs-v3",
      quality: "standard",
      duration: 15000,
      prompt: "Voice-over for Sikto",
    },
  },
  {
    stepKey: "step_3",
    action: "hedra.image.generate",
    dependsOnStepKeys: ["step_2"],
    args: {
      model: "gpt-image-2",
      quality: "medium",
      prompt: "Campaign cover",
    },
  },
];

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

async function seedHedraChangeSet(steps: SeededStep[] = HEDRA_STEPS) {
  const ctx = createMockCtx();
  const changeSetId = (await createDraft(ctx, {
    orgId: "demo-org",
    demoSessionId: "visitor-a",
    targetEnvironment: "sandbox",
    title: "Hedra campaign",
    agentId: "agent_mastra",
    sessionId: "visitor-a",
    planHash: "initial",
    highestTier: "IRREVERSIBLE_OUTBOX",
  })) as string;
  for (const step of steps) {
    await stageStep(ctx, {
      changeSetId,
      demoSessionId: "visitor-a",
      stepKey: step.stepKey,
      connector: step.connector ?? "hedra",
      manifestVersion: "1.0.0",
      action: step.action,
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      symbolicHandle: `staged://hedra/generation/${step.stepKey}`,
      argsJson: JSON.stringify(step.args),
      beforeSnapshotJson: JSON.stringify({}),
      semanticDiffJson: JSON.stringify({ summary: step.stepKey }),
      dependsOnStepKeys: step.dependsOnStepKeys,
    });
  }
  const plan = await finalizeDraftToOpen(ctx, {
    changeSetId,
    demoSessionId: "visitor-a",
  });
  return { ctx, changeSetId, planHash: plan.planHash as string };
}

function childOf(ctx: ReturnType<typeof createMockCtx>, parentId: string) {
  return (ctx.tables.changeSets ?? []).find(
    (candidate) =>
      candidate.kind === "RECOVERY" && candidate.parentChangeSetId === parentId,
  );
}

function childStepKeys(ctx: ReturnType<typeof createMockCtx>, childId: unknown) {
  return (ctx.tables.changeSetSteps ?? [])
    .filter((candidate) => candidate.changeSetId === childId)
    .map((candidate) => candidate.stepKey);
}

beforeEach(() => {
  process.env.SIKTO_SIGNING_KEY = SIGNING_KEY;
  vi.resetAllMocks();
  mocked.captureException.mockReturnValue(SENTRY_EVENT_ID);
  mocked.flush.mockResolvedValue(true);
  mocked.getClient.mockReturnValue(undefined);
});

afterEach(() => {
  delete process.env.SIKTO_SIGNING_KEY;
  delete process.env.HEDRA_POLL_INTERVAL_MS;
  delete process.env.HEDRA_JOB_TIMEOUT_MS;
  vi.unstubAllGlobals();
});

describe("Hedra commit DAG execution (simulated mode)", () => {
  it("simulates every Hedra step and stores a placeholder output per step", async () => {
    const { ctx, changeSetId, planHash } = await seedHedraChangeSet();
    const { lock } = await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeAction(harness.ctx, {
      changeSetId,
      executionRunId: lock.executionRunId,
    });

    expect(result.status).toBe("MERGED");
    expect(row(ctx, "changeSets", (r) => r._id === changeSetId)?.status).toBe(
      "MERGED",
    );

    for (const [stepKey, contentType, extension] of [
      ["step_1", "video/mp4", "mp4"],
      ["step_2", "audio/mpeg", "mp3"],
      ["step_3", "image/png", "png"],
    ] as const) {
      const step = stepRow(ctx, changeSetId, stepKey);
      expect(step?.status).toBe("SUCCEEDED");
      expect(String(step?.hedraJobId)).toMatch(/^hedra_sim_/);
      expect(step?.hedraJobStatus).toBe("COMPLETED");
      expect(step?.outputContentType).toBe(contentType);
      expect(String(step?.outputUrl)).toMatch(
        new RegExp(`^https://simulated\\.hedra\\.invalid/outputs/${stepKey}-[0-9a-f]+\\.${extension}$`),
      );
      const output = JSON.parse(String(step?.productionOutputJson));
      expect(output).toMatchObject({
        simulated: true,
        placeholder: true,
        connector: "hedra",
        stepKey,
        status: "COMPLETED",
        outputUrl: step?.outputUrl,
        jobId: step?.hedraJobId,
      });
      expect(output.outputs).toContainEqual(
        expect.objectContaining({
          url: step?.outputUrl,
          content_type: contentType,
        }),
      );
    }
  });
});

describe("Hedra commit DAG execution (live mode)", () => {
  it("returns 402 on step 2: fails step 2, skips step 3, and creates a Recovery PR with steps 2-3", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push({ url, method });
      if (method === "POST" && url.endsWith("/models/veo-3")) {
        return jsonResponse(202, {
          job_id: "job_video_1",
          model: "veo-3",
          status: "IN_QUEUE",
          status_url: "/v3/jobs/job_video_1/status",
          result_url: "/v3/jobs/job_video_1",
        });
      }
      if (method === "GET" && url.endsWith("/jobs/job_video_1")) {
        return jsonResponse(200, {
          job_id: "job_video_1",
          model: "veo-3",
          status: "COMPLETED",
          outputs: [
            {
              status: "COMPLETED",
              asset_id: "asset_video_1",
              url: "https://cdn.hedra.example/output.mp4",
              content_type: "video/mp4",
            },
          ],
        });
      }
      if (method === "POST" && url.endsWith("/models/elevenlabs-v3")) {
        return jsonResponse(402, {
          error: {
            code: "INSUFFICIENT_BALANCE",
            message: "Add funds to your API wallet.",
          },
        });
      }
      throw new Error(`Unexpected Hedra request: ${method} ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const { ctx, changeSetId, planHash } = await seedHedraChangeSet();
    const { lock } = await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeApproved(harness.ctx, {
      changeSetId,
      planHash,
      apiKey: API_KEY,
    });

    expect(result.status).toBe("PARTIAL_FAILED");
    expect(result.failedStepKey).toBe("step_2");
    expect(result.recoveryChangeSetId).toBeTruthy();

    const step1 = stepRow(ctx, changeSetId, "step_1");
    expect(step1?.status).toBe("SUCCEEDED");
    expect(step1?.hedraJobId).toBe("job_video_1");
    expect(step1?.hedraJobStatus).toBe("COMPLETED");
    expect(step1?.outputUrl).toBe("https://cdn.hedra.example/output.mp4");
    expect(step1?.outputContentType).toBe("video/mp4");
    expect(JSON.parse(String(step1?.productionOutputJson))).toMatchObject({
      simulated: false,
      jobId: "job_video_1",
      outputUrl: "https://cdn.hedra.example/output.mp4",
    });

    const step2 = stepRow(ctx, changeSetId, "step_2");
    expect(step2?.status).toBe("FAILED");
    expect(String(step2?.errorSummary)).toContain("insufficient_balance");
    expect(step2?.sentryEventId).toBe(SENTRY_EVENT_ID);
    expect(step2?.hedraJobStatus).toBe("SUBMIT_FAILED");

    const step3 = stepRow(ctx, changeSetId, "step_3");
    expect(step3?.status).toBe("SKIPPED");
    expect(step3?.productionResourceId).toBeUndefined();
    expect(step3?.dispatchedAt).toBeUndefined();
    expect(step3?.hedraJobId).toBeUndefined();

    // The third step was never submitted: only step 1 and step 2 reached Hedra.
    expect(
      calls.filter((call) => call.method === "POST").map((call) => call.url),
    ).toEqual([
      "https://api.hedra.com/v3/models/veo-3",
      "https://api.hedra.com/v3/models/elevenlabs-v3",
    ]);
    expect(calls.some((call) => call.url.includes("gpt-image-2"))).toBe(false);

    const parent = row(ctx, "changeSets", (r) => r._id === changeSetId);
    expect(parent?.status).toBe("PARTIAL_FAILED");
    expect(parent?.executionError).toContain("insufficient_balance");

    const child = childOf(ctx, changeSetId);
    expect(child).toMatchObject({
      kind: "RECOVERY",
      status: "OPEN",
      parentChangeSetId: changeSetId,
    });
    expect(child?._id).toBe(result.recoveryChangeSetId);
    expect(childStepKeys(ctx, child?._id)).toEqual(["step_2", "step_3"]);
    const childStep2 = stepRow(ctx, String(child?._id), "step_2");
    const childStep3 = stepRow(ctx, String(child?._id), "step_3");
    expect(childStep2?.status).toBe("STAGED");
    expect(childStep3?.status).toBe("STAGED");
    expect(childStep3?.dependsOnStepKeys).toEqual(["step_2"]);

    // Sentry captured the failure without the visitor's key.
    expect(mocked.captureException).toHaveBeenCalledTimes(1);
    const captured = mocked.captureException.mock.calls[0]?.[0] as Error;
    expect(captured.message).toContain("insufficient_balance");
    expect(JSON.stringify(mocked.captureException.mock.calls)).not.toContain(
      API_KEY,
    );
    expect(JSON.stringify(mocked.captureException.mock.calls)).not.toContain(
      "secret_value_123",
    );
    // No row ever stores the key.
    expect(JSON.stringify(ctx.tables)).not.toContain(API_KEY);
    expect(JSON.stringify(ctx.tables)).not.toContain("secret_value_123");
  });

  it("skips a dependent non-Hedra step on Hedra failure and carries it into the Recovery PR", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      const url = String(input);
      if (url.endsWith("/models/veo-3")) {
        return jsonResponse(402, {
          error: {
            code: "INSUFFICIENT_BALANCE",
            message: "Add funds to your API wallet.",
          },
        });
      }
      throw new Error(`Unexpected Hedra request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const mixedSteps: SeededStep[] = [
      {
        stepKey: "step_1",
        action: "hedra.video.generate",
        dependsOnStepKeys: [],
        args: { model: "veo-3", prompt: "Promo video" },
      },
      {
        stepKey: "step_2",
        connector: "notion",
        action: "notion.pages.create",
        dependsOnStepKeys: ["step_1"],
        args: { title: "Promo video recap" },
      },
    ];
    const { ctx, changeSetId, planHash } = await seedHedraChangeSet(mixedSteps);
    await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeApproved(harness.ctx, {
      changeSetId,
      planHash,
      apiKey: API_KEY,
    });

    expect(result.status).toBe("PARTIAL_FAILED");
    expect(stepRow(ctx, changeSetId, "step_1")?.status).toBe("FAILED");
    const step2 = stepRow(ctx, changeSetId, "step_2");
    expect(step2?.status).toBe("SKIPPED");
    expect(step2?.dispatchedAt).toBeUndefined();
    expect(step2?.productionResourceId).toBeUndefined();
    expect(fetchMock).toHaveBeenCalledTimes(1);

    const child = childOf(ctx, changeSetId);
    expect(childStepKeys(ctx, child?._id)).toEqual(["step_1", "step_2"]);
  });

  it("simulates non-Hedra steps in a mixed DAG and merges after Hedra succeeds", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "POST") {
        return jsonResponse(202, {
          job_id: "job_mixed_1",
          model: "veo-3",
          status: "IN_QUEUE",
          status_url: "/v3/jobs/job_mixed_1/status",
          result_url: "/v3/jobs/job_mixed_1",
        });
      }
      if (url.endsWith("/jobs/job_mixed_1")) {
        return jsonResponse(200, {
          job_id: "job_mixed_1",
          model: "veo-3",
          status: "COMPLETED",
          outputs: [
            {
              status: "COMPLETED",
              asset_id: "asset_mixed_1",
              url: "https://cdn.hedra.example/mixed.mp4",
              content_type: "video/mp4",
            },
          ],
        });
      }
      throw new Error(`Unexpected Hedra request: ${url}`);
    });
    vi.stubGlobal("fetch", fetchMock);

    const mixedSteps: SeededStep[] = [
      {
        stepKey: "step_1",
        action: "hedra.video.generate",
        dependsOnStepKeys: [],
        args: { model: "veo-3", prompt: "Promo video" },
      },
      {
        stepKey: "step_2",
        connector: "notion",
        action: "notion.pages.create",
        dependsOnStepKeys: ["step_1"],
        args: { title: "Promo video recap" },
      },
    ];
    const { ctx, changeSetId, planHash } = await seedHedraChangeSet(mixedSteps);
    await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeApproved(harness.ctx, {
      changeSetId,
      planHash,
      apiKey: API_KEY,
    });

    expect(result.status).toBe("MERGED");
    expect(row(ctx, "changeSets", (r) => r._id === changeSetId)?.status).toBe(
      "MERGED",
    );
    expect(stepRow(ctx, changeSetId, "step_1")?.status).toBe("SUCCEEDED");
    const step2 = stepRow(ctx, changeSetId, "step_2");
    expect(step2?.status).toBe("SUCCEEDED");
    expect(String(step2?.productionResourceId)).toMatch(/^no_live_[0-9a-f]{8}$/);
    expect(JSON.parse(String(step2?.productionOutputJson))).toMatchObject({
      connector: "notion",
      action: "notion.pages.create",
      stepKey: "step_2",
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("redacts the full key and both of its id and secret segments", () => {
    const text = `failed with ${API_KEY} (id key_id, secret secret_value_123)`;
    const redacted = hedra.redactHedraKey(text, API_KEY);
    expect(redacted).toBe("failed with [redacted] (id [redacted], secret [redacted])");
    expect(redacted).not.toContain("key_id");
    expect(redacted).not.toContain("secret_value_123");
    // A bare key-id segment in an upstream message is scrubbed too.
    expect(hedra.redactHedraKey("rejected key_id without secret", API_KEY)).toBe(
      "rejected [redacted] without secret",
    );
  });

  it("deferExecution skips the simulated executor but still schedules the watchdog", async () => {
    const { ctx, changeSetId, planHash } = await seedHedraChangeSet();
    const { ctx: scheduledCtx, scheduled } = withScheduler(ctx);

    const lock = await approveAndLock(scheduledCtx, {
      changeSetId,
      expectedPlanHash: planHash,
      demoSessionId: "visitor-a",
      deferExecution: true,
    });

    expect(lock.status).toBe("COMMITTING");
    expect(scheduled.map((call) => call.name)).toEqual([
      "commitDag:reapStuckCommit",
    ]);
    expect(scheduled[0]).toMatchObject({
      delayMs: 90_000,
      args: { changeSetId, executionRunId: lock.executionRunId },
    });
  });

  it("rejects a mismatched planHash before any Hedra submit", async () => {
    const fetchMock = vi.fn(async () => jsonResponse(200, {}));
    vi.stubGlobal("fetch", fetchMock);
    const { ctx, changeSetId, planHash } = await seedHedraChangeSet();
    await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    await expect(
      executeApproved(harness.ctx, {
        changeSetId,
        planHash: "0".repeat(64),
        apiKey: API_KEY,
      }),
    ).rejects.toThrow(/Plan hash mismatch/i);

    expect(fetchMock).not.toHaveBeenCalled();
    expect(harness.calls.some((call) => call.name.includes("markStep"))).toBe(
      false,
    );
    for (const stepKey of ["step_1", "step_2", "step_3"]) {
      expect(stepRow(ctx, changeSetId, stepKey)?.status).toBe("STAGED");
    }
    expect(
      (ctx.tables.approvalEvents ?? []).length,
    ).toBe(1);
  });

  it("rejects invalid Hedra tool arguments before submitting", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const { ctx, changeSetId, planHash } = await seedHedraChangeSet([
      {
        stepKey: "step_1",
        action: "hedra.video.generate",
        dependsOnStepKeys: [],
        args: { model: "nope", prompt: "Promo video" },
      },
    ]);
    await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeApproved(harness.ctx, {
      changeSetId,
      planHash,
      apiKey: API_KEY,
    });

    expect(result.status).toBe("PARTIAL_FAILED");
    expect(fetchMock).not.toHaveBeenCalled();
    const step = stepRow(ctx, changeSetId, "step_1");
    expect(step?.status).toBe("FAILED");
    expect(String(step?.errorSummary)).toMatch(/Unknown Hedra model/);
  });

  it("fails the first step on invalid_key, skips dependents, and queues all unsent steps in recovery", async () => {
    const fetchMock = vi.fn(async () =>
      jsonResponse(401, {
        error: { code: "UNAUTHORIZED", message: "Invalid API key." },
      }),
    );
    vi.stubGlobal("fetch", fetchMock);

    const { ctx, changeSetId, planHash } = await seedHedraChangeSet();
    await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeApproved(harness.ctx, {
      changeSetId,
      planHash,
      apiKey: API_KEY,
    });

    expect(result.status).toBe("PARTIAL_FAILED");
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(stepRow(ctx, changeSetId, "step_1")?.status).toBe("FAILED");
    expect(String(stepRow(ctx, changeSetId, "step_1")?.errorSummary)).toContain(
      "invalid_key",
    );
    expect(stepRow(ctx, changeSetId, "step_2")?.status).toBe("SKIPPED");
    expect(stepRow(ctx, changeSetId, "step_3")?.status).toBe("SKIPPED");

    const child = childOf(ctx, changeSetId);
    expect(childStepKeys(ctx, child?._id)).toEqual([
      "step_1",
      "step_2",
      "step_3",
    ]);
    expect(JSON.stringify(ctx.tables)).not.toContain(API_KEY);
    expect(JSON.stringify(ctx.tables)).not.toContain("secret_value_123");
  });

  it("marks a failed job FAILED and spawns a Recovery PR without the key in Sentry", async () => {
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "POST") {
        return jsonResponse(202, {
          job_id: "job_failed_1",
          model: "veo-3",
          status: "IN_QUEUE",
          status_url: "/v3/jobs/job_failed_1/status",
          result_url: "/v3/jobs/job_failed_1",
        });
      }
      return jsonResponse(200, {
        job_id: "job_failed_1",
        model: "veo-3",
        status: "FAILED",
        error: { code: "GENERATION_FAILED", message: "Render failed." },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { ctx, changeSetId, planHash } = await seedHedraChangeSet();
    await approve(ctx, changeSetId, planHash);
    const harness = createActionHarness(ctx);

    const result = await executeApproved(harness.ctx, {
      changeSetId,
      planHash,
      apiKey: API_KEY,
    });

    expect(result.status).toBe("PARTIAL_FAILED");
    const step1 = stepRow(ctx, changeSetId, "step_1");
    expect(step1?.status).toBe("FAILED");
    expect(step1?.hedraJobId).toBe("job_failed_1");
    expect(step1?.hedraJobStatus).toBe("FAILED");
    expect(JSON.stringify(mocked.captureException.mock.calls)).not.toContain(
      API_KEY,
    );
    const child = childOf(ctx, changeSetId);
    expect(childStepKeys(ctx, child?._id)).toEqual([
      "step_1",
      "step_2",
      "step_3",
    ]);
  });
});
