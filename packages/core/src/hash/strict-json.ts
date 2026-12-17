/**
 * Strict JSON primitive validation for the canonical plan hash.
 *
 * RFC 8785 (JCS) silently drops `undefined` object properties and serializes
 * `Date` objects through `toJSON`. A plan hash must be computed over an
 * unambiguous payload, so the payload is validated *before* canonicalization:
 *
 *   - `undefined`, functions and symbols are rejected,
 *   - `NaN` and `Infinity` are rejected,
 *   - `Date` instances are rejected (use an ISO-8601 string instead),
 *   - non plain objects (Map, Set, class instances) are rejected,
 *   - monetary amounts must be integer cents.
 */

export class StrictJsonError extends Error {
  /** Dotted path of the offending value. */
  readonly path: string;

  constructor(path: string, detail: string) {
    super(`Invalid strict JSON at "${path || "<root>"}": ${detail}`);
    this.name = "StrictJsonError";
    this.path = path;
  }
}

/**
 * Field names that carry a monetary amount and therefore must be integer
 * cents (never a float, never a formatted string).
 */
export const DEFAULT_MONEY_CENTS_FIELDS: readonly string[] = [
  "amount",
  "amount_cents",
  "amount_refunded",
  "unit_amount",
  "total",
  "total_cents",
  "balance",
  "price_cents",
];

export interface StrictJsonOptions {
  /** Extra field names that carry a monetary amount. */
  readonly moneyCentsFields?: readonly string[];
  /** Explicit dotted paths that must hold integer cents. */
  readonly moneyCentsPaths?: readonly string[];
}

function isPlainObject(value: object): boolean {
  const proto = Object.getPrototypeOf(value) as object | null;
  return proto === Object.prototype || proto === null;
}

function joinPath(path: string, key: string): string {
  return path ? `${path}.${key}` : key;
}

/**
 * Validate that a value is a strict JSON payload that can be canonicalized
 * deterministically.
 *
 * @throws StrictJsonError when the payload contains a value that is not a
 *   strict JSON primitive, or a monetary amount that is not integer cents.
 */
export function assertStrictJson(
  value: unknown,
  options: StrictJsonOptions = {},
): void {
  const moneyFields = new Set([
    ...DEFAULT_MONEY_CENTS_FIELDS,
    ...(options.moneyCentsFields ?? []),
  ]);
  const moneyPaths = new Set(options.moneyCentsPaths ?? []);
  const seen = new WeakSet<object>();

  const visit = (current: unknown, path: string): void => {
    if (current === undefined) {
      throw new StrictJsonError(path, "undefined is not allowed");
    }
    if (current === null) return;

    switch (typeof current) {
      case "string":
      case "boolean":
        return;
      case "number": {
        if (Number.isNaN(current)) {
          throw new StrictJsonError(path, "NaN is not allowed");
        }
        if (!Number.isFinite(current)) {
          throw new StrictJsonError(path, "Infinity is not allowed");
        }
        if (!Number.isSafeInteger(current) && Number.isInteger(current)) {
          throw new StrictJsonError(
            path,
            "number exceeds the safe integer range",
          );
        }
        return;
      }
      case "bigint":
        throw new StrictJsonError(path, "bigint is not allowed");
      case "function":
        throw new StrictJsonError(path, "functions are not allowed");
      case "symbol":
        throw new StrictJsonError(path, "symbols are not allowed");
      default:
        break;
    }

    if (current instanceof Date) {
      throw new StrictJsonError(
        path,
        "Date objects are not allowed, use an ISO-8601 string instead",
      );
    }

    if (seen.has(current as object)) {
      throw new StrictJsonError(path, "circular reference is not allowed");
    }
    seen.add(current as object);

    try {
      if (Array.isArray(current)) {
        for (let index = 0; index < current.length; index += 1) {
          if (!(index in current)) {
            throw new StrictJsonError(
              joinPath(path, String(index)),
              "sparse arrays are not allowed",
            );
          }
          visit(current[index], joinPath(path, String(index)));
        }
        return;
      }

      if (!isPlainObject(current as object)) {
        throw new StrictJsonError(
          path,
          "only plain objects and arrays are allowed",
        );
      }

      for (const [key, item] of Object.entries(
        current as Record<string, unknown>,
      )) {
        const childPath = joinPath(path, key);
        if (item === undefined) {
          throw new StrictJsonError(childPath, "undefined is not allowed");
        }
        if (moneyFields.has(key) || moneyPaths.has(childPath)) {
          assertIntegerCents(item, childPath);
        }
        visit(item, childPath);
      }
    } finally {
      seen.delete(current as object);
    }
  };

  visit(value, "");
}

/**
 * Assert that a monetary value is expressed in integer cents.
 */
export function assertIntegerCents(value: unknown, path: string): void {
  if (typeof value !== "number" || !Number.isSafeInteger(value)) {
    throw new StrictJsonError(
      path,
      "monetary amounts must be integer cents",
    );
  }
}
