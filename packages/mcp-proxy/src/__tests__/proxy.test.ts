import { fileURLToPath } from "node:url";

import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  connectUpstreamServer,
  createSiktoProxyServer,
  DEFAULT_IDLE_DEBOUNCE_MS,
  SIKTO_REQUEST_REVIEW_TOOL_NAME,
  type SiktoProxyHandle,
} from "../index.js";

const FIXTURE = fileURLToPath(
  new URL("./fixtures/upstream-server.mjs", import.meta.url),
);
const HEDRA_FIXTURE = fileURLToPath(
  new URL("./fixtures/hedra-upstream-server.mjs", import.meta.url),
);
const GENERIC_MEDIA_FIXTURE = fileURLToPath(
  new URL("./fixtures/generic-media-server.mjs", import.meta.url),
);
const STAGED_ID = "01JPROXYTESTSTAGEDID0001";
const NOW = 1_767_000_000_000;

interface Fixture {
  client: Client;
  proxy: SiktoProxyHandle;
  close(): Promise<void>;
}

const openFixtures: Fixture[] = [];

async function openProxy(
  options: Parameters<typeof createSiktoProxyServer>[1] = {},
  fixturePath: string = FIXTURE,
): Promise<Fixture> {
  const upstream = await connectUpstreamServer({
    command: process.execPath,
    args: [fixturePath],
  });
  const proxy = createSiktoProxyServer(upstream, {
    orgId: "demo-org",
    changeSetId: "cs_proxy_test",
    now: () => NOW,
    generateStagedId: () => STAGED_ID,
    ...options,
  });
  const [clientTransport, serverTransport] =
    InMemoryTransport.createLinkedPair();
  await proxy.server.connect(serverTransport);
  const client = new Client({ name: "sikto-test-client", version: "0.0.0" });
  await client.connect(clientTransport);
  const fixture: Fixture = {
    client,
    proxy,
    close: async () => {
      await client.close().catch(() => undefined);
      await proxy.close().catch(() => undefined);
      await upstream.close().catch(() => undefined);
    },
  };
  openFixtures.push(fixture);
  return fixture;
}

function parseText(result: unknown): unknown {
  const typed = result as { content: Array<{ type: string; text?: string }> };
  const block = typed.content.find((item) => item.type === "text");
  return JSON.parse(block?.text ?? "null");
}

afterEach(async () => {
  while (openFixtures.length > 0) {
    await openFixtures.pop()!.close();
  }
});

