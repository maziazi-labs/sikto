import { describe, expect, it } from "vitest";

import { ConvexTransport, type ConvexTransportRuntime } from "../convex-transport";
import {
  DEMO_SESSION_STORAGE_KEY,
  generateDemoSessionId,
  resolveDemoSessionId,
  type DemoSessionStorage,
} from "../use-sandbox";

function memoryStorage(initial: Record<string, string> = {}) {
  const values = new Map(Object.entries(initial));
  const storage: DemoSessionStorage = {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => {
      values.set(key, value);
    },
  };
  return { storage, values };
}

describe("per-visitor demoSessionId", () => {
  it("generates once and keeps the same id in localStorage", () => {
    const { storage, values } = memoryStorage();
    const generator = () => "sandbox-fixed-1";

    const first = resolveDemoSessionId(storage, generator);
    const second = resolveDemoSessionId(storage, () => "sandbox-should-not-be-used");

    expect(first).toBe("sandbox-fixed-1");
    expect(second).toBe("sandbox-fixed-1");
    expect(values.get(DEMO_SESSION_STORAGE_KEY)).toBe("sandbox-fixed-1");
  });

  it("replaces an empty stored value with a fresh id", () => {
    const { storage } = memoryStorage({ [DEMO_SESSION_STORAGE_KEY]: "   " });
    expect(resolveDemoSessionId(storage, () => "sandbox-fresh")).toBe("sandbox-fresh");
  });

  it("generates unique sandbox-prefixed ids", () => {
    const a = generateDemoSessionId();
    const b = generateDemoSessionId();
    expect(a).toMatch(/^sandbox-/);
    expect(a).not.toBe(b);
  });
});

describe("ConvexTransport.seedScenario", () => {
  it("calls the public sandbox:seedScenario mutation and returns the change set id", async () => {
    const calls: Array<{ ref: unknown; args: Record<string, unknown> }> = [];
    const runtime: ConvexTransportRuntime = {
      list: [],
      bundle: null,
      invokeMutation: async (ref, args) => {
        calls.push({ ref, args });
        return { changeSetId: "cs_seeded_1" };
      },
    };
    const transport = new ConvexTransport(runtime, {
      sessionId: "sandbox-visitor-1",
      orgId: "demo-org",
      demoSessionId: "sandbox-visitor-1",
    });

    const changeSetId = await transport.seedScenario("sandbox-visitor-1");

    expect(changeSetId).toBe("cs_seeded_1");
    expect(calls).toHaveLength(1);
    expect(calls[0]?.args).toEqual({
      demoSessionId: "sandbox-visitor-1",
      scenario: "double-billing",
    });
  });
});
