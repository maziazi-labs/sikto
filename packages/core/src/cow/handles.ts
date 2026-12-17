/**
 * Canonical symbolic handles for the Sikto speculative CoW staging layer.
 *
 * A staged handle is the machine-only identifier of a resource that an agent
 * created (or will create) inside a session change set:
 *
 *   staged://<connector>/<resource_type>/<ulid>[#<json_pointer>]
 *
 * Canonical rules (see product spec section 2.2, Protokol 1):
 *   - connector and resource type are lower-case slugs,
 *   - the resource id is a ULID (upper-case Crockford base32),
 *   - the optional JSON pointer selects a field of the staged resource and
 *     defaults to `#id`.
 *
 * The `staged://` scheme is reserved for Sikto. Handles produced by an agent
 * are always registered in the session handle table before they may be
 * resolved, which is what makes the resolver anti-spoofing.
 */

export const SYMBOLIC_HANDLE_SCHEME = "staged://";

/** Default JSON pointer of a staged handle: the `id` field of the resource. */
export const DEFAULT_HANDLE_POINTER = "#id";

/**
 * Deterministic sentinel for strict integer fields (e.g. GitHub
 * `issue_number`) that can only be known once the resource is committed.
 */
export const INTEGER_FIELD_SENTINEL = -900001;

const CONNECTOR_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const RESOURCE_TYPE_PATTERN = /^[a-z0-9][a-z0-9_-]*$/;
const RESOURCE_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._~-]*$/;
const POINTER_PATTERN = /^#([A-Za-z0-9_-]+|(\/[^/#]*)*)?$/;

/**
 * Canonical grammar of the optional pointer suffix of a staged handle.
 *
 * A pointer is either a field name (`#id`, `#number`) or a JSON pointer
 * (`#/fields/number`). The same grammar is used by `parseStagedHandle`,
 * `findHandleTokens` and `createStagedHandle`.
 */
export const HANDLE_POINTER_PATTERN = POINTER_PATTERN;

const CROCKFORD_BASE32 = "0123456789ABCDEFGHJKMNPQRSTVWXYZ";

/** A canonical staged handle. */
export interface StagedHandle {
  /** Full canonical handle including the optional pointer. */
  readonly raw: `staged://${string}`;
  /** Lower-case connector slug, e.g. `stripe`. */
  readonly connector: string;
  /** Lower-case resource type slug, e.g. `refund`. */
  readonly resourceType: string;
  /** ULID of the staged resource. */
  readonly id: string;
  /** JSON pointer into the staged resource, defaults to `#id`. */
  readonly pointer: string;
}

export class InvalidStagedHandleError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "InvalidStagedHandleError";
  }
}

function assertPointer(pointer: string): string {
  if (!POINTER_PATTERN.test(pointer)) {
    throw new InvalidStagedHandleError(
      `Invalid JSON pointer "${pointer}": expected "#", "#field" or "#/segment" form.`,
    );
  }
  return pointer;
}

/**
 * Build the canonical symbolic handle for a staged resource.
 *
 * @throws InvalidStagedHandleError when a segment violates the canonical form.
 */
export function createStagedHandle(
  connector: string,
  resourceType: string,
  id: string,
  pointer: string = DEFAULT_HANDLE_POINTER,
): StagedHandle {
  if (!CONNECTOR_PATTERN.test(connector)) {
    throw new InvalidStagedHandleError(
      `Invalid connector "${connector}": expected a lower-case slug.`,
    );
  }
  if (!RESOURCE_TYPE_PATTERN.test(resourceType)) {
    throw new InvalidStagedHandleError(
      `Invalid resource type "${resourceType}": expected a lower-case slug.`,
    );
  }
  if (!RESOURCE_ID_PATTERN.test(id)) {
    throw new InvalidStagedHandleError(
      `Invalid resource id "${id}": expected an alphanumeric ULID-like token.`,
    );
  }
  const safePointer = assertPointer(pointer);
  const raw = `${SYMBOLIC_HANDLE_SCHEME}${connector}/${resourceType}/${id}${safePointer === DEFAULT_HANDLE_POINTER ? "" : safePointer}`;
  return {
    raw: raw as `staged://${string}`,
    connector,
    resourceType,
    id,
    pointer: safePointer,
  };
}

/**
 * Parse a handle string. Returns `null` for anything that is not a canonical
 * staged handle — parsing never throws so that untrusted input can be tested
 * safely.
 */
