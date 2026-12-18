import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { createSiktoSession } from "@sikto/sdk";
import { DOUBLE_BILLING_REFUND_HANDLE } from "@sikto/registry";
import { afterEach, describe, expect, it } from "vitest";

import { DEMO_CHANGE_SET_ID } from "../demo.js";
import {
  ensureLocalServer,
  probeLocalServer,
  startLocalServer,
  type LocalServerHandle,
} from "../server.js";
import { LocalStorageDriver } from "../storage.js";
import { LocalHttpSseTransport } from "../ui/transport.js";

const NOW = 1_767_000_000_000;
const handles: LocalServerHandle[] = [];

afterEach(async () => {
  while (handles.length > 0) {
    await handles.pop()!.close();
  }
});

async function boot(
  options: Partial<Parameters<typeof startLocalServer>[0]> = {},
): Promise<{ handle: LocalServerHandle; driver: LocalStorageDriver }> {
  const driver = new LocalStorageDriver({ now: () => NOW });
  const handle = await startLocalServer({
    driver,
    port: 0,
    uiDir: false,
    ...options,
  });
  handles.push(handle);
  return { handle, driver };
}

async function json<T = unknown>(
  response: Response,
): Promise<{ status: number; body: T }> {
  return { status: response.status, body: (await response.json()) as T };
}

