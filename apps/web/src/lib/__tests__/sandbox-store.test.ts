import { describe, expect, it } from "vitest";

import {
  verifySignedAuditLedger,
  appendSignedAuditEntry,
  verifySignedAuditLedger as verify,
} from "../audit";
import { SandboxStore } from "../sandbox-store";

const DEMO_ID = "cs_double_billing_demo";

describe("SandboxStore deterministic PR inbox flow", () => {
  it("seeds the Double-Billing Incident as an OPEN PR", () => {
    const store = new SandboxStore();
    const items = store.list();
    expect(items).toHaveLength(1);
    expect(items[0]).toMatchObject({
      changeSetId: DEMO_ID,
      status: "OPEN",
      kind: "NORMAL",
      highestTier: "IRREVERSIBLE_OUTBOX",
    });
    const bundle = store.get(DEMO_ID);
    expect(bundle.steps.map((step) => step.stepKey)).toEqual([
      "step_1",
      "step_2",
      "step_3",
      "step_4",
    ]);
  });

  it("inline edits step_4 and advances revision + planHash", () => {
    const store = new SandboxStore();
    const before = store.get(DEMO_ID).changeSet;
    const result = store.updateStep(DEMO_ID, "step_4", {
      args: { body: "Your refund is confirmed." },
    });
    expect(result.revision).toBe(before.revision + 1);
    expect(result.planHash).not.toBe(before.planHash);
    expect(store.getRecord(DEMO_ID).steps[3].args.body).toBe(
      "Your refund is confirmed.",
    );
  });

  it("blocks merge with a 3-way conflict when production drifted", async () => {
    const store = new SandboxStore();
    store.toggleDrift(DEMO_ID, true);
    await store.approveAndLock(
      DEMO_ID,
      store.get(DEMO_ID).changeSet.planHash,
    );
    const record = store.getRecord(DEMO_ID);
    expect(record.status).toBe("CONFLICT");
    expect(record.conflicts.length).toBeGreaterThan(0);
    expect(record.sentEmails).toHaveLength(0);
    expect(record.steps.every((step) => step.status === "STAGED")).toBe(true);
  });

  it("fails step_3, skips step_4, and spawns a Recovery PR", async () => {
    const store = new SandboxStore();
    store.toggleFailure(DEMO_ID, "step_3");
    await store.approveAndLock(DEMO_ID, store.get(DEMO_ID).changeSet.planHash);
    const parent = store.getRecord(DEMO_ID);
    expect(parent.status).toBe("PARTIAL_FAILED");
    expect(parent.duplicateEmails).toBe(0);
    expect(parent.sentEmails).toHaveLength(0);
    expect(parent.steps.find((step) => step.stepKey === "step_3")?.status).toBe(
      "FAILED",
    );
    expect(parent.steps.find((step) => step.stepKey === "step_4")?.status).toBe(
      "SKIPPED",
    );
    expect(parent.recoveryPr?.changeSetId).toBe(`${DEMO_ID}_recovery`);
    const recovery = store.getRecord(`${DEMO_ID}_recovery`);
    expect(recovery.kind).toBe("RECOVERY");
    expect(recovery.steps[0].status).toBe("AMBIGUOUS");
    expect(recovery.steps[0].sentryEventId).toBeTruthy();
  });

  it("merges normally, resolves handles, sends email, and materializes Revert PR", async () => {
    const store = new SandboxStore();
    await store.approveAndLock(DEMO_ID, store.get(DEMO_ID).changeSet.planHash);
    const record = store.getRecord(DEMO_ID);
    expect(record.status).toBe("MERGED");
    expect(record.steps.find((step) => step.stepKey === "step_3")?.productionResourceId).toBe(
      "re_live_9918",
    );
    expect(record.sentEmails).toHaveLength(1);
    expect(record.sentEmails[0].body).toContain("re_live_9918");
    const revert = store.materializeRevert(DEMO_ID);
    expect(revert.changeSet.kind).toBe("REVERT");
    expect(revert.steps.length).toBeGreaterThan(0);
  });

  it("reconciles an ambiguous recovery step", async () => {
    const store = new SandboxStore();
    store.toggleFailure(DEMO_ID, "step_3");
    await store.approveAndLock(DEMO_ID, store.get(DEMO_ID).changeSet.planHash);
    store.reconcile(`${DEMO_ID}_recovery`, "step_3", "CONFIRM_ALREADY_APPLIED");
    expect(store.getRecord(`${DEMO_ID}_recovery`).steps[0].status).toBe(
      "SUCCEEDED",
    );
  });

  it("skips a left-out step and the steps that wait for it when merging", async () => {
    const store = new SandboxStore();
    store.updateStep(DEMO_ID, "step_3", { omitted: true });
    await store.approveAndLock(DEMO_ID, store.get(DEMO_ID).changeSet.planHash);
    const record = store.getRecord(DEMO_ID);
    expect(record.status).toBe("MERGED");
    const refund = record.steps.find((step) => step.stepKey === "step_3");
    const email = record.steps.find((step) => step.stepKey === "step_4");
    expect(refund?.omitted).toBe(true);
    expect(refund?.productionResourceId).toBeUndefined();
    expect(email?.status).toBe("SKIPPED");
    expect(record.sentEmails).toHaveLength(0);
  });

  it("does not fail a merge when the failed step is left out", async () => {
    const store = new SandboxStore();
    store.toggleFailure(DEMO_ID, "step_3");
    store.updateStep(DEMO_ID, "step_3", { omitted: true });
    await store.approveAndLock(DEMO_ID, store.get(DEMO_ID).changeSet.planHash);
    const record = store.getRecord(DEMO_ID);
    expect(record.status).toBe("MERGED");
    expect(record.recoveryPr).toBeUndefined();
  });
});

describe("signed audit ledger", () => {
  it("verifies chain links and Ed25519 signatures", () => {
    const store = new SandboxStore();
    const record = store.getRecord(DEMO_ID);
    const verification = verify(record.audit);
    expect(verification.verified).toBe(true);
    expect(verification.chain.valid).toBe(true);
    expect(verification.signaturesVerified).toBe(true);
  });

  it("detects a tampered entry", () => {
    const store = new SandboxStore();
    const record = store.getRecord(DEMO_ID);
    const tampered = [...record.audit];
    tampered[0] = { ...tampered[0], entryHash: "f".repeat(64) };
    const verification = verify(tampered);
    expect(verification.verified).toBe(false);
    expect(verification.chain.valid).toBe(false);
  });

  it("appends signed entries", () => {
    const store = new SandboxStore();
    const record = store.getRecord(DEMO_ID);
    const next = appendSignedAuditEntry(record.audit, {
      eventType: "TEST_EVENT",
      payload: { ok: true },
      changeSetId: DEMO_ID,
      revision: record.revision,
      planHash: record.planHash,
      timestamp: Date.now(),
    });
    expect(verifySignedAuditLedger(next).verified).toBe(true);
    expect(next.at(-1)?.eventType).toBe("TEST_EVENT");
  });
});
