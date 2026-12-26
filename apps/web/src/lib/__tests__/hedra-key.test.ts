import { readFile } from "node:fs/promises";
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  browserSessionStorage,
  clearHedraKey,
  connectHedraKey,
  createHedraEstimateInvoker,
  describeHedraPlanCost,
  HEDRA_KEY_STORAGE_KEY,
  HEDRA_VALIDATION_INPUT,
  HEDRA_VALIDATION_MODEL,
  hedraKeyErrorMessage,
  readHedraKey,
  saveHedraKey,
  validateHedraKey,
  type HedraEstimateActionResult,
  type HedraSessionStorage,
} from "../hedra-key.js";
import {
  createSentryBeforeSend,
  isSensitiveSentryField,
  scrubSentryEvent,
} from "../sentry-scrub.js";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: HedraSessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
    removeItem: (key) => {
      values.delete(key);
    },
  };
  return { storage, values };
}

const ESTIMATE = {
  model: "gpt-image-2",
  cost: 0.02,
  currency: "USD",
};

function okResult(): HedraEstimateActionResult {
  return { ok: true, status: 200, data: ESTIMATE };
}

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("Hedra sessionStorage key", () => {
  it("saves, reads, and clears the key only in the supplied session storage", () => {
    const { storage, values } = memoryStorage();

    expect(readHedraKey(storage)).toBeNull();
    expect(saveHedraKey("  key_id:secret  ", storage)).toBe(true);
    expect(values.get(HEDRA_KEY_STORAGE_KEY)).toBe("key_id:secret");
    expect(readHedraKey(storage)).toBe("key_id:secret");

    clearHedraKey(storage);
    expect(values.has(HEDRA_KEY_STORAGE_KEY)).toBe(false);
    expect(readHedraKey(storage)).toBeNull();
  });

  it("uses window.sessionStorage and never touches localStorage", () => {
    const session = memoryStorage();
    const local = memoryStorage();
    vi.stubGlobal("window", {
      sessionStorage: session.storage,
      localStorage: local.storage,
    });

    expect(browserSessionStorage()).toBe(session.storage);
    expect(saveHedraKey("key_id:secret")).toBe(true);
    expect(session.values.get(HEDRA_KEY_STORAGE_KEY)).toBe("key_id:secret");
    expect(local.values.size).toBe(0);

    expect(readHedraKey()).toBe("key_id:secret");
    clearHedraKey();
    expect(readHedraKey()).toBeNull();
    expect(local.values.size).toBe(0);
  });

  it("rejects blank keys and returns false when storage is unavailable", () => {
    const { storage, values } = memoryStorage();
    expect(saveHedraKey("   ", storage)).toBe(false);
    expect(saveHedraKey("key_id:secret", null)).toBe(false);
    expect(values.size).toBe(0);
    expect(readHedraKey(null)).toBeNull();
  });
});

