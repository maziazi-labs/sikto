import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import * as Sentry from "@sentry/node";

import {
  SENTRY_FLUSH_TIMEOUT_MS,
  captureStepFailure,
  type StepFailureContext,
} from "../convex/lib/sentryCapture.js";

vi.mock("@sentry/node", () => ({
  getClient: vi.fn(),
  init: vi.fn(),
  captureException: vi.fn(),
  flush: vi.fn(),
}));

const context: StepFailureContext = {
  orgId: "demo-org",
  changeSetId: "changeSets_1",
  executionRunId: "run_1",
  stepKey: "step_3",
  connector: "stripe",
  action: "refunds.create",
  attemptNonce: 1,
};

const mocked = vi.mocked(Sentry);

beforeEach(() => {
  vi.resetAllMocks();
  mocked.captureException.mockReturnValue("evt_0123456789abcdef");
  mocked.flush.mockResolvedValue(true);
  mocked.getClient.mockReturnValue(undefined);
});

afterEach(() => {
  delete process.env.SENTRY_DSN;
  delete process.env.SENTRY_ENVIRONMENT;
});

describe("captureStepFailure", () => {
  it("captures the error with step tags and flushes for 2s", async () => {
    const error = new Error("Simulated failure at step_3");
    const result = await captureStepFailure(error, context);

    expect(result).toEqual({ eventId: "evt_0123456789abcdef", delivered: true });
    expect(mocked.captureException).toHaveBeenCalledWith(
      error,
      expect.objectContaining({
        tags: expect.objectContaining({
          "sikto.step_key": "step_3",
          "sikto.connector": "stripe",
          "sikto.action": "refunds.create",
        }),
      }),
    );
    expect(SENTRY_FLUSH_TIMEOUT_MS).toBe(2000);
    expect(mocked.flush).toHaveBeenCalledWith(2000);
    // Flush strictly after capture so the event is in the queue.
    expect(mocked.captureException.mock.invocationCallOrder[0]).toBeLessThan(
      mocked.flush.mock.invocationCallOrder[0] as number,
    );
  });

  it("never attaches step args to the event", async () => {
    await captureStepFailure(new Error("boom"), context);
    const hint = mocked.captureException.mock.calls[0]?.[1];
    expect(JSON.stringify(hint)).not.toMatch(/maya@acme\.co|argsJson/);
  });

  it("initialises the SDK only when SENTRY_DSN is set", async () => {
    await captureStepFailure(new Error("no dsn"), context);
    expect(mocked.init).not.toHaveBeenCalled();

    process.env.SENTRY_DSN = "https://public@o0.ingest.sentry.io/1";
    process.env.SENTRY_ENVIRONMENT = "sandbox";
    await captureStepFailure(new Error("with dsn"), context);
    expect(mocked.init).toHaveBeenCalledTimes(1);
    expect(mocked.init).toHaveBeenCalledWith(
      expect.objectContaining({
        dsn: "https://public@o0.ingest.sentry.io/1",
        environment: "sandbox",
        defaultIntegrations: false,
      }),
    );
  });

  it("does not re-initialise when a client already exists", async () => {
    process.env.SENTRY_DSN = "https://public@o0.ingest.sentry.io/1";
    mocked.getClient.mockReturnValue({} as ReturnType<typeof Sentry.getClient>);
    await captureStepFailure(new Error("again"), context);
    expect(mocked.init).not.toHaveBeenCalled();
  });

  it("wraps non-Error throwables", async () => {
    await captureStepFailure("plain string", context);
    const captured = mocked.captureException.mock.calls[0]?.[0];
    expect(captured).toBeInstanceOf(Error);
    expect((captured as Error).message).toBe("plain string");
  });

  it("reports delivered=false when the flush times out", async () => {
    mocked.flush.mockResolvedValue(false);
    const result = await captureStepFailure(new Error("slow"), context);
    expect(result).toEqual({ eventId: "evt_0123456789abcdef", delivered: false });
  });

  it("swallows SDK failures instead of breaking the executor", async () => {
    mocked.captureException.mockImplementation(() => {
      throw new Error("sdk exploded");
    });
    await expect(captureStepFailure(new Error("x"), context)).resolves.toEqual({
      eventId: undefined,
      delivered: false,
    });
  });
});
