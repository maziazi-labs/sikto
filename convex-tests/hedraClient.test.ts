import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createHedraClient,
  HEDRA_API_BASE_URL,
  mapHedraStatusToError,
  parseRetryAfterHeader,
} from "../convex/lib/hedraClient.js";

const API_KEY = "key_id:secret_value";

function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

function recordingFetch(response: Response) {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  const fetchImpl = (async (input: RequestInfo | URL, init?: RequestInit) => {
    calls.push({ url: String(input), init: init ?? {} });
    return response;
  }) as unknown as typeof fetch;
  return { calls, fetchImpl };
}

describe("hedraClient.estimate", () => {
  it("POSTs to /v3/models/{model}/estimate with Key auth and returns 200 data", async () => {
    const { calls, fetchImpl } = recordingFetch(
      jsonResponse(200, {
        model: "gpt-image-2",
        cost: 0.02,
        list_cost: 0.025,
        discount_percent: 20,
        currency: "USD",
      }),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.estimate("gpt-image-2", {
      prompt: "An industrial inspection camera",
      quality: "medium",
    });

    expect(result).toEqual({
      ok: true,
      status: 200,
      data: {
        model: "gpt-image-2",
        cost: 0.02,
        list_cost: 0.025,
        discount_percent: 20,
        currency: "USD",
      },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(
      `${HEDRA_API_BASE_URL}/models/gpt-image-2/estimate`,
    );
    expect(calls[0]!.init.method).toBe("POST");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Authorization).toBe(`Key ${API_KEY}`);
    expect(headers["Content-Type"]).toBe("application/json");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      input: {
        prompt: "An industrial inspection camera",
        quality: "medium",
      },
    });
  });

  it("maps 401 to invalid_key without echoing the api key", async () => {
    const { fetchImpl } = recordingFetch(
      jsonResponse(401, {
        error: { code: "UNAUTHORIZED", message: "Invalid key." },
      }),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.estimate("gpt-image-2", { prompt: "x" });

    expect(result).toMatchObject({
      ok: false,
      error: "invalid_key",
      status: 401,
      message: "Invalid key.",
    });
    expect(JSON.stringify(result)).not.toContain(API_KEY);
    expect(JSON.stringify(result)).not.toContain("secret_value");
  });

  it("maps 402 INSUFFICIENT_BALANCE to insufficient_balance", async () => {
    const { fetchImpl } = recordingFetch(
      jsonResponse(402, {
        error: {
          code: "INSUFFICIENT_BALANCE",
          message: "Wallet balance is too low.",
          retryable: false,
        },
        trace_id: "trace-123",
      }),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.estimate("veo-3", { prompt: "x" });

    expect(result).toMatchObject({
      ok: false,
      error: "insufficient_balance",
      status: 402,
      upstreamCode: "INSUFFICIENT_BALANCE",
      message: "Wallet balance is too low.",
      traceId: "trace-123",
    });
  });

  it("maps 429 to rate_limited and reads Retry-After", async () => {
    const { fetchImpl } = recordingFetch(
      jsonResponse(
        429,
        {
          error: {
            code: "RESOURCE_EXHAUSTED",
            message: "Too many requests.",
            retry_after: 7,
          },
        },
        { "retry-after": "12" },
      ),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.estimate("veo-3", { prompt: "x" });

    expect(result).toMatchObject({
      ok: false,
      error: "rate_limited",
      status: 429,
      retryAfterSeconds: 12,
    });
  });
});

describe("hedraClient.submitJob", () => {
  it("POSTs to /v3/models/{model} with optional idempotency_key", async () => {
    const { calls, fetchImpl } = recordingFetch(
      jsonResponse(202, {
        job_id: "job_abc",
        model: "veo-3",
        status: "IN_QUEUE",
        status_url: "/v3/jobs/job_abc/status",
        result_url: "/v3/jobs/job_abc",
      }),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.submitJob(
      "veo-3",
      { prompt: "A camera moves around a rig", quality: "fast" },
      "idem-1",
    );

    expect(result).toMatchObject({
      ok: true,
      status: 202,
      data: { job_id: "job_abc", status: "IN_QUEUE" },
    });
    expect(calls[0]!.url).toBe(`${HEDRA_API_BASE_URL}/models/veo-3`);
    expect(calls[0]!.init.method).toBe("POST");
    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      input: { prompt: "A camera moves around a rig", quality: "fast" },
      idempotency_key: "idem-1",
    });
  });

  it("omits idempotency_key when none is supplied", async () => {
    const { calls, fetchImpl } = recordingFetch(
      jsonResponse(202, {
        job_id: "job_abc",
        model: "veo-3",
        status: "IN_QUEUE",
      }),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    await client.submitJob("veo-3", { prompt: "x" });

    expect(JSON.parse(String(calls[0]!.init.body))).toEqual({
      input: { prompt: "x" },
    });
  });

  it("returns insufficient_balance on a 402 submit", async () => {
    const { fetchImpl } = recordingFetch(
      jsonResponse(402, {
        error: {
          code: "INSUFFICIENT_BALANCE",
          message: "Add funds to your API wallet.",
        },
      }),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.submitJob("veo-3", { prompt: "x" });

    expect(result).toMatchObject({
      ok: false,
      error: "insufficient_balance",
      status: 402,
    });
  });
});

describe("hedraClient.getJob", () => {
  it("GETs /v3/jobs/{job_id} and returns the result envelope", async () => {
    const { calls, fetchImpl } = recordingFetch(
      jsonResponse(200, {
        job_id: "job_abc",
        model: "veo-3",
        quality: "fast",
        status: "COMPLETED",
        outputs: [
          {
            status: "COMPLETED",
            asset_id: "asset_1",
            url: "https://cdn.example/out.mp4",
            content_type: "video/mp4",
            duration_ms: 4000,
          },
        ],
        cost: 2,
        currency: "USD",
      }),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.getJob("job_abc");

    expect(result).toMatchObject({
      ok: true,
      status: 200,
      data: {
        job_id: "job_abc",
        status: "COMPLETED",
        cost: 2,
        currency: "USD",
      },
    });
    expect(calls[0]!.url).toBe(`${HEDRA_API_BASE_URL}/jobs/job_abc`);
    expect(calls[0]!.init.method).toBe("GET");
    expect(calls[0]!.init.body).toBeUndefined();
  });

  it("maps 404 to not_found", async () => {
    const { fetchImpl } = recordingFetch(
      jsonResponse(404, {
        error: { code: "NOT_FOUND", message: "Job not found." },
      }),
    );
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.getJob("job_missing");

    expect(result).toMatchObject({
      ok: false,
      error: "not_found",
      status: 404,
    });
  });
});

describe("hedraClient guards", () => {
  it("returns invalid_key before calling fetch when the key is blank", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return jsonResponse(200, {});
    }) as unknown as typeof fetch;
    const client = createHedraClient({ apiKey: "   ", fetch: fetchImpl });

    const result = await client.estimate("gpt-image-2", {});

    expect(result).toMatchObject({ ok: false, error: "invalid_key" });
    expect(called).toBe(false);
  });

  it("rejects a non-object input without calling fetch", async () => {
    let called = false;
    const fetchImpl = (async () => {
      called = true;
      return jsonResponse(200, {});
    }) as unknown as typeof fetch;
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.estimate("gpt-image-2", [] as never);

    expect(result).toMatchObject({ ok: false, error: "invalid_request" });
    expect(called).toBe(false);
  });

  it("maps a thrown fetch to network_error with a fixed message", async () => {
    const fetchImpl = (async () => {
      throw new Error(`socket hang up while sending ${API_KEY}`);
    }) as unknown as typeof fetch;
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.estimate("gpt-image-2", {});

    expect(result).toMatchObject({
      ok: false,
      error: "network_error",
      message: "Hedra request failed before a response was received.",
    });
    expect(JSON.stringify(result)).not.toContain(API_KEY);
  });

  it("parses Retry-After as delay-seconds or an HTTP-date", () => {
    const now = Date.UTC(2026, 11, 26, 12, 0, 0);
    expect(parseRetryAfterHeader("12", now)).toBe(12);
    expect(parseRetryAfterHeader(" 0 ", now)).toBe(0);
    expect(parseRetryAfterHeader("Sat, 26 Dec 2026 12:00:30 GMT", now)).toBe(
      30,
    );
    expect(parseRetryAfterHeader("Sat, 26 Dec 2026 11:59:30 GMT", now)).toBe(0);
    expect(parseRetryAfterHeader("not-a-date", now)).toBeUndefined();
    expect(parseRetryAfterHeader(null, now)).toBeUndefined();
  });

  it("maps 200 with an unexpected body to invalid_response", async () => {
    const { fetchImpl } = recordingFetch(jsonResponse(200, { hello: "world" }));
    const client = createHedraClient({ apiKey: API_KEY, fetch: fetchImpl });

    const result = await client.estimate("gpt-image-2", {});

    expect(result).toMatchObject({ ok: false, error: "invalid_response" });
  });

  it("maps status codes consistently", () => {
    expect(mapHedraStatusToError(401)).toBe("invalid_key");
    expect(mapHedraStatusToError(402)).toBe("insufficient_balance");
    expect(mapHedraStatusToError(429)).toBe("rate_limited");
    expect(mapHedraStatusToError(400)).toBe("invalid_request");
    expect(mapHedraStatusToError(500)).toBe("server_error");
  });
});

describe("convex hedra actions", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("hedra:estimate reads the injected global fetch and passes through the typed result", async () => {
    const calls: string[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: RequestInfo | URL) => {
        calls.push(String(input));
        return jsonResponse(200, {
          model: "gpt-image-2",
          cost: 0.02,
          currency: "USD",
        });
      }),
    );
    const hedra = await import("../convex/hedra.js");
    const handler = (hedra.estimate as unknown as {
      _handler: (ctx: unknown, args: unknown) => Promise<unknown>;
    })._handler;

    const result = await handler(
      {},
      { apiKey: API_KEY, model: "gpt-image-2", input: { prompt: "x" } },
    );

    expect(result).toMatchObject({
      ok: true,
      data: { model: "gpt-image-2", cost: 0.02, currency: "USD" },
    });
    expect(calls[0]).toBe(`${HEDRA_API_BASE_URL}/models/gpt-image-2/estimate`);
  });
});
