import { describe, expect, it, vi } from "vitest";

import { openHedraPr } from "../open-hedra-case";

describe("openHedraPr", () => {
  it("opens the pull request the agent staged", async () => {
    const seed = vi.fn(async () => "seeded");

    const id = await openHedraPr({
      run: async () => ({ changeSetId: "agent" }),
      seed,
    });

    expect(id).toBe("agent");
    expect(seed).not.toHaveBeenCalled();
  });

  it("seeds the campaign when a keyless run fails", async () => {
    const id = await openHedraPr({
      run: async () => {
        throw new Error("Rate limit reached");
      },
      seed: async () => "seeded",
    });

    expect(id).toBe("seeded");
  });

  it("seeds the campaign when a keyless run opened no pull request", async () => {
    const id = await openHedraPr({
      run: async () => ({}),
      seed: async () => "seeded",
    });

    expect(id).toBe("seeded");
  });

  it("reports the agent error when seeding is not possible", async () => {
    await expect(
      openHedraPr({
        run: async () => {
          throw new Error("Agent failed");
        },
      }),
    ).rejects.toThrow("Agent failed");
  });

  it("never replaces a failed live run with a simulated one", async () => {
    const seed = vi.fn(async () => "seeded");

    await expect(
      openHedraPr({
        apiKey: "visitor-key",
        run: async () => {
          throw new Error("Hedra rejected the key");
        },
        seed,
      }),
    ).rejects.toThrow("Hedra rejected the key");
    expect(seed).not.toHaveBeenCalled();
  });
});