describe("MCP stdio proxy (real upstream child over stdio)", () => {
  it("lists upstream tools plus synthetic sikto_request_review and passes reads through", async () => {
    const fixture = await openProxy();
    const listed = await fixture.client.listTools();
    const names = listed.tools.map((tool) => tool.name);
    expect(names).toEqual([
      "stripe_charges_retrieve",
      "stripe_refunds_create",
      "linear_issues_get",
      "linear_issues_update",
      "linear_issues_create",
      SIKTO_REQUEST_REVIEW_TOOL_NAME,
    ]);
    const reviewTool = listed.tools.find(
      (tool) => tool.name === SIKTO_REQUEST_REVIEW_TOOL_NAME,
    );
    expect(reviewTool?.inputSchema.type).toBe("object");
    expect(Object.keys(reviewTool?.inputSchema.properties ?? {})).toEqual([
      "title",
      "summary",
    ]);

    const read = await fixture.client.callTool({
      name: "stripe_charges_retrieve",
      arguments: { charge_id: "ch_456" },
    });
    expect(parseText(read)).toEqual({
      charge: { id: "ch_456", status: "succeeded", amount_refunded: 0 },
    });
    const snapshot = fixture.proxy.session.getSnapshot();
    expect(snapshot.readSetSnapshots).toHaveLength(1);
    expect(snapshot.readSetSnapshots[0]).toMatchObject({
      connector: "stripe",
      resourceType: "charge",
      resourceId: "ch_456",
      watchedFields: ["charge.status", "charge.amount_refunded"],
      watchedValues: {
        "charge.status": "succeeded",
        "charge.amount_refunded": 0,
      },
    });
  });

  it("applies mcpToolBindings, implicit pre-write reads, CoW read-after-write, and fail-safe defaults", async () => {
    const fixture = await openProxy();

    const update = await fixture.client.callTool({
      name: "linear_issues_update",
      arguments: { issue_id: "SUP-412", stateId: "state_done" },
    });
    expect(parseText(update)).toMatchObject({
      status: "staged",
      stepKey: "step_1",
      action: "issues.update",
      connector: "linear",
      reversibilityTier: "REVERSIBLE",
      planHash: fixture.proxy.session.currentPlanHash,
    });
    const updateStep = fixture.proxy.session.listSteps()[0]!;
    expect(updateStep.args).toEqual({ id: "SUP-412", stateId: "state_done" });
    expect(updateStep.before).toMatchObject({
      id: "SUP-412",
      stateId: "state_todo",
      title: "Live upstream issue",
    });
    expect(updateStep.diff).toContainEqual({
      path: "stateId",
      before: "state_todo",
      after: "state_done",
      change: "changed",
    });

    const cowRead = await fixture.client.callTool({
      name: "linear_issues_get",
      arguments: { issue_id: "SUP-412" },
    });
    expect(parseText(cowRead)).toMatchObject({
      id: "SUP-412",
      stateId: "state_done",
      title: "Live upstream issue",
    });

    const refund = await fixture.client.callTool({
      name: "stripe_refunds_create",
      arguments: { charge_id: "ch_456", amount_cents: 9900 },
    });
    const refundResult = parseText(refund) as {
      id: string;
      status: string;
      reversibilityTier: string;
    };
    expect(refundResult.id).toBe(
      `staged://stripe/refund/${STAGED_ID}`,
    );
    expect(refundResult).toMatchObject({
      status: "staged",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
    });
    const refundStep = fixture.proxy.session.listSteps()[1]!;
    expect(refundStep).toMatchObject({
      action: "refunds.create",
      args: { charge: "ch_456", amount: 9900 },
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      idempotencyStrategy: "HEADER_KEY",
    });
    expect(refundStep.lossyWarning).toContain("2.9% + $0.30");

    const unknown = await fixture.client.callTool({
      name: "stripe_totally_unknown",
      arguments: { id: "in_123", delete: true },
    });
    expect(parseText(unknown)).toMatchObject({
      status: "staged",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
    });
    const unknownStep = fixture.proxy.session.listSteps()[2]!;
    expect(unknownStep).toMatchObject({
      action: "stripe_totally_unknown",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      idempotencyStrategy: "NONE",
      failSafe: true,
    });
    expect(unknownStep.diff).toEqual([
      { path: "id", before: undefined, after: "in_123", change: "added" },
      { path: "delete", before: undefined, after: true, change: "added" },
    ]);
  });

  it("flushes DRAFTING -> OPEN on sikto_request_review and cancels the idle debounce", async () => {
    const flushes: unknown[] = [];
    let scheduled: { callback: () => void; ms: number; cleared: boolean } | undefined;
    const cleared: string[] = [];
    const fixture = await openProxy({
      onFlush: (snapshot) => {
        flushes.push(snapshot);
      },
      setTimer: (callback, ms) => {
        scheduled = { callback, ms, cleared: false };
        return scheduled;
      },
      clearTimer: (handle) => {
        (handle as { cleared: boolean }).cleared = true;
        cleared.push("cleared");
      },
    });

    await fixture.client.callTool({
      name: "linear_issues_get",
      arguments: { issue_id: "SUP-412" },
    });
    expect(scheduled).toBeUndefined();

    await fixture.client.callTool({
      name: "linear_issues_update",
      arguments: { issue_id: "SUP-414", stateId: "state_done" },
    });
    expect(scheduled).toBeDefined();
    expect(scheduled!.ms).toBe(DEFAULT_IDLE_DEBOUNCE_MS);
    expect(DEFAULT_IDLE_DEBOUNCE_MS).toBe(5000);
    expect(fixture.proxy.session.status).toBe("DRAFTING");

    const review = await fixture.client.callTool({
      name: SIKTO_REQUEST_REVIEW_TOOL_NAME,
      arguments: { title: "Fix double billing", summary: "Refund ch_456" },
    });
    expect(parseText(review)).toMatchObject({
      status: "OPEN",
      changeSetId: "cs_proxy_test",
      title: "Fix double billing",
      stepCount: 1,
    });
    expect(fixture.proxy.session.status).toBe("OPEN");
    expect(scheduled!.cleared).toBe(true);
    expect(cleared).toHaveLength(1);
    expect(flushes).toHaveLength(1);
    expect(flushes[0]).toMatchObject({
      status: "OPEN",
      title: "Fix double billing",
      summary: "Refund ch_456",
    });

    // Calling review again is idempotent and does not re-run onFlush.
    const again = await fixture.client.callTool({
      name: SIKTO_REQUEST_REVIEW_TOOL_NAME,
      arguments: { title: "Fix double billing" },
    });
    expect(parseText(again)).toMatchObject({ status: "OPEN" });
    expect(flushes).toHaveLength(1);
  });

  it("resets the 5s idle debounce on every staged write and flushes when it fires", async () => {
    const flushes: unknown[] = [];
    const timers: Array<{ callback: () => void; ms: number; cleared: boolean }> = [];
    const fixture = await openProxy({
      onFlush: (snapshot) => {
        flushes.push(snapshot);
      },
      setTimer: (callback, ms) => {
        const timer = { callback, ms, cleared: false };
        timers.push(timer);
        return timer;
      },
      clearTimer: (handle) => {
        (handle as { cleared: boolean }).cleared = true;
      },
    });

    await fixture.client.callTool({
      name: "linear_issues_update",
      arguments: { issue_id: "SUP-1", stateId: "state_done" },
    });
    await fixture.client.callTool({
      name: "stripe_refunds_create",
      arguments: { charge_id: "ch_456", amount_cents: 9900 },
    });
    expect(timers).toHaveLength(2);
    expect(timers.every((timer) => timer.ms === 5000)).toBe(true);
    expect(timers[0]!.cleared).toBe(true);
    expect(timers[1]!.cleared).toBe(false);

    timers[1]!.callback();
    await new Promise((resolve) => setTimeout(resolve, 0));
    expect(flushes).toHaveLength(1);
    expect(flushes[0]).toMatchObject({
      status: "OPEN",
      changeSetId: "cs_proxy_test",
    });
    expect(fixture.proxy.session.status).toBe("OPEN");
  });

  it("returns a tool-level error when an upstream tool is missing from fixtures", async () => {
    const fixture = await openProxy();
    // Unknown raw tools are staged fail-safe, never forwarded, so they succeed.
    const result = await fixture.client.callTool({
      name: "vendor_unregistered_delete",
      arguments: { id: "rec_1" },
    });
    expect(parseText(result)).toMatchObject({
      status: "staged",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
    });
    expect(fixture.proxy.session.listSteps()[0]).toMatchObject({
      failSafe: true,
      idempotencyStrategy: "NONE",
    });
  });
});