describe("Hedra key validation through hedra:estimate", () => {
  it("calls hedra:estimate with the candidate key and validation model, then stores it on success", async () => {
    const { storage, values } = memoryStorage();
    const calls: unknown[] = [];
    const invokeEstimate = vi.fn(async (args: unknown) => {
      calls.push(args);
      return okResult();
    });

    const result = await connectHedraKey(
      "  key_id:secret  ",
      invokeEstimate,
      storage,
    );

    expect(result).toEqual({ ok: true, estimate: ESTIMATE });
    expect(invokeEstimate).toHaveBeenCalledTimes(1);
    expect(calls[0]).toEqual({
      apiKey: "key_id:secret",
      model: HEDRA_VALIDATION_MODEL,
      input: HEDRA_VALIDATION_INPUT,
    });
    expect(values.get(HEDRA_KEY_STORAGE_KEY)).toBe("key_id:secret");
  });

  it("maps 401, 402, and 429 results and never stores a rejected key", async () => {
    const cases: Array<[string, string]> = [
      ["invalid_key", "Hedra rejected this API key"],
      ["insufficient_balance", "no balance"],
      ["rate_limited", "rate-limited"],
    ];
    for (const [error, message] of cases) {
      const { storage, values } = memoryStorage();
      const result = await connectHedraKey(
        "key_id:secret",
        async () => ({
          ok: false,
          status: 0,
          error,
          message: "upstream message",
        }),
        storage,
      );
      expect(result.ok).toBe(false);
      if (!result.ok) {
        expect(result.error).toBe(error);
        expect(result.message).toContain(message);
      }
      expect(values.size).toBe(0);
    }
  });

  it("returns a fixed network_error message when the invoker throws", async () => {
    const { storage, values } = memoryStorage();
    const result = await connectHedraKey(
      "key_id:secret",
      async () => {
        throw new Error("socket hang up while sending key_id:secret");
      },
      storage,
    );

    expect(result).toMatchObject({
      ok: false,
      error: "network_error",
      message: "Could not reach Hedra. Check your connection and try again.",
    });
    expect(JSON.stringify(result)).not.toContain("key_id:secret");
    expect(values.size).toBe(0);
  });

  it("rejects a blank key before calling hedra:estimate", async () => {
    const invokeEstimate = vi.fn(async () => okResult());
    const result = await validateHedraKey("   ", invokeEstimate);
    expect(result).toMatchObject({
      ok: false,
      error: "invalid_key",
      message: "Paste your Hedra API key first.",
    });
    expect(invokeEstimate).not.toHaveBeenCalled();
  });

  it("maps missing or malformed estimate data to invalid_response", async () => {
    const result = await validateHedraKey("key_id:secret", async () => ({
      ok: true,
      status: 200,
      data: { model: "gpt-image-2" } as never,
    }));
    expect(result).toMatchObject({
      ok: false,
      error: "invalid_response",
    });
  });

  it("uses the upstream message for unknown error codes", () => {
    expect(
      hedraKeyErrorMessage({
        ok: false,
        error: "server_error",
        message: "Hedra is unavailable.",
      }),
    ).toBe("Hedra is unavailable.");
  });

  it("createHedraEstimateInvoker calls the hedra:estimate Convex action", async () => {
    const calls: Array<{ url: string; body: unknown }> = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
        calls.push({
          url: String(input),
          body: init?.body ? JSON.parse(String(init.body)) : undefined,
        });
        return new Response(
          JSON.stringify({ status: "success", value: okResult() }),
          {
            status: 200,
            headers: { "content-type": "application/json" },
          },
        );
      }),
    );
    const invoker = createHedraEstimateInvoker("https://example.convex.cloud");
    const result = await invoker({
      apiKey: "key_id:secret",
      model: HEDRA_VALIDATION_MODEL,
      input: HEDRA_VALIDATION_INPUT,
    });

    expect(result).toEqual(okResult());
    expect(calls[0]!.url).toBe("https://example.convex.cloud/api/action");
    expect(calls[0]!.body).toMatchObject({
      path: "hedra:estimate",
      args: [
        {
          apiKey: "key_id:secret",
          model: HEDRA_VALIDATION_MODEL,
          input: HEDRA_VALIDATION_INPUT,
        },
      ],
    });
  });
});

describe("plan cost labelling", () => {
  it("keeps a fixture plan cost labelled simulated in Live mode", () => {
    const display = describeHedraPlanCost({
      mode: "live",
      planCostUsd: 3.17,
      probeEstimate: { model: "gpt-image-2", cost: 0.02, currency: "USD" },
      planCostIsLive: false,
    });

    expect(display.estimatedCostUsd).toBe(3.17);
    expect(display.priceSource).toBe("simulated");
    expect(display.priceLabel).toBe("simulated price");
    expect(display.costNote).toBe("simulated price");
    expect(display.costNote).not.toContain("live");
    expect(display.connectionCheckEstimate).toBe(
      "Connection check estimate: $0.02 USD (gpt-image-2)",
    );
  });

  it("only labels the diff live when the plan cost itself came from live estimates", () => {
    const display = describeHedraPlanCost({
      mode: "live",
      planCostUsd: 4.3,
      probeEstimate: { model: "gpt-image-2", cost: 0.02, currency: "USD" },
      planCostIsLive: true,
    });

    expect(display.estimatedCostUsd).toBe(4.3);
    expect(display.priceSource).toBe("live");
    expect(display.costNote).toBe("live Hedra estimate");
    expect(display.connectionCheckEstimate).toContain(
      "Connection check estimate",
    );
  });

  it("never shows a connection check in Simulated mode", () => {
    const display = describeHedraPlanCost({
      mode: "simulated",
      planCostUsd: 3.17,
      probeEstimate: { model: "gpt-image-2", cost: 0.02, currency: "USD" },
    });

    expect(display.priceSource).toBe("simulated");
    expect(display.connectionCheckEstimate).toBeNull();
  });

  it("wires the plan cost helper into the semantic diff", async () => {
    const home = await readFile(
      new URL("../../components/home-screen.tsx", import.meta.url),
      "utf8",
    );
    expect(home).toContain("describeHedraPlanCost");
    expect(home).toContain("planCostIsLive: false");
    expect(home).not.toContain(
      "live Hedra estimate ${formatUsd(hedra.estimate.cost)",
    );
  });
});

