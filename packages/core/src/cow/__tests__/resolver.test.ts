import { describe, expect, it } from "vitest";

import { createStagedHandle } from "../handles.js";
import { StagedHandleTable } from "../handle-table.js";
import {
  MissingBindingError,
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

  it("refuses to commit a handle without a production binding", () => {
    const table = new StagedHandleTable();
    const handle = createStagedHandle("github", "issue", REFUND_ULID, "#/number");
    table.registerHandle(handle, "step_1", -900001);
    const raw = `staged://github/issue/${REFUND_ULID}#/number`;

    expect(() =>
      resolveHandles({ issue_number: raw, body: `see ${raw}` }, table, {
        mode: "commit",
        bindings: new Map(),
      }),
    ).toThrow(MissingBindingError);
  });

  it("reports unbound handles instead of leaking the staged value", () => {
    const table = tableWithRefund();
    const raw = `staged://stripe/refund/${REFUND_ULID}`;
    const result = resolveHandles(
      { refund_id: raw },
      table,
      { mode: "commit", bindings: new Map(), requireBindings: false },
    );
    expect(result.unboundHandles).toEqual([raw]);
    expect(result.value).toEqual({ refund_id: raw });
    expect(() => assertNoUnresolvedHandles(result)).toThrow(MissingBindingError);
  });

  it("resolves an explicit `#id` pointer to the same resource", () => {
    const table = tableWithRefund();
    const raw = `staged://stripe/refund/${REFUND_ULID}`;
    const result = resolveHandles({ refund_id: `${raw}#id` }, table);
    expect(result.value).toEqual({ refund_id: REFUND_ULID });
    expect(result.unresolvedHandles).toEqual([]);
  });

  it("resolves an explicit `#field` pointer in an exact and a substring match", () => {
    const table = new StagedHandleTable();
    const handle = createStagedHandle("github", "issue", REFUND_ULID, "#number");
    table.registerHandle(handle, "step_1", 42);

    const raw = `staged://github/issue/${REFUND_ULID}#number`;
    expect(resolveHandles({ issue_number: raw }, table).value).toEqual({
      issue_number: 42,
    });
    expect(resolveHandles({ body: `see ${raw}` }, table).value).toEqual({
      body: "see 42",
    });
    expect(resolveHandles({ body: `see ${raw}` }, table).unresolvedHandles).toEqual(
      [],
    );
  });

  it("resolves a strict integer sentinel to a causal edge and a typed value", () => {
    const table = new StagedHandleTable();
    const handle = createStagedHandle("github", "issue", REFUND_ULID);
    const entry = table.registerHandle(handle, "step_1", -900001);
    table.registerSentinel(-900001, entry);

    const result = resolveHandles({ issue_number: -900001 }, table);
    expect(result.dependentStepKeys).toEqual(["step_1"]);
    expect(result.value).toEqual({ issue_number: -900001 });

    const committed = resolveHandles({ issue_number: -900001 }, table, {
      mode: "commit",
      bindings: new Map([[`staged://github/issue/${REFUND_ULID}`, 4711]]),
    });
    expect(committed.value).toEqual({ issue_number: 4711 });
  });
});
