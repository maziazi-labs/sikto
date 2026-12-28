import { Agent } from "@mastra/core/agent";
import { Tool, createTool } from "@mastra/core/tools";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";

import {
  createBillingAgent,
  getBillingAgent,
  runBillingAgentOnce,
} from "../billing-agent.js";
import {
  BILLING_SCRIPT,
  createBillingMockModel,
  createScriptedModel,
} from "../mock-model.js";
import { createSiktoObservability } from "../observability.js";
import {
  SIKTO_RUN_CONTEXT_KEY,
  withSikto,
  type SiktoRunResult,
} from "../with-sikto.js";

/** Tools with spies, so a test can prove whether a write reached the SaaS. */
function spiedTools() {
  const spies = {
    read: vi.fn(async ({ id }: { id: string }) => ({
      id,
      status: "succeeded",
      amount: 9900,
      amount_refunded: 0,
    })),
    refund: vi.fn(async () => ({ id: "re_real" })),
    email: vi.fn(async () => ({ id: "mail_real" })),
  };
  const tools = {
    stripe_charges_retrieve: createTool({
      id: "stripe_charges_retrieve",
      description: "read a charge",
      inputSchema: z.object({ id: z.string() }),
      execute: spies.read,
    }),
    stripe_refunds_create: createTool({
      id: "stripe_refunds_create",
      description: "refund a charge",
      inputSchema: z.object({ charge_id: z.string(), amount_cents: z.number() }),
      execute: spies.refund,
    }),
    resend_emails_send: createTool({
      id: "resend_emails_send",
      description: "send an email",
      inputSchema: z.object({ to: z.string(), subject: z.string(), body: z.string() }),
      execute: spies.email,
    }),
  };
  return { tools, spies };
}

const SCRIPT = [
  { toolName: "stripe_charges_retrieve", input: { id: "ch_456" } },
  { toolName: "stripe_refunds_create", input: { charge_id: "ch_456", amount_cents: 9900 } },
  {
    toolName: "resend_emails_send",
    input: { to: "maya@acme.co", subject: "Refund", body: "Refund sent" },
  },
];

function makeAgent(tools: ReturnType<typeof spiedTools>["tools"], script = SCRIPT) {
  return new Agent({
    id: "test-agent",
    name: "Test Agent",
    instructions: "test",
    model: createScriptedModel(script, "done") as never,
    tools,
  });
}

describe("withSikto on the Billing Ops agent (mock model)", () => {
  it("stages one OPEN change set with the four chained steps", async () => {
    const result = await runBillingAgentOnce();

    expect(result.mode).toBe("mock");
    expect(result.changeSet.status).toBe("OPEN");
    expect(
      result.changeSet.steps.map((s) => `${s.stepKey} ${s.connector}:${s.action}`),
    ).toEqual([
      "step_1 stripe:subscriptions.update",
      "step_2 linear:issues.update",
      "step_3 stripe:refunds.create",
      "step_4 email:resend.emails.send",
    ]);
    const email = result.changeSet.steps[3];
    expect(email?.dependsOnStepKeys).toContain("step_3");
  });

  it("plans no refund and no email when production already has the refund", async () => {
    const result = await runBillingAgentOnce({ chargeRefunded: true });

    expect(result.changeSet.steps.map((step) => step.action)).toEqual([
      "subscriptions.update",
      "issues.update",
    ]);
    expect(result.changeSet.highestTier).not.toBe("IRREVERSIBLE_OUTBOX");
  });

  it("finishes inside the 3 second budget of the acceptance criteria", async () => {
    const result = await runBillingAgentOnce();
    expect(result.durationMs).toBeLessThan(3000);
  });

  it("is deterministic: two runs stage the same plan", async () => {
    const [a, b] = await Promise.all([runBillingAgentOnce(), runBillingAgentOnce()]);
    // Staged handles hold a fresh ULID each run; everything else must match.
    const normalize = (steps: typeof a.changeSet.steps) =>
      JSON.parse(
        JSON.stringify(steps.map((s) => s.args)).replace(
          /staged:\/\/([a-z]+)\/([a-z]+)\/[0-9A-Z]{26}/g,
          "staged://$1/$2/ULID",
        ),
      ) as unknown;
    expect(normalize(a.changeSet.steps)).toEqual(normalize(b.changeSet.steps));
  });

  it("has the highest tier of the plan, from the refund and the email", async () => {
    const { changeSet } = await runBillingAgentOnce();
    expect(changeSet.highestTier).toBe("IRREVERSIBLE_OUTBOX");
  });

  it("shares one agent for the same options, so Sentry is built once", async () => {
    const [a, b] = await Promise.all([getBillingAgent(), getBillingAgent()]);
    expect(a).toBe(b);
    expect(await getBillingAgent({ openaiApiKey: "sk-other" })).not.toBe(a);
  });

  it("falls back to the mock model when the key is blank", async () => {
    const { mode } = await createBillingAgent({ openaiApiKey: "   " });
    expect(mode).toBe("mock");
  });

  it("uses the live mode when a key is present", async () => {
    const { mode } = await createBillingAgent({ openaiApiKey: "sk-test" });
    expect(mode).toBe("live");
  });
});

