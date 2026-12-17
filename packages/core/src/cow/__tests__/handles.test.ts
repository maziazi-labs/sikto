import { describe, expect, it } from "vitest";

import {
  DEFAULT_HANDLE_POINTER,
  INTEGER_FIELD_SENTINEL,
  InvalidStagedHandleError,
  baseStagedHandleRaw,
  createStagedHandle,
  findHandleTokens,
  generateUlid,
  isIntegerFieldSentinel,
  parseStagedHandle,
  resolveIntegerFieldSentinel,
} from "../handles.js";

describe("canonical symbolic handles", () => {
  it("builds the canonical staged:// form", () => {
    const handle = createStagedHandle("stripe", "refund", "01J8ZQ9K3M4N5P6R7S8T9V0WX");
    expect(handle.raw).toBe("staged://stripe/refund/01J8ZQ9K3M4N5P6R7S8T9V0WX");
    expect(handle.connector).toBe("stripe");
    expect(handle.resourceType).toBe("refund");
    expect(handle.id).toBe("01J8ZQ9K3M4N5P6R7S8T9V0WX");
    expect(handle.pointer).toBe(DEFAULT_HANDLE_POINTER);
  });

  it("keeps an optional json pointer in the canonical form", () => {
    const handle = createStagedHandle(
      "github",
      "issue",
      "01J8ZQ9K3M4N5P6R7S8T9V0WX",
      "#/fields/number",
    );
    expect(handle.raw).toBe("staged://github/issue/01J8ZQ9K3M4N5P6R7S8T9V0WX#/fields/number");
    expect(handle.pointer).toBe("#/fields/number");
    expect(baseStagedHandleRaw(handle)).toBe(
      "staged://github/issue/01J8ZQ9K3M4N5P6R7S8T9V0WX",
    );
  });

  it("rejects non canonical segments", () => {
    expect(() => createStagedHandle("Stripe", "refund", "01J")).toThrow(
      InvalidStagedHandleError,
    );
    expect(() => createStagedHandle("stripe", "Refund", "01J")).toThrow(
      InvalidStagedHandleError,
    );
    expect(() => createStagedHandle("stripe", "refund", "")).toThrow(
      InvalidStagedHandleError,
    );
    expect(() => createStagedHandle("stripe", "refund", "01J", "fields")).toThrow(
      InvalidStagedHandleError,
    );
  });

  it("parses canonical handles and rejects foreign strings", () => {
    const parsed = parseStagedHandle("staged://stripe/refund/01J8ZQ9K3M4N5P6R7S8T9V0WX");
    expect(parsed).not.toBeNull();
    expect(parsed?.connector).toBe("stripe");
    expect(parsed?.resourceType).toBe("refund");
    expect(parsed?.pointer).toBe("#id");

    expect(parseStagedHandle("stripe/refund/01J")).toBeNull();
    expect(parseStagedHandle("staged://stripe/refund")).toBeNull();
    expect(parseStagedHandle("staged://stripe/refund/01J/extra")).toBeNull();
    expect(parseStagedHandle("https://stripe.com/refund/01J")).toBeNull();
  });

  it("finds handle tokens embedded in free text", () => {
    const tokens = findHandleTokens(
      "Refund staged://stripe/refund/01J8ZQ9K3M4N5P6R7S8T9V0WX was issued",
    );
    expect(tokens).toEqual(["staged://stripe/refund/01J8ZQ9K3M4N5P6R7S8T9V0WX"]);
    expect(findHandleTokens("no handles here")).toEqual([]);
  });

  it("exposes a deterministic strict integer sentinel", () => {
    expect(INTEGER_FIELD_SENTINEL).toBe(-900001);
    expect(isIntegerFieldSentinel(-900001)).toBe(true);
    expect(isIntegerFieldSentinel(0)).toBe(false);
    expect(resolveIntegerFieldSentinel(-900001, 42)).toBe(42);
    expect(resolveIntegerFieldSentinel(7, 42)).toBeUndefined();
  });

  it("generates ULIDs from an injectable entropy source", () => {
    const ulid = generateUlid(
      Date.UTC(2026, 0, 1),
      (length: number) => new Uint8Array(length).fill(7),
    );
    expect(ulid).toHaveLength(26);
    expect(ulid).toBe(ulid.toUpperCase());
    expect(ulid.startsWith("01")).toBe(true);
    expect(parseStagedHandle(`staged://stripe/refund/${ulid}`)).not.toBeNull();
  });
});
