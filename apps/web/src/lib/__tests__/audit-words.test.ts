import { describe, expect, it } from "vitest";

import { approvedByLine, describeAudit, type AuditStep } from "../audit-words";

const step = (
  orderIndex: number,
  connector: string,
  action: string,
  status: string,
  extra: Partial<AuditStep> = {},
): AuditStep => ({
  stepKey: `step_${orderIndex}`,
  orderIndex,
  connector,
  action,
  status,
  ...extra,
});

describe("describeAudit", () => {
  it("names the steps in the order they ran and skips the one left out", () => {
    const words = describeAudit({
      eventTypes: [
        "STAGED",
        "CONFLICT",
        "CONFLICT_RESOLVED",
        "APPROVED",
        "STEP_SUCCEEDED",
        "STEP_SUCCEEDED",
        "MERGED",
      ],
      steps: [
        step(3, "stripe", "refunds.create", "SKIPPED", { omitted: true }),
        step(2, "linear", "issues.update", "SUCCEEDED"),
        step(1, "stripe", "subscriptions.update", "SUCCEEDED"),
      ],
      approvals: [],
      kind: "NORMAL",
      number: 1,
    });

    expect(words.map((entry) => `${entry.lane}: ${entry.title}`)).toEqual([
      "Agent: Opened pull request #1",
      "Sikto: Stopped, production had changed",
      "Reviewer: Left out the refund",
      "Reviewer: Approved the plan",
      "Sikto: Changed the plan",
      "Sikto: Closed the support issue",
      "Sikto: Merged",
    ]);
  });

  it("matches each edit to its step and reads the refund amount in cents", () => {
    const words = describeAudit({
      eventTypes: ["EDITED", "EDITED", "STEP_SUCCEEDED", "STEP_FAILED"],
      steps: [
        step(1, "stripe", "refunds.create", "SUCCEEDED", {
          argsJson: '{"amount":9900}',
        }),
        step(2, "hedra", "hedra.audio.generate", "FAILED"),
        step(3, "email", "resend.emails.send", "SKIPPED", { omitted: true }),
      ],
      approvals: [
        { decision: "EDIT", jti: "edit:cs:step_3:v3:20", createdAt: 20 },
        { decision: "EDIT", jti: "edit:cs:step_1:v2:10", createdAt: 10 },
      ],
      number: 1,
    });

    expect(words.map((entry) => entry.title)).toEqual([
      "Edited the refund",
      "Left out the email",
      "Refunded $99.00",
      "The voice-over did not finish",
    ]);
  });

  it("uses undo words for a revert and keeps an unknown event visible", () => {
    const words = describeAudit({
      eventTypes: ["STAGED", "STEP_SUCCEEDED", "SOMETHING_NEW"],
      steps: [step(1, "linear", "issues.update", "SUCCEEDED")],
      approvals: [],
      kind: "REVERT",
      number: 2,
    });

    expect(words.map((entry) => entry.title)).toEqual([
      "Opened the undo",
      "Reopened the support issue",
      "SOMETHING_NEW",
    ]);
  });
});

describe("approvedByLine", () => {
  const approval = (actorId: string) => ({
    decision: "APPROVE",
    jti: "approval:cs",
    createdAt: 10,
    actorId,
  });

  it("names the signed-in person from the session", () => {
    expect(
      approvedByLine(
        [approval("user_01KDEMO7R2")],
        { id: "user_01KDEMO7R2", name: "Dana Reyes" },
      ),
    ).toBe("Approved by Dana Reyes");
  });

  it("shows another account's id", () => {
    expect(
      approvedByLine(
        [approval("user_other")],
        { id: "user_01KDEMO7R2", name: "Dana Reyes" },
      ),
    ).toBe("Approved by user_other");
  });

  it("keeps the visitor label for sandbox approvals", () => {
    expect(approvedByLine([approval("sandbox:visitor-a")])).toBe(
      "Approved by a visitor",
    );
  });

  it("says when nothing was approved yet", () => {
    expect(approvedByLine([])).toBe("Not approved yet");
  });
});
