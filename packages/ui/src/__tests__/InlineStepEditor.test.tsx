import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { InlineStepEditor } from "../components/InlineStepEditor";

describe("InlineStepEditor", () => {
  it("renders the editable fields of the step", () => {
    render(
      <InlineStepEditor
        changeSetId="cs_1"
        stepKey="step_4"
        args={{ to: "maya@acme.co", body: "Hello there" }}
        revision={1}
        planHash="plan-v1"
      />,
    );

    expect(screen.getByLabelText("to")).toHaveValue("maya@acme.co");
    expect(screen.getByLabelText("body")).toHaveValue("Hello there");
  });

  it("persists an edited argument and reports the new plan revision", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue({ revision: 2, planHash: "plan-v2" });

    render(
      <InlineStepEditor
        changeSetId="cs_1"
        stepKey="step_4"
        args={{ body: "Hello there" }}
        revision={1}
        planHash="plan-v1"
        onSave={onSave}
      />,
    );

    await user.clear(screen.getByLabelText("body"));
    await user.type(screen.getByLabelText("body"), "Refund confirmed");
    await user.click(screen.getByRole("button", { name: "Save step" }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({
        args: { body: "Refund confirmed" },
      });
    });

    expect(await screen.findByText(/planHash changed/i)).toBeInTheDocument();
    expect(screen.getByText("v2")).toBeInTheDocument();
    expect(screen.getByText("v1")).toBeInTheDocument();
  });

  it("toggles the omitted flag", async () => {
    const user = userEvent.setup();
    const onSave = vi.fn().mockResolvedValue(undefined);

    render(
      <InlineStepEditor
        changeSetId="cs_1"
        stepKey="step_4"
        args={{ body: "Hello there" }}
        revision={1}
        planHash="plan-v1"
        onSave={onSave}
      />,
    );

    await user.click(screen.getByLabelText("Omit step_4"));
    await user.click(screen.getByRole("button", { name: "Save step" }));

    await waitFor(() => {
      expect(onSave).toHaveBeenCalledWith({ omitted: true });
    });
  });

  it("saves through the ambient transport", async () => {
    const user = userEvent.setup();
    const updateStepArgs = vi.fn().mockResolvedValue({ revision: 2, planHash: "plan-v2" });

    const { SiktoTransportProvider } = await import("../transport");
    const transport = { listChangeSets: async () => [], updateStepArgs };

    render(
      <SiktoTransportProvider transport={transport}>
        <InlineStepEditor
          changeSetId="cs_1"
          stepKey="step_4"
          args={{ body: "Hello there" }}
          revision={1}
          planHash="plan-v1"
        />
      </SiktoTransportProvider>,
    );

    await user.clear(screen.getByLabelText("body"));
    await user.type(screen.getByLabelText("body"), "Updated");
    await user.click(screen.getByRole("button", { name: "Save step" }));

    await waitFor(() => {
      expect(updateStepArgs).toHaveBeenCalledWith("cs_1", "step_4", {
        args: { body: "Updated" },
      });
    });
  });

  it("disables saving when no persistence path exists", () => {
    render(
      <InlineStepEditor
        changeSetId="cs_1"
        stepKey="step_4"
        args={{ body: "Hello there" }}
        revision={1}
        planHash="plan-v1"
      />,
    );

    expect(screen.getByRole("button", { name: "Save step" })).toBeDisabled();
  });
});
