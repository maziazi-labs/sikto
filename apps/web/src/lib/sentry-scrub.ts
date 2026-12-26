/**
 * Sentry event scrubbing for visitor-provided Hedra credentials.
 *
 * Sentry must never receive an API key or an `Authorization` header, whether
 * it arrives as a request header, an `extra` field, a breadcrumb, or a nested
 * context. `createSentryBeforeSend()` is wired into both the browser and the
 * server `Sentry.init`.
 */

const SENSITIVE_FIELD_TOKENS = new Set([
  "key",
  "secret",
  "token",
  "password",
  "passwd",
  "authorization",
  "credential",
  "credentials",
  "cookie",
  "cookies",
]);

function fieldTokens(name: string): string[] {
  return name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[^A-Za-z0-9]+/g, " ")
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .filter((token) => token.length > 0);
}

/** True for field names such as `hedraApiKey`, `api_key`, `authorization`, … */
export function isSensitiveSentryField(name: string): boolean {
  const normalized = name.trim().toLowerCase();
  if (normalized.length === 0) return false;
  if (
    normalized.includes("apikey") ||
    normalized.includes("api_key") ||
    normalized.includes("api-key")
  ) {
    return true;
  }
  return fieldTokens(name).some((token) => SENSITIVE_FIELD_TOKENS.has(token));
}

function scrubHeaders(headers: unknown): unknown {
  if (Array.isArray(headers)) {
    return headers
      .filter((entry) => {
        if (Array.isArray(entry) && typeof entry[0] === "string") {
          return !isSensitiveSentryField(entry[0]);
        }
        if (typeof entry === "string") {
          const colon = entry.indexOf(":");
          if (colon > 0 && isSensitiveSentryField(entry.slice(0, colon))) {
            return false;
          }
        }
        return true;
      })
      .map((entry) => scrubValue(entry));
  }
  return scrubValue(headers);
}

function scrubValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => scrubValue(item));
  if (value !== null && typeof value === "object") {
    const output: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      if (isSensitiveSentryField(key)) continue;
      output[key] =
        key.toLowerCase() === "headers" ? scrubHeaders(item) : scrubValue(item);
    }
    return output;
  }
  return value;
}

/**
 * Return a copy of a Sentry event with every key-like field and every
 * `Authorization` header removed. Arrays (including header tuple lists) are
 * walked too; the original event is not mutated.
 */
export function scrubSentryEvent<T>(event: T): T {
  return scrubValue(event) as T;
}

/** Factory used as `beforeSend` in both `Sentry.init` calls. */
export function createSentryBeforeSend<T = unknown>(): (event: T) => T {
  return (event: T) => scrubSentryEvent(event);
}
