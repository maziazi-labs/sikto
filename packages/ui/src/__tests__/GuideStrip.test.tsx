import { act, fireEvent, render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import {
  GUIDE_HIDDEN_STORAGE_KEY,
  GUIDE_STEPS,
  GuideStrip,
} from "../components/GuideStrip";
import type { SiktoRealtimeEvent, SiktoTransport } from "../transport";

function createFakeTransport() {
  const listeners = new Set<(event: SiktoRealtimeEvent) => void>();
  const transport: Pick<SiktoTransport, "subscribe"> = {
    subscribe(listener) {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
  return {
    transport,
    emit(event: SiktoRealtimeEvent) {
      for (const listener of listeners) listener(event);
    },
  };
}

function guideSteps() {
  return screen.getByRole("list", { name: "Guide steps" });
}

describe("GuideStrip", () => {
  beforeEach(() => {
    window.sessionStorage.clear();
  });

  afterEach(() => {
    window.sessionStorage.clear();
  });

  it("shows the four steps, with step 1 done and step 2 current", () => {
    render(<GuideStrip changeSetId="cs_1" status="OPEN" />);

    const strip = screen.getByTestId("guide-strip");
    expect(strip).toHaveAttribute("data-guide-current", "2");

    const list = guideSteps();
    for (const label of GUIDE_STEPS) {
      expect(within(list).getByText(label)).toBeInTheDocument();
    }

    expect(list.querySelector('[data-guide-step="1"]')).toHaveAttribute(
      "data-guide-state",
      "done",
    );
    expect(list.querySelector('[data-guide-step="2"]')).toHaveAttribute(
      "data-guide-state",
      "current",
    );
    expect(list.querySelector('[data-guide-step="2"]')).toHaveAttribute(
      "aria-current",
      "step",
    );
    expect(list.querySelector('[data-guide-step="3"]')).toHaveAttribute(
      "data-guide-state",
      "upcoming",
    );
    expect(list.querySelector('[data-guide-step="4"]')).toHaveAttribute(
      "data-guide-state",
      "upcoming",
    );
  });

  it("advances to step 3 when a step of this pull request changes", () => {
    const fake = createFakeTransport();
    render(
      <GuideStrip
        changeSetId="cs_1"
        status="OPEN"
        transport={fake.transport}
      />,
    );

    act(() => {
      fake.emit({
        changeSetId: "cs_1",
        stepKey: "step_2",
        type: "STEP_STATUS",
      });
    });

    expect(screen.getByTestId("guide-strip")).toHaveAttribute(
      "data-guide-current",
      "3",
    );
    expect(guideSteps().querySelector('[data-guide-step="2"]')).toHaveAttribute(
      "data-guide-state",
      "done",
    );
  });

  it("advances to step 4 when the approve runs or settles a conflict", () => {
    const events: SiktoRealtimeEvent["type"][] = [
      "CONFLICT",
      "HANDLE_RESOLVED",
    ];
    for (const type of events) {
      const fake = createFakeTransport();
      const { unmount } = render(
        <GuideStrip
          changeSetId="cs_1"
          status="OPEN"
          transport={fake.transport}
        />,
      );

      act(() => {
        fake.emit({ changeSetId: "cs_1", type });
      });

      expect(screen.getByTestId("guide-strip")).toHaveAttribute(
        "data-guide-current",
        "4",
      );
      unmount();
    }
  });

  it("ignores transport events for another pull request", () => {
    const fake = createFakeTransport();
    render(
      <GuideStrip
        changeSetId="cs_1"
        status="OPEN"
        transport={fake.transport}
      />,
    );

    act(() => {
      fake.emit({ changeSetId: "cs_2", type: "CONFLICT" });
      fake.emit({
        changeSetId: "cs_2",
        stepKey: "step_2",
        type: "STEP_STATUS",
      });
    });

    expect(screen.getByTestId("guide-strip")).toHaveAttribute(
      "data-guide-current",
      "2",
    );
  });

  it("does not jump to step 4 on demo-control status events", () => {
    const fake = createFakeTransport();
    render(
      <GuideStrip
        changeSetId="cs_1"
        status="OPEN"
        transport={fake.transport}
      />,
    );

    act(() => {
      fake.emit({ changeSetId: "cs_1", type: "CHANGESET_STATUS" });
    });

    expect(screen.getByTestId("guide-strip")).toHaveAttribute(
      "data-guide-current",
      "2",
    );
  });

  it("hides when the visitor clicks Hide guide and stays hidden for the session", () => {
    const { unmount } = render(
      <GuideStrip changeSetId="cs_1" status="OPEN" />,
    );

    const hide = screen.getByRole("button", { name: "Hide guide" });
    hide.focus();
    expect(hide).toHaveFocus();
    fireEvent.click(hide);

    expect(screen.queryByTestId("guide-strip")).not.toBeInTheDocument();
    expect(window.sessionStorage.getItem(GUIDE_HIDDEN_STORAGE_KEY)).toBe("1");
    unmount();

    render(<GuideStrip changeSetId="cs_1" status="OPEN" />);
    expect(screen.queryByTestId("guide-strip")).not.toBeInTheDocument();
  });

  it("points step 3 at the wallet balance in the Hedra campaign", () => {
    render(
      <GuideStrip
        changeSetId="cs_1"
        status="OPEN"
        scenario="hedra"
        productionUrl="/production/session-1"
      />,
    );

    expect(screen.getByTestId("guide-strip")).toHaveAttribute(
      "data-production-target",
      "wallet",
    );
    const link = within(guideSteps()).getByRole("link", {
      name: /wallet balance/i,
    });
    expect(link).toHaveAttribute("href", "/production/session-1");
    expect(link).toHaveTextContent("Change production");
  });

  it("points step 3 at the refund in the Double-billing case", () => {
    render(
      <GuideStrip
        changeSetId="cs_1"
        status="OPEN"
        scenario="double-billing"
        productionUrl="/production/session-1"
      />,
    );

    expect(screen.getByTestId("guide-strip")).toHaveAttribute(
      "data-production-target",
      "refund",
    );
    expect(
      within(guideSteps()).getByRole("link", { name: /the refund/i }),
    ).toHaveTextContent("Change production");
  });

  it("starts further along when the plan or production already changed", () => {
    const { rerender } = render(
      <GuideStrip changeSetId="cs_1" status="OPEN" />,
    );
    rerender(
      <GuideStrip changeSetId="cs_1" status="OPEN" revision={2} />,
    );
    expect(screen.getByTestId("guide-strip")).toHaveAttribute(
      "data-guide-current",
      "3",
    );

    rerender(
      <GuideStrip
        changeSetId="cs_1"
        status="OPEN"
        revision={2}
        productionChanged
      />,
    );
    expect(screen.getByTestId("guide-strip")).toHaveAttribute(
      "data-guide-current",
      "4",
    );
  });

  it("stays out of the way when the pull request is merged, stopped or recovery", () => {
    const { unmount } = render(
      <GuideStrip changeSetId="cs_1" status="MERGED" />,
    );
    expect(screen.queryByTestId("guide-strip")).not.toBeInTheDocument();
    unmount();

    const stopped = render(
      <GuideStrip changeSetId="cs_1" status="CONFLICT" />,
    );
    expect(screen.queryByTestId("guide-strip")).not.toBeInTheDocument();
    stopped.unmount();

    render(
      <GuideStrip
        changeSetId="cs_1"
        status="OPEN"
        kind="RECOVERY"
      />,
    );
    expect(screen.queryByTestId("guide-strip")).not.toBeInTheDocument();
  });
});
