import { describe, expect, it } from "vitest";

import { createStagedHandle } from "../handles.js";
import { StagedHandleTable } from "../handle-table.js";
import {
  SpoofedHandleError,
  assertNoUnresolvedHandles,
  extractCausalEdges,
  resolveHandles,
} from "../resolver.js";

const REFUND_ULID = "01J8ZQ9K3M4N5P6R7S8T9V0WX";

function tableWithRefund(): StagedHandleTable {
  const table = new StagedHandleTable();
  const handle = createStagedHandle("stripe", "refund", REFUND_ULID);
  table.registerHandle(handle, "step_3", REFUND_ULID);
  return table;
}

describe("recursive typed json walker", () => {
  it("substitutes an exact match with the typed staged value", () => {
    const table = tableWithRefund();
    const result = resolveHandles(
      { refund_id: `staged://stripe/refund/${REFUND_ULID}` },
      table,
    );
    expect(result.value).toEqual({ refund_id: REFUND_ULID });
    expect(result.usedHandles).toEqual([`staged://stripe/refund/${REFUND_ULID}`]);
  });

  it("keeps the original json type for typed staged values", () => {
    const table = new StagedHandleTable();
    const handle = createStagedHandle("github", "issue", REFUND_ULID, "#/number");
    table.registerHandle(handle, "step_1", -900001);

    const result = resolveHandles(
      { issue_number: `staged://github/issue/${REFUND_ULID}#/number` },
      table,
    );
    expect(result.value).toEqual({ issue_number: -900001 });
    expect(typeof (result.value as { issue_number: unknown }).issue_number).toBe(
      "number",
    );
  });

  it("substitutes a substring match with the stringified staged value", () => {
    const table = tableWithRefund();
    const result = resolveHandles(
      { body: `Refund staged://stripe/refund/${REFUND_ULID} was issued.` },
      table,
    );
    expect(result.value).toEqual({
      body: `Refund ${REFUND_ULID} was issued.`,
    });
  });

  it("walks nested objects and arrays", () => {
    const table = tableWithRefund();
    const result = resolveHandles(
      {
        to: ["a@b.co", { id: `staged://stripe/refund/${REFUND_ULID}` }],
        meta: { nested: { deep: [`staged://stripe/refund/${REFUND_ULID}`] } },
      },
      table,
    );
    expect(result.value).toEqual({
      to: ["a@b.co", { id: REFUND_ULID }],
      meta: { nested: { deep: [REFUND_ULID] } },
    });
  });

  it("extracts causal edges from the referenced handles", () => {
    const table = tableWithRefund();
    const edges = extractCausalEdges(
      { body: `see staged://stripe/refund/${REFUND_ULID}` },
      table,
    );
    expect(edges).toEqual(["step_3"]);
  });

  it("never substitutes a handle that was not registered (anti spoofing)", () => {
    const table = tableWithRefund();
    const spoofed = "staged://stripe/refund/01JSPOOFED00000000000000";
    const result = resolveHandles({ body: `Refund ${spoofed}` }, table);
    expect(result.value).toEqual({ body: `Refund ${spoofed}` });
    expect(result.unresolvedHandles).toEqual([spoofed]);
    expect(result.usedHandles).toEqual([]);
    expect(() => assertNoUnresolvedHandles(result)).toThrow(SpoofedHandleError);
  });

  it("does not treat plain text as a handle", () => {
    const table = tableWithRefund();
    const result = resolveHandles({ note: "staged:// is our scheme" }, table);
    expect(result.value).toEqual({ note: "staged:// is our scheme" });
    expect(result.unresolvedHandles).toEqual([]);
  });

  it("substitutes production bindings at commit time", () => {
    const table = tableWithRefund();
    const raw = `staged://stripe/refund/${REFUND_ULID}`;
    const bindings = new Map<string, unknown>([[raw, "re_live_9918"]]);
    const result = resolveHandles(
      { body: `Refund ${raw}`, refund_id: raw },
      table,
      { mode: "commit", bindings },
    );
    expect(result.value).toEqual({ body: "Refund re_live_9918", refund_id: "re_live_9918" });
  });
});
