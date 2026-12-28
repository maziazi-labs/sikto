import { render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { StepRail } from "../components/StepRail";
import type { DagStep } from "../models";

function step(overrides: Partial<DagStep> & Pick<DagStep, "stepKey" | "orderIndex" | "connector" | "action">): DagStep {
  return {
    reversibilityTier: "REVERSIBLE",
    status: "STAGED",
    dependsOnStepKeys: [],
    ...overrides,
  };
}

const doubleBillingSteps: DagStep[] = [
  step({
    stepKey: "step_1",
    orderIndex: 1,
    connector: "stripe",
    action: "subscriptions.update",
    args: {
      subscription: "sub_acme_pro",
      items: [{ id: "si_pro", price: "price_starter" }],
      proration_behavior: "none",
    },
    diff: [
      { path: "items.data[0].price.id", before: "price_pro", after: "price_starter" },
      { path: "items.data[0].price.unit_amount", before: 9900, after: 2900 },
    ],
  }),
  step({
    stepKey: "step_2",
    orderIndex: 2,
    connector: "linear",
    action: "issues.update",
    dependsOnStepKeys: ["step_1"],
    args: { id: "SUP-412", stateId: "state_done" },
    diff: [{ path: "stateId", before: "state_in_progress", after: "state_done" }],
  }),
  step({
    stepKey: "step_3",
    orderIndex: 3,
    connector: "stripe",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    dependsOnStepKeys: ["step_1"],
    symbolicHandle: "staged://stripe/refund/01J9Z4M2",
    args: { charge: "ch_456", amount: 9900 },
    diff: [
      { path: "charge.status", before: "succeeded", after: "refunded" },
      { path: "charge.amount_refunded", before: 0, after: 9900 },
    ],
  }),
  step({
    stepKey: "step_4",
    orderIndex: 4,
    connector: "email",
    action: "resend.emails.send",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    dependsOnStepKeys: ["step_3"],
    args: {
      to: "maya@acme.co",
      subject: "Refund confirmation — $99.00",
      body: "Your refund of {{step_3.id}} is on the way.",
    },
    diff: [
      {
        path: "body",
        before: "Your refund is on the way.",
        after: "Your refund of {{step_3.id}} is on the way.",
      },
    ],
  }),
];

function railOrder(container: HTMLElement): string[] {
  const list = container.querySelector("ol");
  if (!list) return [];
  return Array.from(list.children).map((child) =>
    child.getAttribute("data-step-key") ??
    (child.getAttribute("data-testid") === "step-rail-barrier" ? "barrier" : "other"),
  );
}

describe("StepRail", () => {
  it("puts the point of no return between the last reversible and the first irreversible step", () => {
    const { container } = render(<StepRail steps={doubleBillingSteps} />);

    expect(railOrder(container)).toEqual([
      "step_1",
      "step_2",
      "barrier",
      "step_3",
      "step_4",
    ]);
    expect(screen.getByTestId("step-rail-barrier")).toHaveTextContent(
      "Cannot be undone after this line",
    );
    expect(
      within(screen.getByTestId("step-rail-barrier")).getByRole("separator"),
    ).toHaveAttribute("aria-label", "Point of no return");
  });

  it("renders no barrier when a PR has no irreversible step", () => {
    const reversible = doubleBillingSteps.map((entry) => ({
      ...entry,
      reversibilityTier: "REVERSIBLE" as const,
    }));
    const { container } = render(<StepRail steps={reversible} />);

    expect(screen.queryByTestId("step-rail-barrier")).not.toBeInTheDocument();
    expect(
      screen.queryByText("Cannot be undone after this line"),
    ).not.toBeInTheDocument();
    expect(railOrder(container)).toEqual([
      "step_1",
      "step_2",
      "step_3",
      "step_4",
    ]);
  });

  it("shows an omitted step as left out and offers to put it back", async () => {
    const user = userEvent.setup();
    const onEditStep = vi.fn().mockResolvedValue({ revision: 2, planHash: "hash-2" });
    const steps = doubleBillingSteps.map((entry) =>
      entry.stepKey === "step_4" ? { ...entry, omitted: true } : entry,
    );
    render(<StepRail steps={steps} revision={1} onEditStep={onEditStep} />);

    const omitted = document.querySelector('[data-step-key="step_4"]') as HTMLElement;
    expect(omitted).toHaveAttribute("data-omitted", "true");
    expect(within(omitted).getByTestId("step-status-step_4")).toHaveTextContent(
      "Left out",
    );
    expect(within(omitted).getByText(/not paid for/)).toBeInTheDocument();
    await user.click(within(omitted).getByRole("button", { name: "Put it back" }));

    await waitFor(() => {
      expect(onEditStep).toHaveBeenCalledWith("step_4", { omitted: false });
    });
  });

  it("shows the live status, error and Sentry link of a failed step", () => {
    const steps = doubleBillingSteps.map((entry) =>
      entry.stepKey === "step_3"
        ? {
            ...entry,
            status: "FAILED" as const,
            errorSummary: "Simulated 504 Gateway Timeout while dispatching the step.",
            sentryEventId: "event-1",
            sentryUrl: "https://sikto.sentry.io/issues/?query=event-1",
          }
        : entry,
    );
    render(<StepRail steps={steps} status="PARTIAL_FAILED" />);

    const failed = document.querySelector('[data-step-key="step_3"]') as HTMLElement;
    expect(within(failed).getByTestId("step-status-step_3")).toHaveTextContent(
      "Failed",
    );
    expect(
      within(failed).getByText(
        "Simulated 504 Gateway Timeout while dispatching the step.",
      ),
    ).toBeInTheDocument();
    expect(
      within(failed).getByRole("link", { name: /View Sentry issue/ }),
    ).toHaveAttribute("href", "https://sikto.sentry.io/issues/?query=event-1");
    // The step that waits for the failed step is not reported as failed.
    const waiting = document.querySelector('[data-step-key="step_4"]') as HTMLElement;
    expect(within(waiting).getByTestId("step-status-step_4")).toHaveTextContent(
      "Waiting",
    );
  });

  it("shows an unknown field with its raw path and raw values", () => {
    const steps = [
      step({
        stepKey: "step_1",
        orderIndex: 1,
        connector: "acme",
        action: "widgets.spin",
        diff: [{ path: "widgets[0].colour", before: "red", after: "blue" }],
      }),
    ];
    render(<StepRail steps={steps} />);

    const row = document
      .querySelector('[data-field-path="widgets[0].colour"]') as HTMLElement;
    expect(row).toHaveAttribute("data-raw-field", "true");
    expect(row).toHaveTextContent("widgets[0].colour");
    expect(row).toHaveTextContent("red");
    expect(row).toHaveTextContent("blue");
  });

  it("shows a new record in plain words, without an empty old value or staging fields", () => {
    render(
      <StepRail
        steps={[
          step({
            stepKey: "step_1",
            orderIndex: 1,
            connector: "stripe",
            action: "subscriptions.update",
            args: { items: [{ id: "si_pro", price: "price_starter" }] },
            diff: [
              { path: "items", before: undefined, after: [{ id: "si_pro", price: "price_starter" }] },
            ],
          }),
          step({
            stepKey: "step_3",
            orderIndex: 3,
            connector: "stripe",
            action: "refunds.create",
            args: { amount: 9900, reason: "requested_by_customer" },
            diff: [
              { path: "amount", before: undefined, after: 9900 },
              { path: "reason", before: undefined, after: "requested_by_customer" },
              { path: "id", before: undefined, after: "01MAX8Q2CZBEKC2GAPZQ34B940" },
              { path: "status", before: undefined, after: "staged" },
            ],
          }),
        ]}
      />,
    );

    const rail = screen.getByTestId("step-rail");
    expect(rail).toHaveTextContent("New planStarter plan");
    expect(rail).toHaveTextContent("Amount$99.00");
    expect(rail).toHaveTextContent("ReasonRequested by customer");
    expect(rail).not.toHaveTextContent("∅");
    expect(rail).not.toHaveTextContent("si_pro");
    expect(rail).not.toHaveTextContent("01MAX8Q2CZBEKC2GAPZQ34B940");
  });

  it("links a real Hedra output and says that a simulated one is not a file", () => {
    const video = (outputUrl: string) =>
      step({
        stepKey: "step_1",
        orderIndex: 1,
        connector: "hedra",
        action: "hedra.video.generate",
        status: "SUCCEEDED",
        outputUrl,
      });
    const { rerender } = render(
      <StepRail steps={[video("https://cdn.example/promo.mp4")]} />,
    );
    expect(
      screen.getByRole("link", { name: "View the generated output" }),
    ).toHaveAttribute("href", "https://cdn.example/promo.mp4");

    rerender(
      <StepRail
        steps={[video("https://simulated.hedra.invalid/outputs/step_1-a.mp4")]}
      />,
    );
    expect(screen.queryByRole("link")).toBeNull();
    expect(screen.getByText(/Hedra made no file/)).toBeInTheDocument();
  });

  it("renders each Double-Billing step title exactly once", () => {
    render(<StepRail steps={doubleBillingSteps} />);

    for (const title of [
      "Change the subscription plan",
      "Close the tracking issue",
      "Refund the duplicate charge",
      "Send the refund email",
    ]) {
      expect(screen.getAllByText(title)).toHaveLength(1);
    }
  });

  it("keeps planHash, handles, dependencies and tiers under Plan details", () => {
    render(
      <StepRail
        steps={doubleBillingSteps}
        changeSetId="cs_double_billing_demo"
        planHash="9f2b1c4d5e6f7a8b9c0d1e2f3a4b5c6d"
        revision={1}
        readSnapshots={[
          {
            connector: "stripe",
            resourceType: "charge",
            resourceId: "ch_456",
            watchedFields: ["charge.amount_refunded"],
            watchedValuesJson: JSON.stringify({ "charge.amount_refunded": 0 }),
            fieldHash: "hash",
            capturedAt: 1_767_000_000_000,
          },
        ]}
        approvals={[
          {
            revision: 1,
            planHash: "9f2b1c4d",
            actorId: "sandbox:demo",
            actorRole: "approver",
            decision: "APPROVE",
          },
        ]}
      />,
    );

    const details = screen.getByTestId("plan-details");
    expect(within(details).getByText("Plan details")).toBeInTheDocument();
    expect(details).toHaveTextContent("9f2b1c4d5e6f7a8b9c0d1e2f3a4b5c6d");
    expect(details).toHaveTextContent("staged://stripe/refund/01J9Z4M2");
    expect(details).toHaveTextContent("Tier 3 · Irreversible Outbox");
    expect(details).toHaveTextContent("depends on step_3");
    expect(details).toHaveTextContent("stripe · charge ch_456");
    expect(details).toHaveTextContent("sandbox:demo (approver) · APPROVE · v1");
  });

  it("edits a Hedra step in place and advances the plan version after saving", async () => {
    const user = userEvent.setup();
    const onEditStep = vi
      .fn()
      .mockResolvedValue({ revision: 2, planHash: "hash-2" });
    const hedraArgs = {
      model: "veo-3",
      quality: "fast",
      duration: 4000,
      count: 5,
      prompt: "Promo video for the Sikto launch.",
    };
    const steps = [
      step({
        stepKey: "step_1",
        orderIndex: 1,
        connector: "hedra",
        action: "hedra.video.generate",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        args: hedraArgs,
        diff: Object.entries(hedraArgs).map(([path, value]) => ({
          path,
          before: undefined,
          after: value,
        })),
      }),
    ];
    render(
      <StepRail
        steps={steps}
        revision={1}
        planHash="hash-1"
        onEditStep={onEditStep}
      />,
    );

    expect(screen.getByTestId("plan-version")).toHaveTextContent("Plan v1");
    expect(screen.getByTestId("step-rail")).toHaveAttribute("data-plan-cost", "3.00");

    await user.click(screen.getByRole("button", { name: "Edit" }));
    expect(screen.getByLabelText("Quality")).toHaveValue("fast");
    expect(screen.getByLabelText("Count")).toHaveValue(5);
    expect(screen.getByLabelText("Prompt")).toHaveValue(
      "Promo video for the Sikto launch.",
    );

    await user.clear(screen.getByLabelText("Count"));
    await user.type(screen.getByLabelText("Count"), "2");
    await user.click(screen.getByRole("button", { name: "Save step" }));

    await waitFor(() => {
      expect(onEditStep).toHaveBeenCalledWith("step_1", {
        args: { ...hedraArgs, count: 2 },
      });
    });
    expect(screen.getByTestId("plan-version")).toHaveTextContent("Plan v2");
    expect(screen.getByTestId("plan-details")).toHaveTextContent("hash-2");
  });

  it("keeps Put it back disabled until the step it waits for is restored, and does not charge it", () => {
    const steps = [
      step({
        stepKey: "step_1",
        orderIndex: 1,
        connector: "hedra",
        action: "hedra.video.generate",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        omitted: true,
        args: { quality: "fast", duration: 4000, count: 5, prompt: "video" },
      }),
      step({
        stepKey: "step_2",
        orderIndex: 2,
        connector: "hedra",
        action: "hedra.audio.generate",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        omitted: true,
        dependsOnStepKeys: ["step_1"],
        args: { quality: "standard", duration: 15000, count: 1, prompt: "audio" },
      }),
      step({
        stepKey: "step_3",
        orderIndex: 3,
        connector: "hedra",
        action: "hedra.image.generate",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        dependsOnStepKeys: ["step_2"],
        args: { quality: "medium", duration: 4000, count: 1, prompt: "image" },
      }),
    ];
    const { rerender } = render(
      <StepRail steps={steps} onEditStep={vi.fn()} />,
    );

    expect(screen.getByTestId("step-rail")).toHaveAttribute(
      "data-plan-cost",
      "0.00",
    );
    const second = document.querySelector('[data-step-key="step_2"]') as HTMLElement;
    expect(
      within(second).getByRole("button", { name: "Put it back" }),
    ).toBeDisabled();
    expect(within(second).getByTestId("step-blocked-step_2")).toHaveTextContent(
      "Put step_1 back first.",
    );
    const third = document.querySelector('[data-step-key="step_3"]') as HTMLElement;
    expect(within(third).getByTestId("step-status-step_3")).toHaveTextContent(
      "Not run",
    );
    expect(within(third).getByTestId("step-blocked-step_3")).toHaveTextContent(
      "Put step_1, step_2 back to run this step. The merge will skip it until then.",
    );

    rerender(
      <StepRail
        steps={steps.map((entry) =>
          entry.stepKey === "step_1" ? { ...entry, omitted: false } : entry,
        )}
        onEditStep={vi.fn()}
      />,
    );
    const first = document.querySelector('[data-step-key="step_1"]') as HTMLElement;
    expect(within(first).getByTestId("step-status-step_1")).not.toHaveTextContent(
      "Left out",
    );
    expect(screen.getByTestId("step-rail")).toHaveAttribute(
      "data-plan-cost",
      "3.00",
    );
  });

  it("updates the step cost and the plan total after a saved edit", async () => {
    const user = userEvent.setup();
    const baseArgs = {
      quality: "fast",
      duration: 4000,
      count: 5,
      prompt: "Promo video for the Sikto launch.",
    };
    const buildSteps = (args: typeof baseArgs) => [
      step({
        stepKey: "step_1",
        orderIndex: 1,
        connector: "hedra",
        action: "hedra.video.generate",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        args,
        diff: Object.entries(args).map(([path, value]) => ({
          path,
          before: undefined,
          after: value,
        })),
      }),
    ];
    const onEditStep = vi
      .fn()
      .mockResolvedValue({ revision: 2, planHash: "hash-2" });
    const { rerender } = render(
      <StepRail
        steps={buildSteps(baseArgs)}
        revision={1}
        onEditStep={onEditStep}
      />,
    );
    expect(screen.getByTestId("step-rail")).toHaveAttribute(
      "data-plan-cost",
      "3.00",
    );

    await user.click(screen.getByRole("button", { name: "Edit" }));
    await user.clear(screen.getByLabelText("Count"));
    await user.type(screen.getByLabelText("Count"), "2");
    await user.click(screen.getByRole("button", { name: "Save step" }));
    await waitFor(() => {
      expect(onEditStep).toHaveBeenCalled();
    });

    // The parent applies the patch and re-renders with the new args.
    rerender(
      <StepRail
        steps={buildSteps({ ...baseArgs, count: 2 })}
        revision={2}
        onEditStep={onEditStep}
      />,
    );
    expect(screen.getByTestId("step-rail")).toHaveAttribute(
      "data-plan-cost",
      "1.20",
    );
    expect(screen.getAllByText("$1.20").length).toBeGreaterThan(0);
    expect(screen.getByText(/Total/)).toBeInTheDocument();
  });

  it("lists only the failed step on a recovery PR and names the finished steps", () => {
    const parentSteps = doubleBillingSteps.map((entry) =>
      entry.stepKey === "step_3"
        ? { ...entry, status: "FAILED" as const }
        : { ...entry, status: "SUCCEEDED" as const },
    );
    const recoveryStep = step({
      stepKey: "step_3",
      orderIndex: 1,
      connector: "stripe",
      action: "refunds.create",
      reversibilityTier: "IRREVERSIBLE_OUTBOX",
      status: "AMBIGUOUS",
      errorSummary: "504 Gateway Timeout while dispatching the refund",
    });
    render(
      <StepRail
        kind="RECOVERY"
        steps={[recoveryStep]}
        parentSteps={parentSteps}
      />,
    );

    expect(screen.getByTestId("recovery-finished")).toHaveTextContent(
      "Steps 1, 2 and 4 are finished and will not be paid for again.",
    );
    expect(
      screen.getAllByText("Refund the duplicate charge"),
    ).toHaveLength(1);
    expect(
      screen.queryByText("Change the subscription plan"),
    ).not.toBeInTheDocument();
    expect(screen.getByTestId("step-status-step_3")).toHaveTextContent("Failed");
  });

  it("shows the resolved reference after a merge from the step result", () => {
    const steps = doubleBillingSteps.map((entry) => {
      if (entry.stepKey === "step_3") {
        return { ...entry, status: "SUCCEEDED" as const, productionResourceId: "re_live_9918" };
      }
      if (entry.stepKey === "step_4") {
        return { ...entry, status: "SUCCEEDED" as const, productionResourceId: "email_123" };
      }
      return { ...entry, status: "SUCCEEDED" as const };
    });
    render(<StepRail steps={steps} />);

    const email = document.querySelector('[data-step-key="step_4"]') as HTMLElement;
    expect(email).toHaveTextContent("Your refund of re_live_9918 is on the way.");
    expect(email).toHaveTextContent("Result email_123");
  });

  it("shows a live merging status and provider result per step", () => {
    const steps = doubleBillingSteps.map((entry) =>
      entry.stepKey === "step_1"
        ? {
            ...entry,
            status: "SUCCEEDED" as const,
            productionResourceId: "sub_live_1",
          }
        : entry.stepKey === "step_2"
          ? { ...entry, status: "DISPATCHING" as const }
          : entry,
    );
    render(<StepRail steps={steps} status="COMMITTING" />);

    const first = document.querySelector('[data-step-key="step_1"]') as HTMLElement;
    expect(within(first).getByTestId("step-status-step_1")).toHaveTextContent("Done");
    expect(first).toHaveTextContent("Result sub_live_1");
    const second = document.querySelector('[data-step-key="step_2"]') as HTMLElement;
    expect(within(second).getByTestId("step-status-step_2")).toHaveTextContent(
      "Running",
    );
  });
});
