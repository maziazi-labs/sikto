/**
 * Browser-side Hedra API key handling.
 *
 * The visitor's key is kept in `sessionStorage` only (never `localStorage`,
 * cookies, or a Convex table), validated with the `hedra:estimate` Convex
 * action before it is saved, and cleared by "Disconnect". Every dependency is
 * injectable so tests run offline without a browser.
 */

import { useCallback, useEffect, useState } from "react";
import { ConvexHttpClient } from "convex/browser";
import { makeFunctionReference } from "convex/server";

/** sessionStorage key: scoped to this browser tab and cleared when it closes. */
export const HEDRA_KEY_STORAGE_KEY = "sikto.hedraApiKey";

/** The one image model used to validate a key through `hedra:estimate`. */
export const HEDRA_VALIDATION_MODEL = "gpt-image-2";
export const HEDRA_VALIDATION_INPUT = {
  prompt: "Sikto connection check",
  aspect_ratio: "1:1",
  resolution: "1K",
  quality: "medium",
  output_format: "png",
} as const;

export type HedraKeyMode = "simulated" | "live";

export interface HedraSessionStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

export type HedraEstimateInput = {
  apiKey: string;
  model: string;
  input: Record<string, unknown>;
};

export interface HedraEstimateSummary {
  model: string;
  cost: number;
  currency: string;
}

export interface HedraEstimateActionResult {
  ok: boolean;
  status?: number | null;
  error?: string;
  message?: string;
  data?: HedraEstimateSummary;
}

export type HedraEstimateInvoker = (
  args: HedraEstimateInput,
) => Promise<HedraEstimateActionResult>;

export type HedraKeyValidationResult =
  | { ok: true; estimate: HedraEstimateSummary }
  | { ok: false; error: string; message: string };

const hedraEstimateRef = makeFunctionReference<
  "action",
  HedraEstimateInput,
  HedraEstimateActionResult
>("hedra:estimate");

/** Default invoker: calls the public `hedra:estimate` Convex action. */
export function createHedraEstimateInvoker(
  convexUrl: string,
): HedraEstimateInvoker {
  const client = new ConvexHttpClient(convexUrl);
  return (args) => client.action(hedraEstimateRef, args);
}

/** sessionStorage when running in a browser, otherwise null (SSR safe). */
export function browserSessionStorage(): HedraSessionStorage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function readHedraKey(
  storage: HedraSessionStorage | null = browserSessionStorage(),
): string | null {
  if (!storage) return null;
  try {
    const value = storage.getItem(HEDRA_KEY_STORAGE_KEY)?.trim();
    return value && value.length > 0 ? value : null;
  } catch {
    return null;
  }
}

export function saveHedraKey(
  apiKey: string,
  storage: HedraSessionStorage | null = browserSessionStorage(),
): boolean {
  const trimmed = typeof apiKey === "string" ? apiKey.trim() : "";
  if (!storage || trimmed.length === 0) return false;
  try {
    storage.setItem(HEDRA_KEY_STORAGE_KEY, trimmed);
    return true;
  } catch {
    return false;
  }
}

export function clearHedraKey(
  storage: HedraSessionStorage | null = browserSessionStorage(),
): void {
  if (!storage) return;
  try {
    storage.removeItem(HEDRA_KEY_STORAGE_KEY);
  } catch {
    // Private mode or a blocked storage: nothing to clear.
  }
}

export function hedraKeyErrorMessage(
  result: HedraEstimateActionResult,
): string {
  switch (result.error) {
    case "invalid_key":
      return "Hedra rejected this API key. Check the key and try again.";
    case "insufficient_balance":
      return "Hedra accepted the key but the API wallet has no balance.";
    case "rate_limited":
      return "Hedra rate-limited the estimate request. Wait a moment and try again.";
    case "network_error":
      return "Could not reach Hedra. Check your connection and try again.";
    case "invalid_request":
      return "Hedra rejected the estimate request inputs.";
    default:
      return result.message?.trim() || "Could not validate the Hedra API key.";
  }
}

/** Validate one candidate key with `hedra:estimate` without storing it. */
export async function validateHedraKey(
  apiKey: string,
  invokeEstimate: HedraEstimateInvoker,
): Promise<HedraKeyValidationResult> {
  const trimmed = typeof apiKey === "string" ? apiKey.trim() : "";
  if (trimmed.length === 0) {
    return {
      ok: false,
      error: "invalid_key",
      message: "Paste your Hedra API key first.",
    };
  }

  let result: HedraEstimateActionResult;
  try {
    result = await invokeEstimate({
      apiKey: trimmed,
      model: HEDRA_VALIDATION_MODEL,
      input: { ...HEDRA_VALIDATION_INPUT },
    });
  } catch {
    // Never surface the thrown error: custom invokers could include request
    // arguments, and the request argument is the key.
    return {
      ok: false,
      error: "network_error",
      message: "Could not reach Hedra. Check your connection and try again.",
    };
  }

  if (!result?.ok) {
    const failed = result ?? { ok: false };
    return {
      ok: false,
      error: failed.error ?? "http_error",
      message: hedraKeyErrorMessage(failed),
    };
  }

  const estimate = result.data;
  if (
    !estimate ||
    typeof estimate.model !== "string" ||
    typeof estimate.cost !== "number" ||
    !Number.isFinite(estimate.cost) ||
    typeof estimate.currency !== "string"
  ) {
    return {
      ok: false,
      error: "invalid_response",
      message: "Hedra returned an unexpected estimate response.",
    };
  }

  return { ok: true, estimate };
}