describe("local HTTP + SSE server (:4321)", () => {
  it("serves /health, changeset list/bundle, and the inline fallback SPA", async () => {
    const { handle, driver } = await boot();
    const { seedDoubleBillingDemo } = await import("../demo.js");
    await seedDoubleBillingDemo(driver);

    const health = await json<{ ok: boolean; service: string; protocol: number }>(
      await fetch(`${handle.url}/health`),
    );
    expect(health.status).toBe(200);
    expect(health.body).toMatchObject({
      ok: true,
      service: "sikto-local",
      protocol: 1,
    });

    const list = await json<Array<{ changeSetId: string; stepCount: number }>>(
      await fetch(`${handle.url}/api/changesets`),
    );
    expect(list.status).toBe(200);
    expect(list.body).toHaveLength(1);
    expect(list.body[0]).toMatchObject({
      changeSetId: DEMO_CHANGE_SET_ID,
      stepCount: 4,
    });

    const filtered = await json<unknown[]>(
      await fetch(`${handle.url}/api/changesets?status=MERGED`),
    );
    expect(filtered.body).toEqual([]);
    expect(
      (await fetch(`${handle.url}/api/changesets?status=BOGUS`)).status,
    ).toBe(400);

    const bundle = await json<{
      changeSet: { changeSetId: string; status: string };
      steps: Array<{ stepKey: string }>;
      diff: unknown[];
      conflicts: unknown[];
    }>(await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}`));
    expect(bundle.status).toBe(200);
    expect(bundle.body.changeSet).toMatchObject({
      changeSetId: DEMO_CHANGE_SET_ID,
      status: "OPEN",
    });
    expect(bundle.body.steps).toHaveLength(4);
    expect(bundle.body.diff).toHaveLength(7);
    expect(bundle.body.conflicts).toEqual([]);

    const htmlResponse = await fetch(`${handle.url}/`);
    expect(htmlResponse.status).toBe(200);
    expect(htmlResponse.headers.get("content-type")).toContain("text/html");
    const html = await htmlResponse.text();
    expect(html).toContain("Double-Billing Incident");
    expect(html).toContain("/api/changesets");
    expect(html).toContain("sikto_request_review");
    expect(html).toContain("/api/demo/toggle-drift");

    const missingApi = await json<{ error: string }>(
      await fetch(`${handle.url}/api/nope`),
    );
    expect(missingApi.status).toBe(404);
    expect(missingApi.body.error).toContain("No API route");
  });

  it("serves a static @sikto/ui SPA directory with SPA fallback and blocks traversal", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sikto-ui-"));
    const uiDir = path.join(dir, "ui");
    await fs.mkdir(path.join(uiDir, "assets"), { recursive: true });
    await fs.writeFile(
      path.join(uiDir, "index.html"),
      "<!doctype html><title>Static Sikto UI</title><div id=root>STATIC</div>",
      "utf8",
    );
    await fs.writeFile(
      path.join(uiDir, "assets", "app.js"),
      "console.log('static asset');",
      "utf8",
    );
    await fs.writeFile(path.join(dir, "secret.txt"), "TOP-SECRET", "utf8");
    try {
      const { handle } = await boot({ uiDir });
      const index = await fetch(`${handle.url}/`);
      expect(index.status).toBe(200);
      expect(await index.text()).toContain("STATIC");

      const asset = await fetch(`${handle.url}/assets/app.js`);
      expect(asset.status).toBe(200);
      expect(asset.headers.get("content-type")).toContain("text/javascript");
      expect(await asset.text()).toContain("static asset");

      const spaRoute = await fetch(`${handle.url}/inbox/cs_double_billing_demo`);
      expect(spaRoute.status).toBe(200);
      expect(await spaRoute.text()).toContain("STATIC");

      const missingAsset = await fetch(`${handle.url}/assets/missing.js`);
      expect(missingAsset.status).toBe(404);

      const traversal = await fetch(`${handle.url}/..%2fsecret.txt`);
      expect(traversal.status).toBe(403);
      expect(await traversal.text()).not.toContain("TOP-SECRET");
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("patches inline step args with planHash bump and enforces omission rules", async () => {
    const { handle, driver } = await boot();
    const { seedDoubleBillingDemo } = await import("../demo.js");
    await seedDoubleBillingDemo(driver);

    const before = await json<{ changeSet: { planHash: string; revision: number } }>(
      await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}`),
    );

    const patched = await json<{ revision: number; planHash: string }>(
      await fetch(
        `${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/steps/step_4`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({
            args: {
              to: "maya@acme.co",
              subject: "Refund confirmation — $99.00",
              body: "Fixed typo: refund of {{step_3.id}} is coming.",
            },
            actorId: "reviewer_web",
          }),
        },
      ),
    );
    expect(patched.status).toBe(200);
    expect(patched.body.revision).toBe(2);
    expect(patched.body.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(patched.body.planHash).not.toBe(before.body.changeSet.planHash);

    const bundle = await json<{
      changeSet: { revision: number; planHash: string };
      steps: Array<{ stepKey: string; argsJson: string; semanticDiffJson: string }>;
      diff: Array<{ stepKey?: string; path: string }>;
    }>(await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}`));
    expect(bundle.body.changeSet.revision).toBe(2);
    const step4 = bundle.body.steps.find((step) => step.stepKey === "step_4")!;
    expect(JSON.parse(step4.argsJson).body).toBe(
      "Fixed typo: refund of {{step_3.id}} is coming.",
    );
    expect(JSON.parse(step4.semanticDiffJson)).toEqual([
      {
        path: "body",
        before: "Your refund is on the way.",
        after: "Fixed typo: refund of {{step_3.id}} is coming.",
        change: "changed",
      },
    ]);
    expect(
      bundle.body.diff.some(
        (entry) =>
          entry.stepKey === "step_4" &&
          entry.path === "body",
      ),
    ).toBe(true);

    const fetchedStep = await json<{ stepKey: string; argsJson: string }>(
      await fetch(
        `${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/steps/step_4`,
      ),
    );
    expect(fetchedStep.status).toBe(200);
    expect(JSON.parse(fetchedStep.body.argsJson).body).toBe(
      "Fixed typo: refund of {{step_3.id}} is coming.",
    );

    const omittedDependency = await json<{ error: string }>(
      await fetch(
        `${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/steps/step_3`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ omitted: true, actorId: "reviewer_web" }),
        },
      ),
    );
    expect(omittedDependency.status).toBe(409);
    expect(omittedDependency.body.error).toContain("dependent steps");

    const omittedLeaf = await json<{ revision: number; planHash: string }>(
      await fetch(
        `${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/steps/step_4`,
        {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ omitted: true }),
        },
      ),
    );
    expect(omittedLeaf.status).toBe(200);
    expect(omittedLeaf.body.revision).toBe(3);

    const badJson = await fetch(
      `${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/steps/step_4`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: "{bad",
      },
    );
    expect(badJson.status).toBe(400);

    expect(
      (
        await fetch(`${handle.url}/api/changesets/missing/steps/step_1`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ omitted: true }),
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/steps/nope`, {
          method: "PATCH",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ omitted: true }),
        })
      ).status,
    ).toBe(404);
  });

  it("merges normally: resolves handles, sends one email, and materializes a Revert PR", async () => {
    const { handle, driver } = await boot();
    const { seedDoubleBillingDemo } = await import("../demo.js");
    await seedDoubleBillingDemo(driver);

    const merged = await json<{
      status: string;
      execution: Array<{ stepKey: string; status: string; resolvedHandle?: string }>;
      resolvedHandles: Record<string, string>;
      sentEmails: Array<{ to: string; body: string }>;
      duplicateEmails: number;
      revertPr?: {
        changeSetId: string;
        planHash: string;
        steps: Array<{ stepKey: string; revertsStepKey: string; args: Record<string, unknown> }>;
      };
    }>(
      await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/merge`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(merged.status).toBe(200);
    expect(merged.body.status).toBe("MERGED");
    expect(merged.body.execution.map((entry) => entry.status)).toEqual([
      "SUCCEEDED",
      "SUCCEEDED",
      "SUCCEEDED",
      "SUCCEEDED",
    ]);
    expect(merged.body.execution.find((entry) => entry.stepKey === "step_3")).toMatchObject({
      resolvedHandle: "re_live_9918",
    });
    expect(merged.body.resolvedHandles).toEqual({
      [DOUBLE_BILLING_REFUND_HANDLE]: "re_live_9918",
    });
    expect(merged.body.sentEmails).toEqual([
      {
        to: "maya@acme.co",
        subject: "Refund confirmation — $99.00",
        body: "Your refund of re_live_9918 is on the way.",
      },
    ]);
    expect(merged.body.duplicateEmails).toBe(0);
    const revertPr = merged.body.revertPr!;
    expect(revertPr.steps.map((step) => step.revertsStepKey)).toEqual([
      "step_2",
      "step_1",
    ]);
    expect(revertPr.steps[1]!.args).toEqual({
      items: [{ id: "si_pro", price: "price_pro" }],
      proration_behavior: "none",
      subscription: "sub_acme_pro",
    });

    const persisted = await json<{
      changeSet: { status: string; revertPr?: { changeSetId: string }; sentEmails?: unknown[] };
      steps: Array<{ stepKey: string; status: string; productionResourceId?: string; productionOutputJson?: string }>;
    }>(await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}`));
    expect(persisted.body.changeSet.status).toBe("MERGED");
    expect(persisted.body.changeSet.revertPr?.changeSetId).toBe(revertPr.changeSetId);
    expect(persisted.body.changeSet.sentEmails).toHaveLength(1);
    const step3 = persisted.body.steps.find((step) => step.stepKey === "step_3")!;
    expect(step3).toMatchObject({
      status: "SUCCEEDED",
      productionResourceId: "re_live_9918",
    });
    const step4 = persisted.body.steps.find((step) => step.stepKey === "step_4")!;
    expect(JSON.parse(step4.productionOutputJson!).body).toBe(
      "Your refund of re_live_9918 is on the way.",
    );

    const secondMerge = await json<{ error: string }>(
      await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/merge`, {
        method: "POST",
        body: "{}",
      }),
    );
    expect(secondMerge.status).toBe(409);
    expect(secondMerge.body.error).toContain("already MERGED");

    const revert = await json<{
      changeSet: { changeSetId: string; kind: string; parentChangeSetId: string; planHash: string; status: string };
      steps: Array<{ stepKey: string; action: string; connector: string; postCommitCasPreconditions?: unknown[] }>;
    }>(
      await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/revert`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: "{}",
      }),
    );
    expect(revert.status).toBe(200);
    expect(revert.body.changeSet).toMatchObject({
      changeSetId: `${DEMO_CHANGE_SET_ID}_revert`,
      kind: "REVERT",
      parentChangeSetId: DEMO_CHANGE_SET_ID,
      status: "OPEN",
      planHash: revertPr.planHash,
    });
    expect(revert.body.steps.map((step) => step.stepKey)).toEqual([
      "revert_step_2",
      "revert_step_1",
    ]);
    expect(revert.body.steps.map((step) => `${step.connector}.${step.action}`)).toEqual([
      "linear.issues.update",
      "stripe.subscriptions.update",
    ]);
    expect(revert.body.steps[0]!.postCommitCasPreconditions).toContainEqual({
      field: "stateId",
      expected: "state_done",
    });
    expect(revert.body.steps[1]!.postCommitCasPreconditions).toContainEqual({
      field: "items.data[0].price.id",
      expected: "price_starter",
    });

    const list = await json<Array<{ changeSetId: string }>>(
      await fetch(`${handle.url}/api/changesets`),
    );
    expect(list.body.map((item) => item.changeSetId)).toEqual([
      DEMO_CHANGE_SET_ID,
      `${DEMO_CHANGE_SET_ID}_revert`,
    ]);

    const again = await json<{ changeSet: { changeSetId: string } }>(
      await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/revert`, {
        method: "POST",
        body: "{}",
      }),
    );
    expect(again.status).toBe(200);
    expect(again.body.changeSet.changeSetId).toBe(`${DEMO_CHANGE_SET_ID}_revert`);
  });

  it("handles simulated drift 3-way conflict, simulated failure Recovery PR + reconcile, and toggle validation", async () => {
    const { handle, driver } = await boot();
    const { seedDoubleBillingDemo } = await import("../demo.js");
    await seedDoubleBillingDemo(driver);

    const toggled = await json<{
      changeSet: { simulatedDrift: boolean; status: string; simulatedFailureStepKey?: string };
    }>(
      await fetch(`${handle.url}/api/demo/toggle-drift`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ changeSetId: DEMO_CHANGE_SET_ID }),
      }),
    );
    expect(toggled.status).toBe(200);
    expect(toggled.body.changeSet).toMatchObject({
      simulatedDrift: true,
      status: "OPEN",
    });

    const conflict = await json<{
      status: string;
      conflicts: unknown[];
      execution: Array<{ status: string }>;
      sentEmails: unknown[];
      duplicateEmails: number;
    }>(
      await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/merge`, {
        method: "POST",
        body: "{}",
      }),
    );
    expect(conflict.status).toBe(200);
    expect(conflict.body.status).toBe("CONFLICT");
    expect(conflict.body.conflicts).toEqual([
      {
        stepKey: "step_3",
        field: "charge.amount_refunded",
        snapshotAgentValue: "$0.00",
        productionValue: "$99.00",
        agentPlanValue: "Refund $99.00",
      },
    ]);
    expect(conflict.body.execution.map((entry) => entry.status)).toEqual([
      "STAGED",
      "STAGED",
      "STAGED",
      "STAGED",
    ]);
    expect(conflict.body.sentEmails).toEqual([]);
    expect(conflict.body.duplicateEmails).toBe(0);

    const failedToggle = await json<{
      changeSet: { simulatedDrift: boolean; simulatedFailureStepKey: string; status: string };
    }>(
      await fetch(`${handle.url}/api/demo/toggle-drift`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          changeSetId: DEMO_CHANGE_SET_ID,
          simulatedDrift: false,
          simulatedFailureStepKey: "step_3",
        }),
      }),
    );
    expect(failedToggle.body.changeSet).toMatchObject({
      simulatedDrift: false,
      simulatedFailureStepKey: "step_3",
      status: "OPEN",
    });

    const failed = await json<{
      status: string;
      execution: Array<{ stepKey: string; status: string }>;
      sentEmails: unknown[];
      duplicateEmails: number;
      recoveryPr?: {
        kind: string;
        title: string;
        failedStepKey: string;
        sentryIssueUrl: string;
        sentryEventId: string;
      };
      revertPr?: unknown;
    }>(
      await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/merge`, {
        method: "POST",
        body: "{}",
      }),
    );
    expect(failed.status).toBe(200);
    expect(failed.body.status).toBe("PARTIAL_FAILED");
    expect(
      Object.fromEntries(
        failed.body.execution.map((entry) => [entry.stepKey, entry.status]),
      ),
    ).toEqual({
      step_1: "SUCCEEDED",
      step_2: "SUCCEEDED",
      step_3: "FAILED",
      step_4: "SKIPPED",
    });
    expect(failed.body.sentEmails).toEqual([]);
    expect(failed.body.duplicateEmails).toBe(0);
    expect(failed.body.recoveryPr).toMatchObject({
      kind: "RECOVERY",
      failedStepKey: "step_3",
      sentryEventId: "sentry-event-step_3",
    });
    expect(failed.body.recoveryPr?.sentryIssueUrl).toContain("sentry.io");
    expect(failed.body.revertPr).toBeUndefined();

    const reconciled = await json<{ reconciliationStatus: string }>(
      await fetch(
        `${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/reconcile/step_3`,
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ decision: "CONFIRM_ALREADY_APPLIED" }),
        },
      ),
    );
    expect(reconciled.status).toBe(200);
    expect(reconciled.body.reconciliationStatus).toBe("CONFIRM_ALREADY_APPLIED");
    const afterReconcile = await json<{
      steps: Array<{ stepKey: string; reconciliationStatus?: string; status: string }>;
    }>(await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}`));
    expect(
      afterReconcile.body.steps.find((step) => step.stepKey === "step_3"),
    ).toMatchObject({
      status: "FAILED",
      reconciliationStatus: "CONFIRM_ALREADY_APPLIED",
    });

    expect(
      (
        await fetch(
          `${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/reconcile/step_3`,
          {
            method: "POST",
            headers: { "content-type": "application/json" },
            body: JSON.stringify({ decision: "NOPE" }),
          },
        )
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${handle.url}/api/demo/toggle-drift`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ simulatedFailureStepKey: "step_99" }),
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await fetch(`${handle.url}/api/demo/toggle-drift`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ simulatedDrift: "yes" }),
        })
      ).status,
    ).toBe(400);

    // Clearing failure and re-merging yields a clean merge.
    const cleared = await json<{
      changeSet: { simulatedFailureStepKey?: string; status: string };
    }>(
      await fetch(`${handle.url}/api/demo/toggle-drift`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ simulatedFailureStepKey: null }),
      }),
    );
    expect(cleared.body.changeSet.simulatedFailureStepKey).toBeUndefined();
    const remerge = await json<{ status: string }>(
      await fetch(`${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/merge`, {
        method: "POST",
        body: "{}",
      }),
    );
    expect(remerge.body.status).toBe("MERGED");
  });

  it("streams SSE events on /api/events when a step edit happens", async () => {
    const { handle, driver } = await boot();
    const { seedDoubleBillingDemo } = await import("../demo.js");
    await seedDoubleBillingDemo(driver);

    const controller = new AbortController();
    const response = await fetch(`${handle.url}/api/events`, {
      headers: { accept: "text/event-stream" },
      signal: controller.signal,
    });
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toContain("text/event-stream");
    const reader = response.body!.getReader();
    const decoder = new TextDecoder();

    const readUntil = async (predicate: (text: string) => boolean): Promise<string> => {
      let buffer = "";
      for (let attempt = 0; attempt < 20; attempt += 1) {
        const chunk = await Promise.race([
          reader.read(),
          new Promise<never>((_, reject) =>
            setTimeout(() => reject(new Error("SSE read timed out")), 1500),
          ),
        ]);
        if (chunk.done) break;
        buffer += decoder.decode(chunk.value, { stream: true });
        if (predicate(buffer)) return buffer;
      }
      throw new Error(`SSE condition not met. Buffer: ${buffer}`);
    };

    const connected = await readUntil((text) => text.includes("event: connected"));
    expect(connected).toContain("event: connected");

    const patch = await fetch(
      `${handle.url}/api/changesets/${DEMO_CHANGE_SET_ID}/steps/step_4`,
      {
        method: "PATCH",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          args: {
            to: "maya@acme.co",
            subject: "Refund confirmation — $99.00",
            body: "SSE test body {{step_3.id}}",
          },
        }),
      },
    );
    expect(patch.status).toBe(200);

    const eventText = await readUntil((text) => text.includes("event: STEP_STATUS"));
    expect(eventText).toContain("event: STEP_STATUS");
    expect(eventText).toContain("data: {");
    expect(eventText).toContain("step_4");

    controller.abort();
    await reader.cancel().catch(() => undefined);
  });

  it("accepts a staged SDK session snapshot via POST /api/changesets", async () => {
    const { handle } = await boot();
    const session = createSiktoSession({
      orgId: "demo-org",
      changeSetId: "cs_sdk_snapshot",
      now: () => NOW,
      generateStagedId: () => "01JCLISNAPSHOTSTAGEDID001",
    });
    await session.callTool(
      "linear_issues_update",
      { issue_id: "SUP-412", stateId: "state_done" },
      { invoke: async () => ({}) },
    );
    const snapshot = await session.flush({
      title: "SDK staged update",
      summary: "Created by siktoWrap",
    });

    const response = await fetch(`${handle.url}/api/changesets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(snapshot),
    });
    const created = await json<{
      changeSet: { changeSetId: string; status: string; title: string; revision: number; planHash: string };
      steps: Array<{ stepKey: string; action: string; argsJson: string; manifestVersion: string }>;
    }>(response);
    expect(created.status).toBe(201);
    expect(created.body.changeSet).toMatchObject({
      changeSetId: "cs_sdk_snapshot",
      status: "OPEN",
      title: "SDK staged update",
      revision: 1,
    });
    expect(created.body.changeSet.planHash).toBe(snapshot.planHash);
    expect(created.body.steps).toHaveLength(1);
    expect(created.body.steps[0]).toMatchObject({
      stepKey: "step_1",
      action: "issues.update",
      manifestVersion: "1.0.0",
    });
    expect(JSON.parse(created.body.steps[0]!.argsJson)).toEqual({
      id: "SUP-412",
      stateId: "state_done",
    });

    const duplicate = await json<{ error: string }>(
      await fetch(`${handle.url}/api/changesets`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(snapshot),
      }),
    );
    expect(duplicate.status).toBe(409);
    expect(duplicate.body.error).toContain("already exists");

    const bad = await fetch(`${handle.url}/api/changesets`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "[]",
    });
    expect(bad.status).toBe(400);
  });

  it("exposes LocalHttpSseTransport over the local HTTP API for the static SPA", async () => {
    const { handle, driver } = await boot();
    const { seedDoubleBillingDemo } = await import("../demo.js");
    await seedDoubleBillingDemo(driver);

    const transport = new LocalHttpSseTransport(handle.url);
    const items = await transport.listChangeSets();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      changeSetId: DEMO_CHANGE_SET_ID,
      stepCount: 4,
      status: "OPEN",
    });
    expect(
      await transport.listChangeSets({ status: ["MERGED"] }),
    ).toEqual([]);

    const bundle = await transport.getChangeSet(DEMO_CHANGE_SET_ID);
    expect(bundle.steps.map((step) => step.stepKey)).toEqual([
      "step_1",
      "step_2",
      "step_3",
      "step_4",
    ]);
    expect(bundle.diff).toContainEqual({
      path: "items.data[0].price.id",
      before: "price_pro",
      after: "price_starter",
      kind: "modified",
    });

    const revision = await transport.updateStepArgs(
      DEMO_CHANGE_SET_ID,
      "step_4",
      {
        args: {
          to: "maya@acme.co",
          subject: "Refund confirmation — $99.00",
          body: "Transport edit {{step_3.id}}",
        },
      },
    );
    expect(revision.revision).toBe(2);
    expect(revision.planHash).toMatch(/^[0-9a-f]{64}$/);

    await transport.approveAndLock(DEMO_CHANGE_SET_ID);
    const merged = await transport.getChangeSet(DEMO_CHANGE_SET_ID);
    expect(merged.changeSet.status).toBe("MERGED");
    expect(merged.steps.find((step) => step.stepKey === "step_3")).toMatchObject({
      status: "SUCCEEDED",
      productionResourceId: "re_live_9918",
    });
  });

  it("probes /health and reuses a singleton server instead of EADDRINUSE", async () => {
    const { handle, driver } = await boot();
    const { seedDoubleBillingDemo } = await import("../demo.js");
    await seedDoubleBillingDemo(driver);

    const health = await probeLocalServer({
      port: handle.port,
      host: handle.host,
    });
    expect(health).toMatchObject({ ok: true, service: "sikto-local" });

    const otherDriver = new LocalStorageDriver({ now: () => NOW });
    const reused = await ensureLocalServer({
      driver: otherDriver,
      port: handle.port,
      host: handle.host,
      uiDir: false,
    });
    expect(reused.existing).toBe(true);
    expect(reused.url).toBe(handle.url);
    expect(reused.driver).toBe(otherDriver);
    // Reused singleton still serves the first process's seeded state.
    const list = await json<Array<{ changeSetId: string }>>(
      await fetch(`${reused.url}/api/changesets`),
    );
    expect(list.body.map((item) => item.changeSetId)).toEqual([
      DEMO_CHANGE_SET_ID,
    ]);
    await reused.close();

    const freshDriver = new LocalStorageDriver({ now: () => NOW });
    const started = await ensureLocalServer({
      driver: freshDriver,
      port: 0,
      uiDir: false,
    });
    handles.push(started);
    expect(started.existing).toBe(false);
    expect(started.port).toBeGreaterThan(0);
    expect(
      await probeLocalServer({ port: started.port, host: started.host }),
    ).toMatchObject({ ok: true });

    await handle.close();
    handles.splice(handles.indexOf(handle), 1);
    expect(
      await probeLocalServer({
        port: handle.port,
        host: handle.host,
        timeoutMs: 100,
      }),
    ).toBeNull();
  });
});
