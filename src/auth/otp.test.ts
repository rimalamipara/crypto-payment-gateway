import { describe, expect, it } from "vitest";

import { generateOtp, hashOtp, otpMatches } from "./otp.ts";

describe("otp", () => {
  it("generates 6 digits", () => {
    for (let i = 0; i < 50; i++) expect(generateOtp()).toMatch(/^\d{6}$/);
  });

  it("matches only the right code for the right user", () => {
    const h = hashOtp(1, "123456");
    expect(otpMatches(1, "123456", h)).toBe(true);
    expect(otpMatches(1, "654321", h)).toBe(false);
    expect(otpMatches(2, "123456", h)).toBe(false);
  });
});
