import { describe, expect, it, vi } from "vitest";
import { HEDRA_TOOL_DEFINITIONS } from "@sikto/registry/hedra";

import type { ConvexStagingApi } from "../agent-run";
import {
  HEDRA_AGENT_MAX_TOOL_CALLS,
  HEDRA_CHAT_COMPLETIONS_URL,
  HEDRA_CHAT_MODEL,
  HEDRA_LIVE_LABEL,
  HEDRA_SCRIPTED_LABEL,
  HEDRA_SIMULATED_WALLET,
  resolveHedraToolAction,
  runHedraAgent,
} from "../hedra-agent";
import { HEDRA_DEMO_BRIEF } from "../open-hedra-case";

const API_KEY = "hedra_key_id:super_secret_value";

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function fakeApi() {
  const calls: Array<{ fn: string; args: Record<string, unknown> }> = [];
  const api: ConvexStagingApi = {
    createDraft: async (args) => {
      calls.push({ fn: "createDraft", args });
      return "cs_hedra_1";
    },
    stageStep: async (args) => {
      calls.push({ fn: "stageStep", args });
      return `step_doc_${calls.filter((c) => c.fn === "stageStep").length}`;
    },
    saveReadSnapshot: async (args) => {
      calls.push({ fn: "saveReadSnapshot", args });
      return "snap_1";
    },
    finalizeDraftToOpen: async (args) => {
      calls.push({ fn: "finalizeDraftToOpen", args });
      return {
        changeSetId: "cs_hedra_1",
        status: "OPEN" as const,
        planHash: "hedra_plan_hash",
      };
    },
  };
  return { api, calls };
}

function toolCall(
  id: string,
  name: string,
  args: Record<string, unknown>,
) {
  return {
    id,
    type: "function" as const,
    function: { name, arguments: JSON.stringify(args) },
  };
}

function completion(toolCalls: ReturnType<typeof toolCall>[], content: string | null = null) {
  return {
    choices: [
      {
        message: {
          role: "assistant",
          content,
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        },
        finish_reason: toolCalls.length > 0 ? "tool_calls" : "stop",
      },
    ],
  };
}

describe("Hedra agent tool definitions", () => {
  it("generates OpenAI function tools from the Hedra connector manifest", () => {
    expect(HEDRA_TOOL_DEFINITIONS.map((tool) => tool.function.name)).toEqual([
      "hedra_video_generate",
      "hedra_image_generate",
      "hedra_audio_generate",
      "hedra_models_estimate",
    ]);
    for (const tool of HEDRA_TOOL_DEFINITIONS) {
      expect(tool.type).toBe("function");
      expect(tool.function.parameters.type).toBe("object");
      expect(tool.function.description.length).toBeGreaterThan(0);
    }
    expect(resolveHedraToolAction("generate_video")).toBe("hedra.video.generate");
    expect(resolveHedraToolAction("hedra_audio_generate")).toBe("hedra.audio.generate");
    expect(resolveHedraToolAction("hedra.image.generate")).toBe("hedra.image.generate");
    expect(resolveHedraToolAction("not_a_hedra_tool")).toBeUndefined();
  });
});

