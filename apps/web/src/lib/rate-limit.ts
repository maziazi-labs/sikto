/**
 * Sliding-window rate limiter for the public demo agent.
 *
 * The demo is open to anyone, and every run can call a paid model, so each
 * client key (IP plus visitor session) gets a fixed number of runs per window.
 * State lives in process memory: it resets on restart and is per instance,
 * which is enough to stop a single client from burning the model quota.
 */

export const DEFAULT_RATE_LIMIT = 10;
export const DEFAULT_RATE_WINDOW_MS = 60 * 60 * 1000;
/** Keys held at once. Past this, expired keys are dropped first. */
const MAX_TRACKED_KEYS = 10_000;

export interface RateLimitDecision {
  allowed: boolean;
  /** Runs left in the current window after this decision. */
  remaining: number;
  /** When denied, how long until the oldest run leaves the window. */
  retryAfterMs: number;
}

export interface RateLimiterOptions {
  limit?: number;
  windowMs?: number;
  now?: () => number;
}

export interface RateLimiter {
  /** Count one run for `key`, or deny it. A denied run is not counted. */
  consume(key: string): RateLimitDecision;
}

export function createRateLimiter(options: RateLimiterOptions = {}): RateLimiter {
  const limit = options.limit ?? DEFAULT_RATE_LIMIT;
  const windowMs = options.windowMs ?? DEFAULT_RATE_WINDOW_MS;
  const now = options.now ?? Date.now;
  const hits = new Map<string, number[]>();

  const prune = (at: number) => {
    for (const [key, times] of hits) {
      const last = times[times.length - 1];
      if (last === undefined || at - last >= windowMs) hits.delete(key);
    }
  };

  return {
    consume(key: string): RateLimitDecision {
      const at = now();
      const recent = (hits.get(key) ?? []).filter((time) => at - time < windowMs);
      if (recent.length >= limit) {
        hits.set(key, recent);
        const oldest = recent[0] ?? at;
        return {
          allowed: false,
          remaining: 0,
          retryAfterMs: Math.max(0, oldest + windowMs - at),
        };
      }
      recent.push(at);
      hits.delete(key);
      hits.set(key, recent);
      if (hits.size > MAX_TRACKED_KEYS) {
        prune(at);
        // Still full of live keys: drop the least recently used one.
        const first = hits.keys().next();
        if (hits.size > MAX_TRACKED_KEYS && !first.done) hits.delete(first.value);
      }
      return { allowed: true, remaining: limit - recent.length, retryAfterMs: 0 };
    },
  };
}

/**
 * Only a Hedra run with a visitor key calls a model. The keyless agent is
 * scripted, so it must not use up the limit.
 */
export function hedraRunIsMetered(input: { apiKey?: string }): boolean {
  return Boolean(input.apiKey?.trim());
}

/**
 * The client key of a request: `cf-connecting-ip`, then the first hop of
 * `x-forwarded-for`, then `x-real-ip`, then one shared bucket. Cloudflare sets
 * the first one on every request to the Worker, where `x-forwarded-for` can be
 * absent. The visitor session id is not part of
 * the key: the client picks it, so a key that included it could be dodged by
 * sending a new id. The forwarding header is set by the proxy in front of the
 * app; behind no proxy the client controls it and the limit is best-effort.
 */
export function clientKey(headers: {
  get(name: string): string | null | undefined;
}): string {
  const cloudflare = headers.get("cf-connecting-ip")?.trim();
  if (cloudflare) return cloudflare;
  const forwarded = headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return forwarded || headers.get("x-real-ip")?.trim() || "unknown";
}