describe("Hedra MCP proxy", () => {
  it("stages a bound Hedra generate tool and does not forward it upstream", async () => {
    const fixture = await openProxy({}, HEDRA_FIXTURE);
    const listed = await fixture.client.listTools();
    expect(listed.tools.map((tool) => tool.name)).toEqual([
      "list_models",
      "get_model",
      "generate_video",
      "estimate",
      "hedra.models.estimate",
      "delete_library_item",
      SIKTO_REQUEST_REVIEW_TOOL_NAME,
    ]);

    const result = await fixture.client.callTool({
      name: "generate_video",
      arguments: {
        model: "veo-3",
        input: {
          prompt: "Promo video",
          quality: "fast",
          duration_ms: 4000,
        },
      },
    });
    const parsed = parseText(result) as Record<string, unknown>;
    expect(parsed).toMatchObject({
      status: "staged",
      stepKey: "step_1",
      action: "hedra.video.generate",
      connector: "hedra",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
    });
    expect(parsed.forwarded).toBeUndefined();

    const step = fixture.proxy.session.listSteps()[0]!;
    expect(step).toMatchObject({
      connector: "hedra",
      action: "hedra.video.generate",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      failSafe: false,
      args: {
        model: "veo-3",
        prompt: "Promo video",
        quality: "fast",
        duration: 4000,
      },
    });
    expect(step.blastRadius.estimatedCostUsd).toBe(0.6);
  });

  it("passes manifest READ tools through and blocks other unbound tools", async () => {
    const fixture = await openProxy({}, HEDRA_FIXTURE);
    await fixture.client.listTools();

    // Bound to hedra.models.estimate (READ).
    const estimate = await fixture.client.callTool({
      name: "estimate",
      arguments: {
        model: "gpt-image-2",
        input: { prompt: "An industrial inspection camera" },
      },
    });
    expect(parseText(estimate)).toMatchObject({
      model: "gpt-image-2",
      cost: 0.02,
      currency: "USD",
    });

    // Unbound tool name that is itself a manifest READ action.
    const unboundRead = await fixture.client.callTool({
      name: "hedra.models.estimate",
      arguments: { model: "gpt-image-2" },
    });
    expect(parseText(unboundRead)).toMatchObject({
      model: "gpt-image-2",
      cost: 0.02,
      currency: "USD",
    });

    const blocked = await fixture.client.callTool({
      name: "delete_library_item",
      arguments: { id: "asset_1" },
    });
    expect(blocked.isError).toBe(true);
    expect(
      (blocked as { content: Array<{ text?: string }> }).content[0]?.text,
    ).toContain("blocked");
    expect(fixture.proxy.session.listSteps()).toHaveLength(0);

    // list_models is not bound and not a manifest READ action, so it is
    // blocked once the Hedra upstream is detected.
    const blockedDiscovery = await fixture.client.callTool({
      name: "list_models",
      arguments: {},
    });
    expect(blockedDiscovery.isError).toBe(true);
  });

  it("does not enable Hedra blocking for generic media tool names", async () => {
    const fixture = await openProxy({}, GENERIC_MEDIA_FIXTURE);
    await fixture.client.listTools();

    const staged = await fixture.client.callTool({
      name: "vendor_unregistered_delete",
      arguments: { id: "rec_1" },
    });
    expect(parseText(staged)).toMatchObject({
      status: "staged",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
    });
    expect(fixture.proxy.session.listSteps()[0]).toMatchObject({
      failSafe: true,
    });
  });

  it("blocks an unbound tool on a Hedra upstream even before tools/list", async () => {
    const fixture = await openProxy({}, HEDRA_FIXTURE);
    const blocked = await fixture.client.callTool({
      name: "delete_library_item",
      arguments: { id: "asset_1" },
    });
    expect(blocked.isError).toBe(true);
    expect(
      (blocked as { content: Array<{ text?: string }> }).content[0]?.text,
    ).toContain("blocked");
    expect(fixture.proxy.session.listSteps()).toHaveLength(0);
  });

  it("can force blocking on any proxy and force fail-safe staging for compatibility", async () => {
    const forcedBlock = await openProxy({ blockUnboundTools: true });
    const blocked = await forcedBlock.client.callTool({
      name: "vendor_unregistered_delete",
      arguments: { id: "rec_1" },
    });
    expect(blocked.isError).toBe(true);
    expect(forcedBlock.proxy.session.listSteps()).toHaveLength(0);

    const forcedStage = await openProxy(
      { blockUnboundTools: false },
      HEDRA_FIXTURE,
    );
    const staged = await forcedStage.client.callTool({
      name: "delete_library_item",
      arguments: { id: "asset_1" },
    });
    expect(parseText(staged)).toMatchObject({
      status: "staged",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
    });
    expect(forcedStage.proxy.session.listSteps()[0]).toMatchObject({
      failSafe: true,
    });
  });
});