describe("runHedraAgent (live completion, mocked fetch)", () => {
  it("stages all 3 returned tool calls as steps on one PR and executes none", async () => {
    const { api, calls } = fakeApi();
    const requests: Array<{ url: string; init: RequestInit }> = [];
    const responses = [
      jsonResponse(
        200,
        completion([
          toolCall("call_video", "hedra_video_generate", {
            model: "veo-3",
            quality: "fast",
            duration: 4000,
            count: 1,
            prompt: "Launch promo video",
          }),
          toolCall("call_image", "hedra_image_generate", {
            model: "gpt-image-2",
            quality: "medium",
            count: 1,
            prompt: "Campaign cover image",
          }),
          toolCall("call_audio", "generate_audio", {
            model: "elevenlabs-v3",
            quality: "standard",
            duration_ms: 15000,
            count: 1,
            prompt: "Voice-over for launch",
          }),
        ]),
      ),
      jsonResponse(200, completion([], "Plan staged for review.")),
    ];
    const fetchMock = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      requests.push({ url: String(input), init: init ?? {} });
      return responses.shift() ?? jsonResponse(200, completion([], "Done"));
    });

    const result = await runHedraAgent(
      {
        demoSessionId: "visitor-9",
        brief: "Launch a Hedra promo campaign",
        apiKey: API_KEY,
      },
      { fetch: fetchMock as unknown as typeof fetch, api },
    );

    expect(result).toMatchObject({
      mode: "hedra",
      label: HEDRA_LIVE_LABEL,
      agentLabel: HEDRA_LIVE_LABEL,
      model: HEDRA_CHAT_MODEL,
      staged: true,
      stagedSteps: 3,
      toolCallCount: 3,
      executedSteps: 0,
      changeSetId: "cs_hedra_1",
      planHash: "hedra_plan_hash",
      stepKeys: ["step_1", "step_2", "step_3"],
      hitToolCallLimit: false,
      hitTimeout: false,
      finalMessage: "Plan staged for review.",
    });

    const stagedCalls = calls.filter((call) => call.fn === "stageStep");
    expect(stagedCalls).toHaveLength(3);
    expect(calls.filter((call) => call.fn === "createDraft")).toHaveLength(1);
    expect(calls.filter((call) => call.fn === "saveReadSnapshot")).toHaveLength(0);
    expect(calls.filter((call) => call.fn === "finalizeDraftToOpen")).toHaveLength(1);
    expect(calls[0]?.args).toMatchObject({
      orgId: "demo-org",
      targetEnvironment: "sandbox",
      agentId: "agent_hedra",
      sessionId: "visitor-9",
      demoSessionId: "visitor-9",
      highestTier: "IRREVERSIBLE_OUTBOX",
    });
    expect(stagedCalls.map((call) => call.args.stepKey)).toEqual([
      "step_1",
      "step_2",
      "step_3",
    ]);
    expect(stagedCalls.map((call) => call.args.action)).toEqual([
      "hedra.video.generate",
      "hedra.image.generate",
      "hedra.audio.generate",
    ]);
    for (const call of stagedCalls) {
      expect(call.args).toMatchObject({
        changeSetId: "cs_hedra_1",
        connector: "hedra",
        manifestVersion: "1.0.0",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        dependsOnStepKeys: [],
        demoSessionId: "visitor-9",
      });
      expect(() => JSON.parse(String(call.args.argsJson))).not.toThrow();
      expect(() => JSON.parse(String(call.args.semanticDiffJson))).not.toThrow();
    }
    const audioArgs = JSON.parse(String(stagedCalls[2]?.args.argsJson));
    expect(audioArgs).toMatchObject({
      model: "elevenlabs-v3",
      duration: 15000,
      count: 1,
      prompt: "Voice-over for launch",
    });
    expect(audioArgs.duration_ms).toBeUndefined();

    // Only the chat completions endpoint is called; no generate action runs.
    expect(requests).toHaveLength(2);
    for (const request of requests) {
      expect(request.url).toBe(HEDRA_CHAT_COMPLETIONS_URL);
    }
    const firstInit = requests[0]!.init;
    expect((firstInit.headers as Record<string, string>).Authorization).toBe(
      `Key ${API_KEY}`,
    );
    const firstBody = JSON.parse(String(firstInit.body));
    expect(firstBody.model).toBe(HEDRA_CHAT_MODEL);
    expect(firstBody.tools).toEqual(HEDRA_TOOL_DEFINITIONS);
    expect(firstBody.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ role: "user", content: "Launch a Hedra promo campaign" }),
      ]),
    );

    // The key is never staged, returned, or logged.
    expect(JSON.stringify(calls)).not.toContain(API_KEY);
    expect(JSON.stringify(calls)).not.toContain("super_secret_value");
    expect(JSON.stringify(result)).not.toContain(API_KEY);
    expect(JSON.stringify(result)).not.toContain("super_secret_value");
  });

  it("stops after 8 tool calls even when the completion keeps returning more", async () => {
    const { api, calls } = fakeApi();
    let batch = 0;
    const fetchMock = vi.fn(async () => {
      batch += 1;
      return jsonResponse(
        200,
        completion([
          toolCall(`call_${batch}_1`, "hedra_video_generate", {
            prompt: `Batch ${batch} video 1`,
          }),
          toolCall(`call_${batch}_2`, "hedra_image_generate", {
            prompt: `Batch ${batch} image 1`,
          }),
          toolCall(`call_${batch}_3`, "hedra_audio_generate", {
            prompt: `Batch ${batch} audio 1`,
          }),
        ]),
      );
    });

    const result = await runHedraAgent(
      {
        demoSessionId: "visitor-9",
        brief: "Build a huge campaign",
        apiKey: API_KEY,
      },
      { fetch: fetchMock as unknown as typeof fetch, api },
    );

    expect(HEDRA_AGENT_MAX_TOOL_CALLS).toBe(8);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(result.hitToolCallLimit).toBe(true);
    expect(result.toolCallCount).toBe(8);
    expect(result.stagedSteps).toBe(8);
    expect(result.executedSteps).toBe(0);
    expect(
      calls.filter((call) => call.fn === "stageStep"),
    ).toHaveLength(8);
    expect(result.stepKeys).toEqual([
      "step_1",
      "step_2",
      "step_3",
      "step_4",
      "step_5",
      "step_6",
      "step_7",
      "step_8",
    ]);
  });

  it("rejects invalid tool arguments and reports staged:false to the model", async () => {
    const { api, calls } = fakeApi();
    const requests: RequestInit[] = [];
    let call = 0;
    const fetchMock = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      requests.push(init ?? {});
      call += 1;
      if (call === 1) {
        return jsonResponse(
          200,
          completion([
            toolCall("bad_model", "hedra_video_generate", { model: "nope", prompt: "x" }),
            toolCall("bad_quality", "hedra_video_generate", { model: "veo-3", quality: "zzz", prompt: "x" }),
            toolCall("bad_count", "hedra_video_generate", { model: "veo-3", count: -5, prompt: "x" }),
            toolCall("huge_count", "hedra_video_generate", { model: "veo-3", count: 1e9, prompt: "x" }),
            toolCall("bad_prompt", "hedra_video_generate", { model: "veo-3", prompt: null }),
            toolCall("bad_duration", "hedra_video_generate", { model: "veo-3", duration: 0, prompt: "x" }),
            toolCall("valid_call", "hedra_video_generate", {
              model: "veo-3",
              quality: "fast",
              count: 1,
              duration: 4000,
              prompt: "Valid prompt",
            }),
          ]),
        );
      }
      return jsonResponse(200, completion([], "done"));
    });

    const result = await runHedraAgent(
      {
        demoSessionId: "visitor-9",
        brief: "Validate tool calls",
        apiKey: API_KEY,
      },
      { fetch: fetchMock as unknown as typeof fetch, api },
    );

    expect(result.stagedSteps).toBe(1);
    expect(result.steps).toHaveLength(1);
    expect(result.steps[0]?.args.prompt).toBe("Valid prompt");
    expect(calls.filter((c) => c.fn === "stageStep")).toHaveLength(1);

    const secondBody = JSON.parse(String(requests[1]?.body));
    const toolMessages = (secondBody.messages as Array<{ role: string; tool_call_id?: string; content?: string }>)
      .filter((message) => message.role === "tool");
    const rejectedIds = toolMessages
      .filter((message) => JSON.parse(String(message.content)).staged === false)
      .map((message) => message.tool_call_id);
    expect(rejectedIds).toEqual([
      "bad_model",
      "bad_quality",
      "bad_count",
      "huge_count",
      "bad_prompt",
      "bad_duration",
    ]);
    const validMessage = toolMessages.find((message) => message.tool_call_id === "valid_call");
    expect(JSON.parse(String(validMessage?.content)).staged).toBe(true);
  });

  it("ignores malformed null entries in tool_calls", async () => {
    const { api, calls } = fakeApi();
    const responses = [
      jsonResponse(200, {
        choices: [
          {
            message: {
              role: "assistant",
              content: null,
              tool_calls: [
                null,
                toolCall("valid_call", "hedra_video_generate", {
                  model: "veo-3",
                  prompt: "Valid prompt",
                }),
              ],
            },
            finish_reason: "tool_calls",
          },
        ],
      }),
      jsonResponse(200, completion([], "done")),
    ];
    const fetchMock = vi.fn(async () => responses.shift() ?? jsonResponse(200, completion([], "done")));

    const result = await runHedraAgent(
      {
        demoSessionId: "visitor-9",
        brief: "Null tool call",
        apiKey: API_KEY,
      },
      { fetch: fetchMock as unknown as typeof fetch, api },
    );

    expect(result.stagedSteps).toBe(1);
    expect(result.steps[0]?.stepKey).toBe("step_1");
    expect(calls.filter((c) => c.fn === "stageStep")).toHaveLength(1);
  });

  it("stops at the deadline when the completion does not resolve", async () => {
    const { api } = fakeApi();
    const fetchMock = vi.fn(
      () => new Promise<Response>(() => {}),
    );

    const result = await runHedraAgent(
      {
        demoSessionId: "visitor-9",
        brief: "Hang forever",
        apiKey: API_KEY,
      },
      {
        fetch: fetchMock as unknown as typeof fetch,
        api,
        maxDurationMs: 20,
      },
    );

    expect(result.hitTimeout).toBe(true);
    expect(result.toolCallCount).toBe(0);
    expect(result.staged).toBe(false);
    expect(result.pushSkippedReason).toMatch(/timed out/i);
  });

  it("never puts the key into a thrown Hedra error", async () => {
    const { api } = fakeApi();
    const fetchMock = vi.fn(async () =>
      jsonResponse(401, {
        error: {
          code: "UNAUTHORIZED",
          message: `Invalid key ${API_KEY} (id hedra_key_id, secret super_secret_value)`,
        },
      }),
    );

    let caught: Error | undefined;
    try {
      await runHedraAgent(
        {
          demoSessionId: "visitor-9",
          brief: "Launch campaign",
          apiKey: API_KEY,
        },
        { fetch: fetchMock as unknown as typeof fetch, api },
      );
    } catch (error) {
      caught = error as Error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught?.message).toMatch(/401/);
    expect(caught?.message).not.toContain(API_KEY);
    expect(caught?.message).not.toContain("hedra_key_id");
    expect(caught?.message).not.toContain("super_secret_value");
  });
});