export function parseStagedHandle(raw: string): StagedHandle | null {
  if (!raw.startsWith(SYMBOLIC_HANDLE_SCHEME)) return null;

  const rest = raw.slice(SYMBOLIC_HANDLE_SCHEME.length);
  const hashIndex = rest.indexOf("#");
  const path = hashIndex === -1 ? rest : rest.slice(0, hashIndex);
  const pointer = hashIndex === -1 ? DEFAULT_HANDLE_POINTER : rest.slice(hashIndex);

  const segments = path.split("/");
  if (segments.length !== 3) return null;

  const [connector, resourceType, id] = segments as [string, string, string];
  if (!CONNECTOR_PATTERN.test(connector)) return null;
  if (!RESOURCE_TYPE_PATTERN.test(resourceType)) return null;
  if (!RESOURCE_ID_PATTERN.test(id)) return null;
  if (!POINTER_PATTERN.test(pointer)) return null;

  return {
    raw: raw as `staged://${string}`,
    connector,
    resourceType,
    id,
    pointer,
  };
}

/** The handle without its JSON pointer. */
export function baseStagedHandleRaw(handle: StagedHandle): string {
  return `${SYMBOLIC_HANDLE_SCHEME}${handle.connector}/${handle.resourceType}/${handle.id}`;
}

/**
 * Pattern matching a staged handle inside a free-form string. The pointer
 * suffix follows the very same grammar as {@link HANDLE_POINTER_PATTERN}.
 */
export const HANDLE_TOKEN_PATTERN =
  /staged:\/\/[a-z0-9][a-z0-9_-]*\/[a-z0-9][a-z0-9_-]*\/[A-Za-z0-9][A-Za-z0-9._~-]*(?:#[A-Za-z0-9_-]+|#(?:\/[^/#]*)*)?/g;

/**
 * Normalize a handle string to its canonical lookup form: the default pointer
 * `#id` is implicit, so `staged://c/r/ID#id` and `staged://c/r/ID` address
 * the same resource.
 */
export function normalizeStagedHandleRaw(raw: string): string {
  const parsed = parseStagedHandle(raw);
  if (!parsed) return raw;
  if (parsed.pointer === DEFAULT_HANDLE_POINTER) {
    return baseStagedHandleRaw(parsed);
  }
  return raw;
}

/**
 * Extract every handle-looking token from a free-form string. Used to detect
 * handles embedded inside larger text (e.g. an email body).
 */
export function findHandleTokens(value: string): string[] {
  return [...value.matchAll(HANDLE_TOKEN_PATTERN)].map((match) => match[0]);
}

/** True when the value is the deterministic strict-integer sentinel. */
export function isIntegerFieldSentinel(value: unknown): boolean {
  return value === INTEGER_FIELD_SENTINEL;
}

/**
 * Resolve a strict integer field that was staged behind the sentinel.
 * Returns `undefined` when the value is not a sentinel.
 */
export function resolveIntegerFieldSentinel(
  value: unknown,
  resolved: number | undefined,
): number | undefined {
  return isIntegerFieldSentinel(value) ? resolved : undefined;
}

/** Entropy source used to build the random part of a ULID. */
export type RandomBytes = (length: number) => Uint8Array;

function defaultRandomBytes(length: number): Uint8Array {
  const bytes = new Uint8Array(length);
  const webCrypto = (globalThis as { crypto?: Crypto }).crypto;
  if (webCrypto && typeof webCrypto.getRandomValues === "function") {
    webCrypto.getRandomValues(bytes);
    return bytes;
  }
  // Fallback for runtimes without a WebCrypto implementation. The entropy is
  // not cryptographic, which is acceptable here: the security of a staged
  // handle rests on the session handle table (only registered handles are
  // ever resolved), not on the unpredictability of its id.
  for (let i = 0; i < length; i += 1) {
    bytes[i] = Math.floor(Math.random() * 256);
  }
  return bytes;
}

function encodeTime(now: number): string {
  let out = "";
  let value = now;
  for (let i = 0; i < 10; i += 1) {
    out = CROCKFORD_BASE32[value % 32] + out;
    value = Math.floor(value / 32);
  }
  return out;
}

function encodeRandom(bytes: Uint8Array): string {
  let out = "";
  let buffer = 0;
  let bits = 0;
  for (const byte of bytes) {
    buffer = (buffer << 8) | byte;
    bits += 8;
    while (bits >= 5) {
      bits -= 5;
      out += CROCKFORD_BASE32[(buffer >>> bits) & 31];
    }
    buffer = bits === 0 ? 0 : (buffer & ((1 << bits) - 1));
  }
  if (bits > 0) {
    out += CROCKFORD_BASE32[(buffer << (5 - bits)) & 31];
  }
  return out;
}

/**
 * Generate a canonical ULID. The entropy source is injectable so that tests
 * stay deterministic; the default uses `crypto.getRandomValues` when it is
 * available (browser, V8 isolate) and falls back to `Math.random`.
 */
export function generateUlid(
  now: number = Date.now(),
  randomBytes: RandomBytes = defaultRandomBytes,
): string {
  return encodeTime(now) + encodeRandom(randomBytes(10));
}