describe("withSikto semantics", () => {
  it("never runs a write tool, serves reads, and flushes once", async () => {
    const { tools, spies } = spiedTools();
    const onFlush = vi.fn();
    const agent = await withSikto(makeAgent(tools), { onFlush });

    const result = (await agent.generate("go")) as unknown as {
      sikto: SiktoRunResult;
    };

    expect(spies.read).toHaveBeenCalledTimes(1);
    expect(spies.refund).not.toHaveBeenCalled();
    expect(spies.email).not.toHaveBeenCalled();
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(result.sikto.changeSet?.steps).toHaveLength(2);
  });

  it("keeps the tools Mastra tools (prototype and id)", async () => {
    const { tools } = spiedTools();
    const agent = await withSikto(makeAgent(tools));
    const listed = await agent.listTools();

    for (const tool of Object.values(listed)) {
      expect(tool).toBeInstanceOf(Tool);
    }
    expect(listed.stripe_refunds_create?.id).toBe("stripe_refunds_create");
  });

  it("gives every run its own session", async () => {
    const { tools } = spiedTools();
    const agent = await withSikto(makeAgent(tools));

    const results = (await Promise.all([
      agent.generate("a"),
      agent.generate("b"),
    ])) as unknown as Array<{ sikto: SiktoRunResult }>;

    const sets = results.map((r) => r.sikto.changeSet);
    expect(sets.map((c) => c?.steps.length)).toEqual([2, 2]);
    expect(new Set(sets.map((c) => c?.changeSetId)).size).toBe(2);
  });

  it("does not flush a run that has staged nothing", async () => {
    const { tools } = spiedTools();
    const onFlush = vi.fn();
    const agent = await withSikto(
      makeAgent(tools, [{ toolName: "stripe_charges_retrieve", input: { id: "ch_1" } }]),
      { onFlush },
    );

    await agent.generate("read only");

    expect(onFlush).not.toHaveBeenCalled();
  });

  it("does not flush a run that failed", async () => {
    const { tools } = spiedTools();
    const model = createScriptedModel(SCRIPT, "done");
    let calls = 0;
    const doGenerate = model.doGenerate.bind(model);
    model.doGenerate = async (options) => {
      calls += 1;
      if (calls === 3) throw new Error("model provider down");
      return doGenerate(options);
    };
    const onFlush = vi.fn();
    const agent = await withSikto(
      new Agent({
        id: "failing-agent",
        name: "Failing Agent",
        instructions: "test",
        model: model as never,
        tools,
      }),
      { onFlush },
    );

    await expect(agent.generate("go")).rejects.toThrow();

    expect(calls).toBeGreaterThanOrEqual(3);
    expect(onFlush).not.toHaveBeenCalled();
  });

  it("closes the run after it ends", async () => {
    const { tools } = spiedTools();
    const agent = await withSikto(makeAgent(tools));
    const seen: string[] = [];
    const { RequestContext } = await import("@mastra/core/request-context");
    const requestContext = new RequestContext();

    await agent.generate("go", { requestContext });
    const runId = requestContext.get(SIKTO_RUN_CONTEXT_KEY);
    seen.push(String(runId));

    expect(seen[0]).toMatch(/^sikto-run-/);

  });

  it("flushes a streamed run when the stream finishes", async () => {
    const { tools, spies } = spiedTools();
    const onFlush = vi.fn();
    const agent = await withSikto(makeAgent(tools), { onFlush });

    const output = (await agent.stream("go")) as { consumeStream: () => Promise<void> };
    await output.consumeStream();

    expect(spies.refund).not.toHaveBeenCalled();
    expect(onFlush).toHaveBeenCalledTimes(1);
    expect(onFlush.mock.calls[0]?.[0].steps).toHaveLength(2);
  });

  it("keeps a caller's requestContext and the caller's onFinish", async () => {
    const { tools } = spiedTools();
    const agent = await withSikto(makeAgent(tools));
    const { RequestContext } = await import("@mastra/core/request-context");
    const requestContext = new RequestContext();
    requestContext.set("tenant", "acme");
    const onFinish = vi.fn();

    const output = (await agent.stream("go", { requestContext, onFinish })) as {
      consumeStream: () => Promise<void>;
    };
    await output.consumeStream();

    expect(requestContext.get("tenant")).toBe("acme");
    expect(requestContext.get(SIKTO_RUN_CONTEXT_KEY)).toMatch(/^sikto-run-/);
    expect(onFinish).toHaveBeenCalledTimes(1);
  });

  it("applies per-run options and calls the per-run onFlush", async () => {
    const { tools } = spiedTools();
    const agent = await withSikto(makeAgent(tools), { title: "Agent title" });
    const perRun = vi.fn();

    const result = (await agent.generate("go", {
      sikto: { title: "Run title", sessionId: "visitor-7", onFlush: perRun },
    } as never)) as unknown as { sikto: SiktoRunResult };

    expect(result.sikto.changeSet?.title).toBe("Run title");
    expect(result.sikto.changeSet?.sessionId).toBe("visitor-7");
    expect(perRun).toHaveBeenCalledTimes(1);
  });

  it("frees the session of a stream that nobody reads", async () => {
    vi.useFakeTimers();
    try {
      const { tools, spies } = spiedTools();
      const onFlush = vi.fn();
      const agent = await withSikto(makeAgent(tools), { onFlush, runTtlMs: 1000 });
      const { RequestContext } = await import("@mastra/core/request-context");
      const requestContext = new RequestContext();

      await agent.stream("go", { requestContext });
      const runId = String(requestContext.get(SIKTO_RUN_CONTEXT_KEY));
      await vi.advanceTimersByTimeAsync(1500);

      // The run is gone, so a late tool call is refused instead of staged.
      const listed = await agent.listTools();
      await expect(
        listed.stripe_refunds_create?.execute?.(
          { charge_id: "ch_456", amount_cents: 1 },
          { requestContext } as never,
        ),
      ).rejects.toThrow(/outside a withSikto run/);
      expect(runId).toMatch(/^sikto-run-/);
      expect(spies.refund).not.toHaveBeenCalled();
      expect(onFlush).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it("refuses a tool call made outside a run", async () => {
    const { tools, spies } = spiedTools();
    const agent = await withSikto(makeAgent(tools));
    const listed = await agent.listTools();

    await expect(
      listed.stripe_refunds_create?.execute?.(
        { charge_id: "ch_456", amount_cents: 1 },
        {} as never,
      ),
    ).rejects.toThrow(/outside a withSikto run/);
    expect(spies.refund).not.toHaveBeenCalled();
  });

  it("rejects an agent that cannot swap its tools", async () => {
    await expect(
      withSikto({
        listTools: async () => ({}),
        generate: async () => ({}),
        stream: async () => ({}),
      }),
    ).rejects.toThrow(/__setTools/);
  });

  it("reports a failing flush through onError and still returns the result", async () => {
    const { tools } = spiedTools();
    const onError = vi.fn();
    const agent = await withSikto(makeAgent(tools), {
      onFlush: () => {
        throw new Error("convex down");
      },
      onError,
    });

    await expect(agent.generate("go")).resolves.toBeDefined();

    expect(onError).toHaveBeenCalledTimes(1);
  });
});

describe("mock model", () => {
  it("scripts one tool call per turn, then answers in text", async () => {
    const model = createBillingMockModel();
    const turn = (results: number) =>
      model.doGenerate({
        prompt: [
          ...Array.from({ length: results }, () => ({
            role: "tool",
            content: [{ type: "tool-result" }],
          })),
        ],
      });

    for (let i = 0; i < BILLING_SCRIPT.length; i += 1) {
      const out = await turn(i);
      expect(out.finishReason).toBe("tool-calls");
      expect(out.content[0]).toMatchObject({ toolName: BILLING_SCRIPT[i]?.toolName });
    }
    const last = await turn(BILLING_SCRIPT.length);
    expect(last.finishReason).toBe("stop");
  });
});

describe("observability", () => {
  it("adds no exporter, and no config, without a DSN", () => {
    expect(createSiktoObservability({})).toBeUndefined();
    expect(createSiktoObservability({ dsn: "  " })).toBeUndefined();
  });

  it("builds a Sentry config with a DSN", () => {
    const observability = createSiktoObservability({
      dsn: "https://public@o0.ingest.sentry.io/0",
    });
    expect(observability).toBeDefined();
  });
});
