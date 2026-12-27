/**
 * Says in plain words what each audit entry recorded and who did it.
 *
 * Convex stores the event type, the hashes and the time, not which step ran.
 * The step comes from the pull request itself: successful steps are matched in
 * `orderIndex` order, edits through the `EDIT` approval written with them.
 */

export type AuditLane = "Agent" | "Reviewer" | "Sikto";

export interface AuditWords {
  lane: AuditLane;
  title: string;
  detail: string;
}

export interface AuditStep {
  stepKey: string;
  orderIndex: number;
  connector: string;
  action: string;
  status: string;
  omitted?: boolean;
  argsJson?: string;
}

export interface AuditApproval {
  decision: string;
  jti: string;
  createdAt: number;
  actorId?: string;
}

/** Who approved, resolved from the approval actor and the signed-in session. */
export function approvedByLine(
  approvals: readonly AuditApproval[],
  user: { id: string; name: string | null } | null = null,
): string {
  const approval = [...approvals]
    .reverse()
    .find((item) => item.decision === "APPROVE");
  if (!approval) return "Not approved yet";
  if (user && approval.actorId === user.id && user.name) {
    return `Approved by ${user.name}`;
  }
  if (approval.actorId?.startsWith("sandbox:")) {
    return "Approved by a visitor";
  }
  return `Approved by ${approval.actorId}`;
}

interface StepWords {
  noun: string;
  done: string;
  undone: string;
}

const OTHER_STEP: StepWords = {
  noun: "a step",
  done: "Finished a step",
  undone: "Undid a step",
};

function refundAmount(argsJson: string | undefined): string {
  try {
    const amount = (JSON.parse(argsJson ?? "{}") as { amount?: unknown }).amount;
    return typeof amount === "number" ? ` $${(amount / 100).toFixed(2)}` : "";
  } catch {
    return "";
  }
}

function stepWords(step: AuditStep | undefined): StepWords {
  if (!step) return OTHER_STEP;
  const name = `${step.connector}.${step.action}`;
  if (/refund/i.test(name)) {
    const amount = refundAmount(step.argsJson);
    return {
      noun: "the refund",
      done: amount ? `Refunded${amount}` : "Sent the refund",
      undone: "Undid the refund",
    };
  }
  if (/subscription/i.test(name)) {
    return {
      noun: "the plan change",
      done: "Changed the plan",
      undone: "Changed the plan back",
    };
  }
  if (/issue/i.test(name)) {
    return {
      noun: "the support issue",
      done: "Closed the support issue",
      undone: "Reopened the support issue",
    };
  }
  if (/email|resend|gmail/i.test(name)) {
    return {
      noun: "the email",
      done: "Emailed the customer",
      undone: "Undid the email",
    };
  }
  for (const [match, noun] of [
    [/video/i, "the video"],
    [/image/i, "the image"],
    [/audio|voice/i, "the voice-over"],
  ] as const) {
    if (match.test(name)) {
      return { noun, done: `Made ${noun}`, undone: `Removed ${noun}` };
    }
  }
  return OTHER_STEP;
}

const capitalise = (text: string) => text.charAt(0).toUpperCase() + text.slice(1);

export function describeAudit(input: {
  eventTypes: readonly string[];
  steps: readonly AuditStep[];
  approvals: readonly AuditApproval[];
  /** `NORMAL`, `REVERT` or `RECOVERY`. */
  kind?: string;
  /** Position of the pull request in this demo, starting at 1. */
  number: number;
}): AuditWords[] {
  const { eventTypes, kind, number } = input;
  const steps = [...input.steps].sort((a, b) => a.orderIndex - b.orderIndex);
  const ran = steps.filter((step) => step.status === "SUCCEEDED");
  const failed = steps.find(
    (step) => step.status === "FAILED" || step.status === "AMBIGUOUS",
  );
  const leftOut = steps.filter((step) => step.omitted);
  const edits = input.approvals
    .filter((approval) => approval.decision === "EDIT")
    .sort((a, b) => a.createdAt - b.createdAt)
    .map((approval) => approval.jti.split(":")[2]);

  let nextRan = 0;
  let nextEdit = 0;

  return eventTypes.map((eventType): AuditWords => {
    switch (eventType) {
      case "STAGED":
        if (kind === "REVERT") {
          return {
            lane: "Reviewer",
            title: "Opened the undo",
            detail: "A new pull request that puts the finished steps back.",
          };
        }
        if (kind === "RECOVERY") {
          return {
            lane: "Sikto",
            title: "Opened the recovery",
            detail: "A new pull request for the step that did not finish.",
          };
        }
        return {
          lane: "Agent",
          title: `Opened pull request #${number}`,
          detail: "The agent asked for these changes. Nothing was sent.",
        };
      case "EDITED": {
        const key = edits[nextEdit++];
        const step = steps.find((candidate) => candidate.stepKey === key);
        const { noun } = stepWords(step);
        return step?.omitted
          ? {
              lane: "Reviewer",
              title: `Left out ${noun}`,
              detail: "This step does not run when the pull request merges.",
            }
          : {
              lane: "Reviewer",
              title: `Edited ${noun}`,
              detail: "The plan got a new version, so it needs a new approval.",
            };
      }
      case "CONFLICT":
        return {
          lane: "Sikto",
          title: "Stopped, production had changed",
          detail:
            "The plan no longer matched production, so nothing was sent.",
        };
      case "CONFLICT_RESOLVED":
        return leftOut[0]
          ? {
              lane: "Reviewer",
              title: `Left out ${stepWords(leftOut[0]).noun}`,
              detail: "The other steps stay in the plan.",
            }
          : {
              lane: "Reviewer",
              title: "Asked the agent to plan again",
              detail: "The agent reads production as it is now.",
            };
      case "APPROVED":
        return {
          lane: "Reviewer",
          title: kind === "REVERT" ? "Approved the undo" : "Approved the plan",
          detail: "The approval is signed for this exact version of the plan.",
        };
      case "STEP_SUCCEEDED": {
        const words = stepWords(ran[nextRan++]);
        return {
          lane: "Sikto",
          title: kind === "REVERT" ? words.undone : words.done,
          detail: "The step ran and finished.",
        };
      }
      case "STEP_FAILED":
        return {
          lane: "Sikto",
          title: `${capitalise(stepWords(failed).noun)} did not finish`,
          detail: "Sikto does not send it again by itself.",
        };
      case "COMMIT_FAILED":
        return {
          lane: "Sikto",
          title: "Stopped the merge",
          detail: "The steps that wait for the failed one did not run.",
        };
      case "RECOVERY_SPAWNED":
        return {
          lane: "Sikto",
          title: "Opened a recovery",
          detail: "A new pull request for the step that did not finish.",
        };
      case "RECONCILED":
        return {
          lane: "Reviewer",
          title: `Settled ${stepWords(failed).noun}`,
          detail: "Someone checked whether the step had gone through.",
        };
      case "REVERT_SYNTHESIZED":
        return {
          lane: "Reviewer",
          title: "Asked for an undo",
          detail: "A new pull request puts the finished steps back.",
        };
      case "MERGED":
        return {
          lane: "Sikto",
          title: "Merged",
          detail: "Every step of the plan was handled.",
        };
      default:
        return {
          lane: "Sikto",
          title: eventType,
          detail: "Sikto has no words for this event yet.",
        };
    }
  });
}
