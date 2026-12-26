/**
 * Hedra v3 API client.
 *
 * Endpoints and auth header confirmed against
 * https://www.hedra.com/docs/llms.txt:
 *   - `POST https://api.hedra.com/v3/models/{model}/estimate`
 *   - `POST https://api.hedra.com/v3/models/{model}`
 *   - `GET  https://api.hedra.com/v3/jobs/{job_id}`
 *   - Direct HTTP auth: `Authorization: Key <key_id>:<secret>`
 *
 * The API key lives only in this client's closure and in the `Authorization`
 * header of each request. It is never copied into a result, an error message,
 * or a log line. `fetch` is injectable so tests run offline.
 */

export const HEDRA_API_BASE_URL = "https://api.hedra.com/v3";

export type HedraJobStatus =
  | "IN_QUEUE"
  | "IN_PROGRESS"
  | "COMPLETED"
  | "FAILED";

export interface HedraEstimateResponse {
  /** The resolved model id this estimate prices. */
  model: string;
  /** Price of submitting the request's `input`, in `currency`. */
  cost: number;
  /** List price before any negotiated discount. */
  list_cost?: number | null;
  /** Negotiated percentage off the list price, when one applies. */
  discount_percent?: number | null;
  /** ISO-4217 currency code for `cost`. */
  currency: string;
}

export interface HedraSubmitResponse {
  job_id: string;
  model: string;
  status: HedraJobStatus;
  status_url: string;
  result_url: string;
  estimated_completion_at?: string | null;
}

export interface HedraErrorEnvelope {
  code: string;
  message: string;
  retryable?: boolean;
  retry_after?: number | null;
  type?: string;
}

export interface HedraJobOutput {
  status?: string;
  asset_id?: string | null;
  voice_id?: string | null;
  url?: string | null;
  expires_at?: string | null;
  content_type?: string | null;
  width?: number | null;
  height?: number | null;
  duration_ms?: number | null;
  fps?: number | null;
  error?: HedraErrorEnvelope | null;
}

export interface HedraJobResult {
  job_id: string;
  model: string;
  quality?: string | null;
  status: HedraJobStatus;
  prompt?: string | null;
  outputs?: HedraJobOutput[];
  error?: HedraErrorEnvelope | null;
  cost?: number | null;
  currency?: string | null;
}

export type HedraClientErrorCode =
  | "invalid_key"
  | "insufficient_balance"
  | "rate_limited"
  | "invalid_request"
  | "forbidden"
  | "not_found"
  | "server_error"
  | "http_error"
  | "network_error"
  | "invalid_response";

/** Typed failure: the Hedra API key is never echoed here. */
export interface HedraClientError {
  ok: false;
  error: HedraClientErrorCode;
  status: number | null;
  message: string;
  upstreamCode?: string;
  retryAfterSeconds?: number;
  traceId?: string;
}

export interface HedraClientSuccess<T> {
  ok: true;
  status: number;
  data: T;
}

export type HedraClientResult<T> =
  | HedraClientSuccess<T>
  | HedraClientError;

export interface HedraClientOptions {
  apiKey: string;
  /** Injected for offline tests; defaults to the runtime `fetch`. */
  fetch?: typeof fetch;
  /** Injected for tests; defaults to {@link HEDRA_API_BASE_URL}. */
  baseUrl?: string;
}

export interface HedraClient {
  estimate(
    model: string,
    input?: Record<string, unknown>,
  ): Promise<HedraClientResult<HedraEstimateResponse>>;
  submitJob(
    model: string,
    input: Record<string, unknown>,
    idempotencyKey?: string,
  ): Promise<HedraClientResult<HedraSubmitResponse>>;
  getJob(jobId: string): Promise<HedraClientResult<HedraJobResult>>;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Map a Hedra HTTP status to the typed error code the UI branches on.
 * `402 INSUFFICIENT_BALANCE` is the paid-outbox failure.
 */
export function mapHedraStatusToError(status: number): HedraClientErrorCode {
  switch (status) {
    case 401:
      return "invalid_key";
    case 402:
      return "insufficient_balance";
    case 429:
      return "rate_limited";
    case 400:
    case 422:
      return "invalid_request";
    case 403:
      return "forbidden";
    case 404:
      return "not_found";
    default:
      return status >= 500 ? "server_error" : "http_error";
  }
}

function classifyHedraError(
  status: number,
  upstreamCode: string | undefined,
): HedraClientErrorCode {
  if (upstreamCode === "INSUFFICIENT_BALANCE") return "insufficient_balance";
  if (upstreamCode === "UNAUTHORIZED") return "invalid_key";
  if (upstreamCode === "RESOURCE_EXHAUSTED") return "rate_limited";
  return mapHedraStatusToError(status);
}

function isEstimateResponse(value: unknown): value is HedraEstimateResponse {
  return (
    isRecord(value) &&
    typeof value.model === "string" &&
    typeof value.cost === "number" &&
    typeof value.currency === "string"
  );
}

function isSubmitResponse(value: unknown): value is HedraSubmitResponse {
  return (
    isRecord(value) &&
    typeof value.job_id === "string" &&
    typeof value.model === "string" &&
    typeof value.status === "string"
  );
}

function isJobResult(value: unknown): value is HedraJobResult {
  return (
    isRecord(value) &&
    typeof value.job_id === "string" &&
    typeof value.model === "string" &&
    typeof value.status === "string"
  );
}

async function readJsonSafely(response: Response): Promise<unknown> {
  try {
    return await response.json();
  } catch {
    return undefined;
  }
}

/**
 * Parse a `Retry-After` header: either delay-seconds or an HTTP-date
 * (RFC 9110). Returns whole seconds from `nowMs`, or `undefined` when the
 * header is absent or malformed.
 */
export function parseRetryAfterHeader(
  value: string | null | undefined,
  nowMs: number = Date.now(),
): number | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  if (trimmed.length === 0) return undefined;
  const seconds = Number(trimmed);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds);
  const dateMs = Date.parse(trimmed);
  if (Number.isNaN(dateMs)) return undefined;
  return Math.max(0, Math.ceil((dateMs - nowMs) / 1000));
}

