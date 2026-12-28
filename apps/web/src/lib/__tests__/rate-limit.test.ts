import { describe, expect, it } from "vitest";

import { clientKey, createRateLimiter, hedraRunIsMetered } from "../rate-limit";

function clock(start = 1_000_000) {
  let now = start;
  return { now: () => now, advance: (ms: number) => void (now += ms) };
}

describe("createRateLimiter", () => {
  it("allows 10 runs per hour and denies the 11th", () => {
    const time = clock();
    const limiter = createRateLimiter({ now: time.now });

    const decisions = Array.from({ length: 11 }, () => limiter.consume("1.2.3.4"));

    expect(decisions.slice(0, 10).every((d) => d.allowed)).toBe(true);
    expect(decisions[9]?.remaining).toBe(0);
    expect(decisions[10]).toMatchObject({ allowed: false, remaining: 0 });
  });

  it("reports when the oldest run leaves the window", () => {
    const time = clock();
    const limiter = createRateLimiter({ limit: 2, windowMs: 60_000, now: time.now });
    limiter.consume("a");
    time.advance(10_000);
    limiter.consume("a");
    time.advance(5_000);

    expect(limiter.consume("a").retryAfterMs).toBe(45_000);
  });

  it("allows again once the window has passed", () => {
    const time = clock();
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: time.now });
    limiter.consume("a");
    expect(limiter.consume("a").allowed).toBe(false);

    time.advance(60_000);

    expect(limiter.consume("a").allowed).toBe(true);
  });

  it("does not count a denied run", () => {
    const time = clock();
    const limiter = createRateLimiter({ limit: 1, windowMs: 60_000, now: time.now });
    limiter.consume("a");
    time.advance(30_000);
    limiter.consume("a");
    limiter.consume("a");
    time.advance(30_000);

    expect(limiter.consume("a").allowed).toBe(true);
  });

  it("keeps clients apart", () => {
    const limiter = createRateLimiter({ limit: 1 });
    limiter.consume("a");

    expect(limiter.consume("a").allowed).toBe(false);
    expect(limiter.consume("b").allowed).toBe(true);
  });
});

describe("clientKey", () => {
  const headers = (values: Record<string, string>) => ({
    get: (name: string) => values[name] ?? null,
  });

  it("prefers cf-connecting-ip, which Cloudflare sets and a client cannot spoof", () => {
    expect(
      clientKey(
        headers({
          "cf-connecting-ip": "7.7.7.7",
          "x-forwarded-for": "9.9.9.9",
          "x-real-ip": "8.8.8.8",
        }),
      ),
    ).toBe("7.7.7.7");
  });

  it("takes the first hop of x-forwarded-for", () => {
    expect(clientKey(headers({ "x-forwarded-for": "9.9.9.9, 10.0.0.1" }))).toBe("9.9.9.9");
  });

  it("falls back to x-real-ip, then to one shared bucket", () => {
    expect(clientKey(headers({ "x-real-ip": "8.8.8.8" }))).toBe("8.8.8.8");
    expect(clientKey(headers({}))).toBe("unknown");
  });
});

describe("hedraRunIsMetered", () => {
  it("counts only runs that call the Hedra chat API", () => {
    expect(hedraRunIsMetered({ apiKey: "visitor-key" })).toBe(true);
    expect(hedraRunIsMetered({})).toBe(false);
    expect(hedraRunIsMetered({ apiKey: "  " })).toBe(false);
  });
});
