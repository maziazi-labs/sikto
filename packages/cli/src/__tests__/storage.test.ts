import { promises as fs } from "node:fs";
import os from "node:os";
import path from "node:path";

import { verifyAuditChain } from "@sikto/core";
import { createDoubleBillingScenario } from "@sikto/registry";
import { describe, expect, it } from "vitest";

import { DEMO_CHANGE_SET_ID, DEMO_ORG_ID, seedDoubleBillingDemo } from "../demo.js";
import {
  ChangeSetExistsError,
  ChangeSetNotFoundError,
  InvalidStepArgsError,
  LocalStorageDriver,
  StepNotFoundError,
  StepOmissionError,
  type SiktoRealtimeEvent,
} from "../storage.js";

const NOW = 1_767_000_000_000;

describe("LocalStorageDriver (zero-native-dep in-memory/JSON store)", () => {
  it("seeds the Double-Billing demo with the simulator's canonical planHash", async () => {
    const driver = new LocalStorageDriver({ now: () => NOW });
    const bundle = await seedDoubleBillingDemo(driver);
    const scenario = createDoubleBillingScenario();

    expect(bundle.changeSet).toMatchObject({
      changeSetId: DEMO_CHANGE_SET_ID,
      orgId: DEMO_ORG_ID,
      kind: "NORMAL",
      status: "OPEN",
      revision: 1,
      title: scenario.title,
      estimatedCostUsd: 3.17,
      highestTier: "IRREVERSIBLE_OUTBOX",
      stepCount: 4,
    });
    expect(bundle.changeSet.planHash).toBe(scenario.planHash);
    expect(bundle.steps.map((step) => step.stepKey)).toEqual([
      "step_1",
      "step_2",
      "step_3",
      "step_4",
    ]);
    expect(bundle.steps[2]).toMatchObject({
      action: "refunds.create",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      symbolicHandle: scenario.steps[2]!.symbolicHandle,
      idempotencyKey: `sikto_${DEMO_CHANGE_SET_ID}_step_3_v1_a1`,
    });
    expect(bundle.steps[3]!.dependsOnStepKeys).toEqual(["step_3"]);
    expect(bundle.steps[3]!.editableFields).toEqual(["to", "subject", "body"]);
    expect(JSON.parse(bundle.steps[3]!.semanticDiffJson)).toEqual([
      {
        path: "body",
        before: "Your refund is on the way.",
        after: "Your refund of {{step_3.id}} is on the way.",
        change: "changed",
      },
    ]);
    expect(new Set(bundle.diff.map((entry) => entry.stepKey))).toEqual(
      new Set(["step_1", "step_2", "step_3", "step_4"]),
    );
    expect(bundle.diff).toHaveLength(7);
    expect(bundle.diff.every((entry) => entry.stepKey !== undefined)).toBe(true);
    expect(verifyAuditChain(bundle.audit).valid).toBe(true);
    expect(bundle.audit.map((entry) => entry.eventType)).toContain(
      "CHANGESET_CREATED",
    );

    // Seeding is idempotent when the change set already exists.
    const again = await seedDoubleBillingDemo(driver);
    expect(again.changeSet.planHash).toBe(scenario.planHash);
    await expect(
      driver.createChangeSet({
        orgId: DEMO_ORG_ID,
        changeSetId: DEMO_CHANGE_SET_ID,
        targetEnvironment: "production",
        title: "duplicate",
      }),
    ).rejects.toBeInstanceOf(ChangeSetExistsError);
  });

  it("edits step args inline: revision/planHash bump, semantic diff and edit audit", async () => {
    const driver = new LocalStorageDriver({ now: () => NOW });
    await seedDoubleBillingDemo(driver);
    const events: SiktoRealtimeEvent[] = [];
    const unsubscribe = driver.subscribe(DEMO_ORG_ID, (event) => events.push(event));

    const before = await driver.getChangeSet(DEMO_CHANGE_SET_ID);
    const nextArgs = {
      to: "maya@acme.co",
      subject: "Refund confirmation — $99.00",
      body: "Your refund of {{step_3.id}} is on its way.",
    };
    const result = await driver.updateStepArgs(
      DEMO_CHANGE_SET_ID,
      "step_4",
      { argsJson: JSON.stringify(nextArgs), actorId: "reviewer_maya" },
    );
    expect(result.revision).toBe(2);
    expect(result.planHash).toMatch(/^[0-9a-f]{64}$/);
    expect(result.planHash).not.toBe(before.changeSet.planHash);

    const after = await driver.getChangeSet(DEMO_CHANGE_SET_ID);
    expect(after.changeSet.revision).toBe(2);
    expect(after.changeSet.planHash).toBe(result.planHash);
    const step4 = after.steps.find((step) => step.stepKey === "step_4")!;
    expect(JSON.parse(step4.argsJson)).toEqual(nextArgs);
    expect(JSON.parse(step4.semanticDiffJson)).toEqual([
      {
        path: "body",
        before: "Your refund is on the way.",
        after: "Your refund of {{step_3.id}} is on its way.",
        change: "changed",
      },
    ]);
    expect(after.approvals.at(-1)).toMatchObject({
      revision: 2,
      planHash: result.planHash,
      actorId: "reviewer_maya",
      decision: "EDIT",
    });
    expect(after.audit.some((entry) => entry.eventType === "STEP_EDITED")).toBe(
      true,
    );
    expect(verifyAuditChain(after.audit).valid).toBe(true);
    expect(events.some((event) => event.type === "STEP_STATUS")).toBe(true);
    unsubscribe();

    // No-op edits do not bump the revision.
    const noop = await driver.updateStepArgs(DEMO_CHANGE_SET_ID, "step_4", {
      argsJson: JSON.stringify(nextArgs),
      actorId: "reviewer_maya",
    });
    expect(noop).toEqual(result);
  });

  it("rejects invalid inline edits and omitting a step with active dependents", async () => {
    const driver = new LocalStorageDriver({ now: () => NOW });
    await seedDoubleBillingDemo(driver);

    await expect(
      driver.updateStepArgs(DEMO_CHANGE_SET_ID, "step_3", {
        omitted: true,
        actorId: "reviewer",
      }),
    ).rejects.toBeInstanceOf(StepOmissionError);
    await expect(
      driver.updateStepArgs(DEMO_CHANGE_SET_ID, "step_4", {
        argsJson: "not-json",
        actorId: "reviewer",
      }),
    ).rejects.toBeInstanceOf(InvalidStepArgsError);
    await expect(
      driver.updateStepArgs(DEMO_CHANGE_SET_ID, "step_3", {
        argsJson: JSON.stringify({ amount: 99.5 }),
        actorId: "reviewer",
      }),
    ).rejects.toThrow(/integer cents/);
    await expect(
      driver.updateStepArgs("missing", "step_1", {
        omitted: true,
        actorId: "reviewer",
      }),
    ).rejects.toBeInstanceOf(ChangeSetNotFoundError);
    await expect(
      driver.updateStepArgs(DEMO_CHANGE_SET_ID, "missing", {
        omitted: true,
        actorId: "reviewer",
      }),
    ).rejects.toBeInstanceOf(StepNotFoundError);

    // Omit the leaf first, then its parent becomes omittable.
    const omittedLeaf = await driver.updateStepArgs(
      DEMO_CHANGE_SET_ID,
      "step_4",
      { omitted: true, actorId: "reviewer" },
    );
    expect(omittedLeaf.revision).toBe(2);
    const omittedParent = await driver.updateStepArgs(
      DEMO_CHANGE_SET_ID,
      "step_3",
      { omitted: true, actorId: "reviewer" },
    );
    expect(omittedParent.revision).toBe(3);
    expect(omittedParent.planHash).not.toBe(omittedLeaf.planHash);
    const bundle = await driver.getChangeSet(DEMO_CHANGE_SET_ID);
    expect(bundle.steps.find((step) => step.stepKey === "step_4")!.omitted).toBe(
      true,
    );
    expect(bundle.diff.some((entry) => entry.stepKey === "step_4")).toBe(false);
  });

  it("transitions status with planHash CAS, step statuses, approvals, and audit chain", async () => {
    const driver = new LocalStorageDriver({ now: () => NOW });
    await seedDoubleBillingDemo(driver);
    const events: SiktoRealtimeEvent[] = [];
    driver.subscribe(DEMO_ORG_ID, (event) => events.push(event));

    const bundle = await driver.getChangeSet(DEMO_CHANGE_SET_ID);
    const planHash = bundle.changeSet.planHash;
    expect(
      await driver.transitionChangeSetStatus(
        DEMO_CHANGE_SET_ID,
        "wrong-hash",
        "COMMITTING",
      ),
    ).toBe(false);
    expect(
      await driver.transitionChangeSetStatus(
        DEMO_CHANGE_SET_ID,
        planHash,
        "COMMITTING",
        "run_1",
      ),
    ).toBe(true);
    const committing = await driver.getChangeSet(DEMO_CHANGE_SET_ID);
    expect(committing.changeSet.status).toBe("COMMITTING");
    expect(committing.changeSet.executionRunId).toBe("run_1");

    await driver.transitionStepStatus(DEMO_CHANGE_SET_ID, "step_3", {
      status: "SUCCEEDED",
      productionResourceId: "re_live_9918",
      productionOutputJson: JSON.stringify({ id: "re_live_9918" }),
    });
    const stepped = await driver.getChangeSet(DEMO_CHANGE_SET_ID);
    expect(stepped.steps.find((step) => step.stepKey === "step_3")).toMatchObject({
      status: "SUCCEEDED",
      productionResourceId: "re_live_9918",
    });
    expect(events.some((event) => event.type === "HANDLE_RESOLVED")).toBe(true);
    expect(events.some((event) => event.type === "CHANGESET_STATUS")).toBe(true);

    await driver.recordApproval({
      orgId: DEMO_ORG_ID,
      changeSetId: DEMO_CHANGE_SET_ID,
      revision: 1,
      planHash,
      actorId: "approver_maya",
      actorRole: "sandbox_approver",
      decision: "APPROVE",
      channel: "web_ui",
      signature: "sig_abc",
      jti: "jti_1",
      issuedAt: NOW,
      expiresAt: NOW + 60_000,
    });
    await driver.appendAuditEntry({
      orgId: DEMO_ORG_ID,
      changeSetId: DEMO_CHANGE_SET_ID,
      eventType: "CUSTOM_EVENT",
      payloadHash: "deadbeef",
    });
    const finalBundle = await driver.getChangeSet(DEMO_CHANGE_SET_ID);
    expect(finalBundle.approvals).toHaveLength(1);
    expect(finalBundle.approvals[0]!.decision).toBe("APPROVE");
    expect(finalBundle.audit.map((entry) => entry.eventType)).toContain(
      "CUSTOM_EVENT",
    );
    expect(verifyAuditChain(finalBundle.audit).valid).toBe(true);
    expect(events.some((event) => event.type === "AUDIT_APPENDED")).toBe(true);
  });

  it("filters listChangeSets by org, session, and status and isolates subscribers by org", async () => {
    const driver = new LocalStorageDriver({ now: () => NOW });
    await driver.createChangeSet({
      orgId: "org_a",
      changeSetId: "cs_a1",
      sessionId: "session_1",
      targetEnvironment: "sandbox",
      title: "A1",
      status: "OPEN",
    });
    await driver.createChangeSet({
      orgId: "org_a",
      changeSetId: "cs_a2",
      sessionId: "session_2",
      targetEnvironment: "sandbox",
      title: "A2",
      status: "MERGED",
    });
    await driver.createChangeSet({
      orgId: "org_b",
      changeSetId: "cs_b1",
      sessionId: "session_1",
      targetEnvironment: "sandbox",
      title: "B1",
      status: "OPEN",
    });

    expect(
      (await driver.listChangeSets({ orgId: "org_a" })).map((r) => r.changeSetId),
    ).toEqual(["cs_a1", "cs_a2"]);
    expect(
      (
        await driver.listChangeSets({
          orgId: "org_a",
          sessionId: "session_1",
        })
      ).map((r) => r.changeSetId),
    ).toEqual(["cs_a1"]);
    expect(
      (
        await driver.listChangeSets({
          orgId: "org_a",
          status: "MERGED",
        })
      ).map((r) => r.changeSetId),
    ).toEqual(["cs_a2"]);

    const orgAEvents: SiktoRealtimeEvent[] = [];
    const orgBEvents: SiktoRealtimeEvent[] = [];
    const allEvents: SiktoRealtimeEvent[] = [];
    const unsubA = driver.subscribe("org_a", (event) => orgAEvents.push(event));
    const unsubB = driver.subscribe("org_b", (event) => orgBEvents.push(event));
    driver.subscribe("*", (event) => allEvents.push(event));

    await driver.updateChangeSet("cs_b1", { status: "CONFLICT" });
    expect(orgAEvents).toHaveLength(0);
    expect(orgBEvents).toHaveLength(1);
    expect(allEvents).toHaveLength(1);
    unsubA();
    unsubB();
    await driver.updateChangeSet("cs_a1", { status: "APPROVED" });
    expect(orgBEvents).toHaveLength(1);
    expect(allEvents).toHaveLength(2);

    await expect(driver.getChangeSet("missing")).rejects.toBeInstanceOf(
      ChangeSetNotFoundError,
    );
  });

  it("persists to a JSON file and reloads the full state", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sikto-store-"));
    try {
      const filePath = path.join(dir, "nested", "store.json");
      const driver = new LocalStorageDriver({ filePath, now: () => NOW });
      await seedDoubleBillingDemo(driver);
      const updated = await driver.updateStepArgs(DEMO_CHANGE_SET_ID, "step_4", {
        argsJson: JSON.stringify({
          to: "maya@acme.co",
          subject: "Refund confirmation — $99.00",
          body: "Edited offline.",
        }),
        actorId: "reviewer_1",
      });
      const raw = JSON.parse(await fs.readFile(filePath, "utf8"));
      expect(raw.formatVersion).toBe(1);
      expect(raw.changeSets).toHaveLength(1);
      expect(raw.steps).toHaveLength(4);
      expect(raw.auditLedger.length).toBeGreaterThan(3);

      const reopened = await LocalStorageDriver.open({ filePath });
      const bundle = await reopened.getChangeSet(DEMO_CHANGE_SET_ID);
      expect(bundle.changeSet.revision).toBe(2);
      expect(bundle.changeSet.planHash).toBe(updated.planHash);
      expect(JSON.parse(bundle.steps[3]!.argsJson).body).toBe("Edited offline.");
      expect(verifyAuditChain(bundle.audit).valid).toBe(true);
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects corrupted JSON store files instead of silently overwriting them", async () => {
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), "sikto-store-bad-"));
    try {
      const filePath = path.join(dir, "store.json");
      await fs.writeFile(filePath, "{not json", "utf8");
      await expect(LocalStorageDriver.open({ filePath })).rejects.toThrow(
        /not valid JSON/,
      );
      await fs.writeFile(filePath, JSON.stringify({ formatVersion: 1 }), "utf8");
      await expect(LocalStorageDriver.open({ filePath })).rejects.toThrow(
        /missing collections/,
      );
    } finally {
      await fs.rm(dir, { recursive: true, force: true });
    }
  });

  it("rejects duplicate appendStep and unknown steps", async () => {
    const driver = new LocalStorageDriver({ now: () => NOW });
    await seedDoubleBillingDemo(driver);
    await expect(
      driver.appendStep(DEMO_CHANGE_SET_ID, {
        stepKey: "step_1",
        connector: "stripe",
        action: "subscriptions.update",
        reversibilityTier: "REVERSIBLE",
        argsJson: "{}",
      }),
    ).rejects.toThrow(/already exists/);
    await expect(
      driver.transitionStepStatus(DEMO_CHANGE_SET_ID, "step_99", {
        status: "FAILED",
      }),
    ).rejects.toBeInstanceOf(StepNotFoundError);
  });
});
