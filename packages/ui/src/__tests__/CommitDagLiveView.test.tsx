import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { CommitDagLiveView } from "../components/CommitDagLiveView";
import type { DagStep } from "../models";

const steps: DagStep[] = [
  {
    stepKey: "step_2",
    orderIndex: 2,
    connector: "linear",
    action: "issues.update",
    reversibilityTier: "REVERSIBLE",
    status: "SUCCEEDED",
    dependsOnStepKeys: ["step_1"],
    productionResourceId: "re_live_1111",
  },
  {
    stepKey: "step_1",
    orderIndex: 1,
    connector: "stripe",
    action: "subscriptions.update",
    reversibilityTier: "REVERSIBLE",
    status: "SUCCEEDED",
    dependsOnStepKeys: [],
    productionResourceId: "re_live_0001",
  },
  {
    stepKey: "step_3",
    orderIndex: 3,
    connector: "stripe",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    status: "DISPATCHING",
    dependsOnStepKeys: ["step_1"],
    symbolicHandle: "staged://stripe/refund/01JABC",
    errorSummary: "waiting for provider",
  },
];

describe("CommitDagLiveView", () => {
  it("renders the steps in execution order", () => {
    const { container } = render(<CommitDagLiveView steps={steps} />);

    const rendered = Array.from(container.querySelectorAll("[data-step-key]")).map(
      (node) => node.getAttribute("data-step-key"),
    );
    expect(rendered).toEqual(["step_1", "step_2", "step_3"]);
  });

  it("renders the status of every step", () => {
    const { container } = render(<CommitDagLiveView steps={steps} />);

    expect(container.querySelector('[data-step-status="SUCCEEDED"]')).toBeInTheDocument();
    expect(container.querySelector('[data-step-status="DISPATCHING"]')).toBeInTheDocument();
  });

  it("shows the symbolic handle and its production resolution", () => {
    render(
      <CommitDagLiveView
        steps={steps}
        resolutions={[
          {
            stepKey: "step_3",
            from: "staged://stripe/refund/01JABC",
            to: "re_live_9918",
          },
        ]}
      />,
    );

    expect(screen.getByText("staged://stripe/refund/01JABC")).toBeInTheDocument();
    expect(screen.getByText("re_live_9918")).toBeInTheDocument();
  });

  it("renders the dependency edges and the error summary", () => {
    render(<CommitDagLiveView steps={steps} />);

    expect(screen.getAllByText("depends on step_1")).toHaveLength(2);
    expect(screen.getByText("waiting for provider")).toBeInTheDocument();
  });

  it("shows image and video output previews with their URLs", () => {
    const mediaSteps: DagStep[] = [
      {
        stepKey: "step_1",
        orderIndex: 1,
        connector: "hedra",
        action: "hedra.video.generate",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        status: "SUCCEEDED",
        dependsOnStepKeys: [],
        hedraJobId: "job_video_1",
        hedraJobStatus: "COMPLETED",
        outputUrl: "https://cdn.example/output.mp4",
        outputContentType: "video/mp4",
      },
      {
        stepKey: "step_2",
        orderIndex: 2,
        connector: "hedra",
        action: "hedra.image.generate",
        reversibilityTier: "IRREVERSIBLE_OUTBOX",
        status: "SUCCEEDED",
        dependsOnStepKeys: ["step_1"],
        hedraJobId: "job_image_1",
        hedraJobStatus: "COMPLETED",
        outputUrl: "https://cdn.example/cover.png",
        outputContentType: "image/png",
      },
    ];
    const { container } = render(
      <CommitDagLiveView steps={mediaSteps} />,
    );

    const video = container.querySelector("video");
    expect(video).not.toBeNull();
    expect(video?.getAttribute("src")).toBe("https://cdn.example/output.mp4");
    const image = container.querySelector("img");
    expect(image).not.toBeNull();
    expect(image?.getAttribute("src")).toBe("https://cdn.example/cover.png");
    expect(
      container.querySelector('[data-output-kind="video"]')?.getAttribute("data-output-url"),
    ).toBe("https://cdn.example/output.mp4");
    expect(
      container.querySelector('[data-output-kind="image"]')?.getAttribute("data-output-url"),
    ).toBe("https://cdn.example/cover.png");
    expect(screen.getByText("https://cdn.example/output.mp4")).toBeInTheDocument();
    expect(screen.getByText("https://cdn.example/cover.png")).toBeInTheDocument();
  });

  it("infers the preview kind from the URL when no content type is set", () => {
    const { container } = render(
      <CommitDagLiveView
        steps={[
          {
            stepKey: "step_1",
            orderIndex: 1,
            connector: "hedra",
            action: "hedra.image.generate",
            reversibilityTier: "IRREVERSIBLE_OUTBOX",
            status: "SUCCEEDED",
            dependsOnStepKeys: [],
            outputUrl: "https://cdn.example/generated.jpg",
          },
        ]}
      />,
    );
    expect(container.querySelector('img[src="https://cdn.example/generated.jpg"]')).not.toBeNull();
  });
});
