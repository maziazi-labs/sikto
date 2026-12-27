import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { useState } from "react";
import { afterEach, describe, expect, it, vi } from "vitest";

import { MoneyValue } from "../components/MoneyValue";
import { StepRail } from "../components/StepRail";
import { ThreeWayConflictModal } from "../components/ThreeWayConflictModal";
import type { DagStep } from "../models";

/** Provide WAAPI and matchMedia before the modules under test are imported. */
const motionEnv = vi.hoisted(() => {
  let reduced = false;
  const listeners = new Set<() => void>();
  class FakeKeyframeEffect {
    onfinish: (() => void) | null = null;
    constructor(
      public target: unknown,
      public keyframes: unknown,
      public options: unknown,
    ) {}
    getTiming() {
      return { duration: 260 };
    }
    getComputedTiming() {
      return { duration: 260, progress: 1 };
    }
  }
  class FakeAnimation {
    ready = Promise.resolve();
    finished = Promise.resolve();
    playState = "finished";
    currentTime = 260;
    startTime = 0;
    playbackRate = 1;
    onfinish: (() => void) | null = null;
    oncancel: (() => void) | null = null;
    effect: FakeKeyframeEffect;
    constructor(effect?: FakeKeyframeEffect) {
      this.effect = effect ?? new FakeKeyframeEffect(null, null, null);
    }
    cancel() {}
    play() {}
    pause() {}
    finish() {}
    persist() {}
    commitStyles() {}
    updatePlaybackRate() {}
    addEventListener() {}
    removeEventListener() {}
  }
  Object.defineProperty(globalThis, "Animation", {
    configurable: true,
    value: FakeAnimation,
  });
  Object.defineProperty(globalThis, "KeyframeEffect", {
    configurable: true,
    value: FakeKeyframeEffect,
  });
  Object.defineProperty(Element.prototype, "animate", {
    configurable: true,
    value: () => new FakeAnimation(),
  });
  window.matchMedia = ((query: string) => ({
    matches: query.includes("prefers-reduced-motion") && reduced,
    media: query,
    addEventListener: (_type: string, cb: () => void) => {
      listeners.add(cb);
    },
    removeEventListener: (_type: string, cb: () => void) => {
      listeners.delete(cb);
    },
  })) as typeof window.matchMedia;
  return {
    setReduced(value: boolean) {
      reduced = value;
      for (const cb of listeners) cb();
    },
  };
});

function step(
  stepKey: string,
  orderIndex: number,
  status: DagStep["status"],
): DagStep {
  return {
    stepKey,
    orderIndex,
    connector: "stripe",
    action: "refunds.create",
    reversibilityTier: "IRREVERSIBLE_OUTBOX",
    status,
    dependsOnStepKeys: [],
  };
}

function ModalWithOpener() {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}>
        Open conflict
      </button>
      <ThreeWayConflictModal
        open={open}
        changeSetId="cs_1"
        stepKey="step_3"
        rows={[
          {
            field: "amount_refunded",
            snapshotAgentValue: "$0.00",
            productionValue: "$99.00",
            agentPlanValue: "Refund $99.00",
            drifted: true,
          },
        ]}
        onClose={() => setOpen(false)}
      />
    </>
  );
}

afterEach(() => {
  act(() => motionEnv.setReduced(false));
});

describe("MoneyValue", () => {
  it("renders plain readable text when the custom element is unavailable", () => {
    const { rerender } = render(<MoneyValue value="$99" />);
    expect(screen.getByText("$99")).toBeInTheDocument();
    expect(document.querySelector("number-flow")).toBeNull();

    rerender(<MoneyValue value="$1,250.50" />);
    expect(screen.getByText("$1,250.50")).toBeInTheDocument();
    rerender(<MoneyValue value="Nothing changed" />);
    expect(screen.getByText("Nothing changed")).toBeInTheDocument();
  });

  it("renders plain readable text with reduced motion", () => {
    act(() => motionEnv.setReduced(true));
    render(<MoneyValue value="$99" />);
    expect(screen.getByText("$99")).toBeInTheDocument();
    expect(document.querySelector("number-flow")).toBeNull();
  });
});

describe("StepRail motion", () => {
  it("draws the beam from real step status, never from a timer", () => {
    const { container } = render(
      <StepRail
        steps={[
          step("step_1", 1, "SUCCEEDED"),
          step("step_2", 2, "DISPATCHING"),
          step("step_3", 3, "FAILED"),
          step("step_4", 4, "STAGED"),
        ]}
      />,
    );

    const rail = (key: string) =>
      container.querySelector(`[data-rail-step="${key}"] > span`) as HTMLElement;
    expect(rail("step_1").className).toContain("bg-ink-primary");
    expect(rail("step_1").className).toContain("scale-y-100");
    expect(rail("step_2").className).toContain("bg-role-agent");
    expect(rail("step_3").className).toContain("bg-role-permanent");
    expect(rail("step_4").className).toContain("scale-y-0");
    expect(
      container.querySelector('[data-rail-step="step_2"]'),
    ).toHaveAttribute("data-rail-status", "DISPATCHING");
  });
});

describe("ThreeWayConflictModal motion", () => {
  it("applies Motion animation when movement is allowed", async () => {
    const user = userEvent.setup();
    render(<ModalWithOpener />);

    await user.click(screen.getByRole("button", { name: "Open conflict" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.getAttribute("style")).toContain("opacity");
  });

  it("shows the dialog without movement or transition when reduced motion is on", async () => {
    act(() => motionEnv.setReduced(true));
    const user = userEvent.setup();
    render(<ModalWithOpener />);

    await user.click(screen.getByRole("button", { name: "Open conflict" }));
    const dialog = await screen.findByRole("dialog");
    expect(dialog.getAttribute("style") ?? "").not.toContain("opacity");

    await user.click(screen.getByRole("button", { name: "Decide later" }));
    expect(screen.queryByRole("dialog")).not.toBeInTheDocument();
  });
});