describe("Sentry beforeSend scrubbing", () => {
  it("removes hedraApiKey and Authorization headers from an event", () => {
    const event = {
      message: "boom",
      extra: {
        hedraApiKey: "key_id:secret_value",
        apiKey: "another-secret",
        api_key: "another-secret",
        safe: "kept",
      },
      request: {
        headers: {
          Authorization: "Key key_id:secret_value",
          authorization: "Bearer another-secret",
          "X-Api-Key": "another-secret",
          "Content-Type": "application/json",
        },
      },
      contexts: {
        hedra: { hedraKey: "key_id:secret_value", model: "gpt-image-2" },
      },
      breadcrumbs: [
        {
          category: "fetch",
          data: {
            authorization: "Authorization: Key key_id:secret_value",
            url: "https://api.hedra.com/v3/models/gpt-image-2/estimate",
          },
        },
      ],
    };

    const clean = scrubSentryEvent(event) as typeof event;

    expect(clean.message).toBe("boom");
    expect(clean.extra.hedraApiKey).toBeUndefined();
    expect(clean.extra.apiKey).toBeUndefined();
    expect(clean.extra.api_key).toBeUndefined();
    expect(clean.extra.safe).toBe("kept");
    expect(clean.request.headers.Authorization).toBeUndefined();
    expect(clean.request.headers.authorization).toBeUndefined();
    expect(clean.request.headers["X-Api-Key"]).toBeUndefined();
    expect(clean.request.headers["Content-Type"]).toBe("application/json");
    expect((clean.contexts.hedra as Record<string, unknown>).hedraKey).toBeUndefined();
    expect((clean.contexts.hedra as Record<string, unknown>).model).toBe("gpt-image-2");
    expect(clean.breadcrumbs[0]!.data.authorization).toBeUndefined();
    expect(clean.breadcrumbs[0]!.data.url).toContain("api.hedra.com");

    const serialized = JSON.stringify(clean);
    expect(serialized).not.toContain("secret_value");
    expect(serialized).not.toContain("another-secret");
    // The original event is not mutated.
    expect(event.extra.hedraApiKey).toBe("key_id:secret_value");
  });

  it("filters Authorization pairs from header arrays", () => {
    const event = {
      request: {
        headers: [
          ["Authorization", "Key key_id:secret_value"],
          ["Content-Type", "application/json"],
          ["X-Api-Key", "another-secret"],
        ],
      },
    };
    const clean = scrubSentryEvent(event) as typeof event;
    expect(clean.request.headers).toEqual([["Content-Type", "application/json"]]);
  });

  it("matches field names conservatively", () => {
    expect(isSensitiveSentryField("hedraApiKey")).toBe(true);
    expect(isSensitiveSentryField("Authorization")).toBe(true);
    expect(isSensitiveSentryField("x-api-key")).toBe(true);
    expect(isSensitiveSentryField("api_key")).toBe(true);
    expect(isSensitiveSentryField("token")).toBe(true);
    expect(isSensitiveSentryField("password")).toBe(true);
    expect(isSensitiveSentryField("cookie")).toBe(true);
    expect(isSensitiveSentryField("cookies")).toBe(true);
    expect(isSensitiveSentryField("Content-Type")).toBe(false);
    expect(isSensitiveSentryField("model")).toBe(false);
    expect(isSensitiveSentryField("monkey")).toBe(false);
  });

  it("createSentryBeforeSend returns a sanitized event", () => {
    const beforeSend = createSentryBeforeSend();
    const clean = beforeSend({
      extra: { hedraApiKey: "key_id:secret_value", ok: 1 },
    }) as { extra: Record<string, unknown> };
    expect(clean.extra).toEqual({ ok: 1 });
  });

  it("is wired into both the server bootstrap and the client entry", async () => {
    const [server, client] = await Promise.all([
      readFile(new URL("../../../instrument.server.mjs", import.meta.url), "utf8"),
      readFile(new URL("../../client.tsx", import.meta.url), "utf8"),
    ]);
    for (const source of [server, client]) {
      expect(source).toContain("beforeSend");
      expect(source).toContain("createSentryBeforeSend");
    }
  });
});
