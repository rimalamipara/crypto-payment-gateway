import { describe, expect, it } from "vitest";

import { RateLimiter } from "./rate-limit.ts";

describe("RateLimiter", () => {
  it("allows up to the limit, then asks the caller to wait", () => {
    const r = new RateLimiter();
    const t = 1_000_000;
    for (let i = 0; i < 3; i++) expect(r.hit("k", 3, 60, t)).toBe(0);
    expect(r.hit("k", 3, 60, t + 1000)).toBe(59);
  });
  it("starts a fresh window after it ends, and keys are independent", () => {
    const r = new RateLimiter();
    const t = 1_000_000;
    for (let i = 0; i < 4; i++) r.hit("a", 3, 60, t);
    expect(r.hit("b", 3, 60, t)).toBe(0);
    expect(r.hit("a", 3, 60, t + 61_000)).toBe(0);
  });
  it("blockedFor and reset", () => {
    const r = new RateLimiter();
    const t = 1_000_000;
    for (let i = 0; i < 5; i++) r.hit("x", 5, 900, t);
    expect(r.blockedFor("x", 5, t + 1000)).toBe(899);
    r.reset("x");
    expect(r.blockedFor("x", 5, t + 1000)).toBe(0);
  });
});