/**
 * Validate a key with `hedra:estimate` and store it in sessionStorage only when
 * Hedra accepted it. A rejected key leaves the previous session state alone.
 */
export async function connectHedraKey(
  apiKey: string,
  invokeEstimate: HedraEstimateInvoker,
  storage: HedraSessionStorage | null = browserSessionStorage(),
): Promise<HedraKeyValidationResult> {
  const result = await validateHedraKey(apiKey, invokeEstimate);
  if (!result.ok) return result;
  if (!saveHedraKey(apiKey, storage)) {
    return {
      ok: false,
      error: "storage_unavailable",
      message:
        "This browser blocked sessionStorage, so the key cannot be kept for this session.",
    };
  }
  return result;
}

export interface UseHedraKeyResult {
  apiKey: string | null;
  mode: HedraKeyMode;
  estimate: HedraEstimateSummary | null;
  busy: boolean;
  error: string | null;
  connect: (apiKey: string) => Promise<void>;
  disconnect: () => void;
}

/**
 * React state around the session key: reads it on mount (and refreshes its
 * estimate), validates and stores on `connect`, and clears it on `disconnect`.
 */
export function useHedraKey(
  invokeEstimate: HedraEstimateInvoker | undefined,
): UseHedraKeyResult {
  const [apiKey, setApiKey] = useState<string | null>(null);
  const [estimate, setEstimate] = useState<HedraEstimateSummary | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    let cancelled = false;
    const stored = readHedraKey();
    if (!stored) {
      setApiKey(null);
      setEstimate(null);
      return;
    }
    // Never claim Live mode from storage alone: the badge switches only after
    // this validation with `hedra:estimate` succeeds.
    setApiKey(null);
    setEstimate(null);
    if (!invokeEstimate) return;
    void validateHedraKey(stored, invokeEstimate).then((result) => {
      if (cancelled) return;
      if (result.ok) {
        setApiKey(stored);
        setEstimate(result.estimate);
        return;
      }
      setError(result.message);
      if (result.error === "invalid_key") clearHedraKey();
    });
    return () => {
      cancelled = true;
    };
  }, [invokeEstimate]);

  const connect = useCallback(
    async (candidate: string) => {
      if (!invokeEstimate) {
        const message = "Live Hedra estimates need VITE_CONVEX_URL to be configured.";
        setError(message);
        throw new Error(message);
      }
      setBusy(true);
      setError(null);
      try {
        const result = await connectHedraKey(candidate, invokeEstimate);
        if (!result.ok) {
          setError(result.message);
          throw new Error(result.message);
        }
        setApiKey(candidate.trim());
        setEstimate(result.estimate);
      } finally {
        setBusy(false);
      }
    },
    [invokeEstimate],
  );

  const disconnect = useCallback(() => {
    clearHedraKey();
    setApiKey(null);
    setEstimate(null);
    setError(null);
  }, []);

  return {
    apiKey,
    mode: apiKey ? "live" : "simulated",
    estimate,
    busy,
    error,
    connect,
    disconnect,
  };
}

export type HedraPlanPriceSource = "live" | "simulated";

export interface HedraPlanCostDisplay {
  /** Cost to pass to the semantic diff's Est. cost badge. */
  estimatedCostUsd?: number;
  /** Only `live` when the plan cost itself came from live Hedra estimates. */
  priceSource: HedraPlanPriceSource;
  priceLabel: string;
  /** Text appended to the Est. cost badge. */
  costNote: string;
  /** Key-check probe result, always shown separately from the plan cost. */
  connectionCheckEstimate: string | null;
}

/**
 * Decide how the semantic diff labels its cost.
 *
 * A fixture/sandbox plan cost is never labelled live: even with a connected
 * key, `planCostIsLive` stays false until `hedra:estimate` has priced the
 * plan's own Hedra steps. The key-validation probe is surfaced separately as
 * a connection check so it cannot be mistaken for the plan cost.
 */
export function describeHedraPlanCost(input: {
  mode: HedraKeyMode;
  planCostUsd?: number;
  probeEstimate?: HedraEstimateSummary | null;
  planCostIsLive?: boolean;
}): HedraPlanCostDisplay {
  const planIsLive = input.mode === "live" && input.planCostIsLive === true;
  const probe = input.probeEstimate ?? null;
  return {
    ...(input.planCostUsd !== undefined
      ? { estimatedCostUsd: input.planCostUsd }
      : {}),
    priceSource: planIsLive ? "live" : "simulated",
    priceLabel: planIsLive ? "Live Hedra estimate" : "simulated price",
    costNote: planIsLive ? "live Hedra estimate" : "simulated price",
    connectionCheckEstimate:
      input.mode === "live" && probe
        ? `Connection check estimate: $${probe.cost.toFixed(2)} ${probe.currency} (${probe.model})`
        : null,
  };
}