describe("runHedraAgent (no key, deterministic scripted agent)", () => {
  it("runs the scripted agent, labels it Scripted agent, and stages 3 steps without fetch", async () => {
    const { api, calls } = fakeApi();
    const fetchMock = vi.fn();

    const result = await runHedraAgent(
      {
        demoSessionId: "visitor-9",
        brief: "Launch a Hedra promo campaign",
      },
      { fetch: fetchMock as unknown as typeof fetch, api },
    );

    expect(fetchMock).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      mode: "scripted",
      label: HEDRA_SCRIPTED_LABEL,
      agentLabel: HEDRA_SCRIPTED_LABEL,
      model: null,
      staged: true,
      stagedSteps: 3,
      toolCallCount: 3,
      executedSteps: 0,
      changeSetId: "cs_hedra_1",
      planHash: "hedra_plan_hash",
    });
    expect(result.label).toBe("Scripted agent");
    expect(result.steps.map((step) => step.action)).toEqual([
      "hedra.video.generate",
      "hedra.image.generate",
      "hedra.audio.generate",
    ]);
    for (const step of result.steps) {
      expect(step.status).toBe("STAGED");
      expect(step.staged).toBe(true);
      expect(step.args.prompt).toBe("Launch a Hedra promo campaign");
    }
    expect(calls.filter((call) => call.fn === "stageStep")).toHaveLength(3);
    expect(calls[0]?.args.title).toContain("Scripted agent");
  });

  it("writes a prompt for each job of the demo campaign", async () => {
    const { api } = fakeApi();

    const result = await runHedraAgent(
      { demoSessionId: "visitor-9", brief: HEDRA_DEMO_BRIEF },
      { api },
    );

    const prompts = result.steps.map((step) => step.args.prompt);
    expect(new Set(prompts).size).toBe(3);
    expect(result.steps[0]?.args.quality).toBe("standard");
  });

  it("plans a cheaper video from the wallet as production has it now", async () => {
    const { api, calls } = fakeApi();
    api.readProduction = async () => [
      {
        connector: "hedra",
        resourceType: "wallet",
        resourceId: "hedra_wallet",
        fields: { "wallet.balanceUsd": 1.5 },
      },
    ];

    const result = await runHedraAgent(
      { demoSessionId: "visitor-9", brief: HEDRA_DEMO_BRIEF },
      { api },
    );

    expect(result.steps[0]?.args.quality).toBe("fast");
    expect(
      calls.find((call) => call.fn === "saveReadSnapshot")?.args.record,
    ).toEqual({ wallet: { balanceUsd: 1.5 } });
  });

  it("saves the simulated wallet read snapshot without a key", async () => {
    const { api, calls } = fakeApi();

    await runHedraAgent(
      {
        demoSessionId: "visitor-9",
        brief: "Launch a Hedra promo campaign",
      },
      { api },
    );

    const snapshots = calls.filter(
      (call) => call.fn === "saveReadSnapshot",
    );
    expect(snapshots).toHaveLength(1);
    expect(snapshots[0]?.args).toMatchObject({
      changeSetId: "cs_hedra_1",
      connector: HEDRA_SIMULATED_WALLET.connector,
      resourceType: HEDRA_SIMULATED_WALLET.resourceType,
      resourceId: HEDRA_SIMULATED_WALLET.resourceId,
      watchedFields: [...HEDRA_SIMULATED_WALLET.watchedFields],
      record: {
        wallet: { balanceUsd: HEDRA_SIMULATED_WALLET.balanceUsd },
      },
      demoSessionId: "visitor-9",
    });
  });

  it("returns the planned steps in memory when Convex is not configured", async () => {
    const result = await runHedraAgent(
      {
        demoSessionId: "visitor-9",
        brief: "Launch campaign",
      },
      { env: {} },
    );

    expect(result.mode).toBe("scripted");
    expect(result.label).toBe("Scripted agent");
    expect(result.staged).toBe(false);
    expect(result.stagedSteps).toBe(0);
    expect(result.steps).toHaveLength(3);
    expect(result.executedSteps).toBe(0);
    expect(result.pushSkippedReason).toMatch(/CONVEX_URL/);
  });
});
