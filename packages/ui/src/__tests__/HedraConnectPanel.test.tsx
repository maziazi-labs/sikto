import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it, vi } from "vitest";

import { HedraConnectPanel } from "../components/HedraConnectPanel";

const SIMULATED_ESTIMATE = {
  model: "gpt-image-2",
  cost: 0.02,
  currency: "USD",
};

const LIVE_ESTIMATE = {
  model: "gpt-image-2",
  cost: 0.03,
  currency: "USD",
};

describe("HedraConnectPanel", () => {
  it("starts in Simulated mode with the fixture price label and plain-language key copy", () => {
    render(
      <HedraConnectPanel
        mode="simulated"
        simulatedEstimate={SIMULATED_ESTIMATE}
        onConnect={() => {}}
        onDisconnect={() => {}}
      />,
    );

    expect(screen.getByRole("region", { name: "Connect Hedra" })).toBeInTheDocument();
    expect(screen.getByText("Simulated")).toBeInTheDocument();
    expect(screen.getByLabelText("Hedra API key")).toBeInTheDocument();
    expect(screen.getByText(/sessionStorage/)).toBeInTheDocument();
    expect(screen.getByText(/never stored on a server, logged, or sent to Sentry/)).toBeInTheDocument();
    expect(screen.getByText(/charge your Hedra API wallet/)).toBeInTheDocument();
    expect(screen.getByText(/simulated price: \$0\.02 USD \(gpt-image-2\)/)).toBeInTheDocument();
    expect(screen.queryByRole("button", { name: "Disconnect" })).not.toBeInTheDocument();
  });

  it("validates the pasted key through onConnect and clears the input on success", async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn(async () => {});
    render(
      <HedraConnectPanel
        mode="simulated"
        onConnect={onConnect}
        onDisconnect={() => {}}
      />,
    );

    const input = screen.getByLabelText("Hedra API key") as HTMLInputElement;
    await user.type(input, "  key_id:secret_value  ");
    await user.click(screen.getByRole("button", { name: "Connect Hedra" }));

    expect(onConnect).toHaveBeenCalledTimes(1);
    expect(onConnect).toHaveBeenCalledWith("key_id:secret_value");
    expect(input.value).toBe("");
  });

  it("shows an error when connecting fails and does not pretend to be connected", async () => {
    const user = userEvent.setup();
    const onConnect = vi.fn(async () => {
      throw new Error("Hedra rejected this API key.");
    });
    render(
      <HedraConnectPanel
        mode="simulated"
        onConnect={onConnect}
        onDisconnect={() => {}}
      />,
    );

    await user.type(screen.getByLabelText("Hedra API key"), "bad:key");
    await user.click(screen.getByRole("button", { name: "Connect Hedra" }));

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Hedra rejected this API key.",
    );
    expect(screen.getByText("Simulated")).toBeInTheDocument();
  });

  it("renders Live (your key), the live estimate, and Disconnect", async () => {
    const user = userEvent.setup();
    const onDisconnect = vi.fn();
    render(
      <HedraConnectPanel
        mode="live"
        estimate={LIVE_ESTIMATE}
        onConnect={() => {}}
        onDisconnect={onDisconnect}
      />,
    );

    expect(screen.getByText("Live (your key)")).toBeInTheDocument();
    expect(screen.getByText(/Live estimate: \$0\.03 USD \(gpt-image-2\)/)).toBeInTheDocument();
    expect(screen.queryByLabelText("Hedra API key")).not.toBeInTheDocument();

    await user.click(screen.getByRole("button", { name: "Disconnect" }));
    expect(onDisconnect).toHaveBeenCalledTimes(1);
  });

  it("surfaces an externally provided error and disables actions while busy", () => {
    render(
      <HedraConnectPanel
        mode="simulated"
        busy
        error="Live Hedra estimates need VITE_CONVEX_URL to be configured."
        onConnect={() => {}}
        onDisconnect={() => {}}
      />,
    );

    expect(screen.getByRole("alert")).toHaveTextContent(
      "Live Hedra estimates need VITE_CONVEX_URL to be configured.",
    );
    expect(screen.getByRole("button", { name: "Connect Hedra" })).toBeDisabled();
    expect(screen.getByLabelText("Hedra API key")).toBeDisabled();
  });
});