function readRetryAfterSeconds(
  response: Response,
  envelope: Record<string, unknown>,
  nowMs: number = Date.now(),
): number | undefined {
  const fromHeader = parseRetryAfterHeader(
    response.headers?.get("retry-after"),
    nowMs,
  );
  if (fromHeader !== undefined) return fromHeader;
  if (
    typeof envelope.retry_after === "number" &&
    Number.isFinite(envelope.retry_after) &&
    envelope.retry_after >= 0
  ) {
    return envelope.retry_after;
  }
  return undefined;
}

function buildHttpError(response: Response, body: unknown): HedraClientError {
  const envelope =
    isRecord(body) && isRecord(body.error) ? body.error : {};
  const upstreamCode =
    typeof envelope.code === "string" ? envelope.code : undefined;
  const message =
    typeof envelope.message === "string" && envelope.message.length > 0
      ? envelope.message
      : `Hedra API request failed with HTTP ${response.status}.`;
  const traceId =
    isRecord(body) && typeof body.trace_id === "string"
      ? body.trace_id
      : undefined;
  const result: HedraClientError = {
    ok: false,
    error: classifyHedraError(response.status, upstreamCode),
    status: response.status,
    message,
  };
  if (upstreamCode !== undefined) result.upstreamCode = upstreamCode;
  const retryAfterSeconds = readRetryAfterSeconds(response, envelope);
  if (retryAfterSeconds !== undefined) {
    result.retryAfterSeconds = retryAfterSeconds;
  }
  if (traceId !== undefined) result.traceId = traceId;
  return result;
}

function invalidKeyError(): HedraClientError {
  return {
    ok: false,
    error: "invalid_key",
    status: null,
    message: "A Hedra API key is required.",
  };
}

function invalidRequestError(message: string): HedraClientError {
  return { ok: false, error: "invalid_request", status: null, message };
}

export function createHedraClient(options: HedraClientOptions): HedraClient {
  const apiKey = typeof options.apiKey === "string" ? options.apiKey.trim() : "";
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const baseUrl = (options.baseUrl ?? HEDRA_API_BASE_URL).replace(/\/+$/, "");

  async function request<T>(
    url: string,
    method: "GET" | "POST",
    body: Record<string, unknown> | undefined,
    validate: (value: unknown) => value is T,
    label: string,
  ): Promise<HedraClientResult<T>> {
    if (apiKey.length === 0) return invalidKeyError();
    if (typeof fetchImpl !== "function") {
      return {
        ok: false,
        error: "network_error",
        status: null,
        message: "No fetch implementation is available.",
      };
    }

    const headers: Record<string, string> = {
      Authorization: `Key ${apiKey}`,
      Accept: "application/json",
    };
    if (body !== undefined) headers["Content-Type"] = "application/json";

    let response: Response;
    try {
      response = await fetchImpl(url, {
        method,
        headers,
        body: body === undefined ? undefined : JSON.stringify(body),
      });
    } catch {
      return {
        ok: false,
        error: "network_error",
        status: null,
        message: "Hedra request failed before a response was received.",
      };
    }

    const parsed = await readJsonSafely(response);
    if (!response.ok) return buildHttpError(response, parsed);
    if (!validate(parsed)) {
      return {
        ok: false,
        error: "invalid_response",
        status: response.status,
        message: `Hedra returned an unexpected ${label} response.`,
      };
    }
    return { ok: true, status: response.status, data: parsed };
  }

  return {
    estimate(model, input = {}) {
      if (typeof model !== "string" || model.trim().length === 0) {
        return Promise.resolve(
          invalidRequestError("A Hedra model id is required."),
        );
      }
      if (!isRecord(input)) {
        return Promise.resolve(
          invalidRequestError("Hedra estimate input must be an object."),
        );
      }
      return request(
        `${baseUrl}/models/${encodeURIComponent(model)}/estimate`,
        "POST",
        { input },
        isEstimateResponse,
        "estimate",
      );
    },

    submitJob(model, input, idempotencyKey) {
      if (typeof model !== "string" || model.trim().length === 0) {
        return Promise.resolve(
          invalidRequestError("A Hedra model id is required."),
        );
      }
      if (!isRecord(input)) {
        return Promise.resolve(
          invalidRequestError("Hedra submit input must be an object."),
        );
      }
      const body: Record<string, unknown> = { input };
      if (typeof idempotencyKey === "string" && idempotencyKey.trim().length > 0) {
        body.idempotency_key = idempotencyKey.trim();
      }
      return request(
        `${baseUrl}/models/${encodeURIComponent(model)}`,
        "POST",
        body,
        isSubmitResponse,
        "submit",
      );
    },

    getJob(jobId) {
      if (typeof jobId !== "string" || jobId.trim().length === 0) {
        return Promise.resolve(
          invalidRequestError("A Hedra job id is required."),
        );
      }
      return request(
        `${baseUrl}/jobs/${encodeURIComponent(jobId)}`,
        "GET",
        undefined,
        isJobResult,
        "job",
      );
    },
  };
}
