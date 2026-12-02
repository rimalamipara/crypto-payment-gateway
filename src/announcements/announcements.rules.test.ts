import { describe, expect, it } from "vitest";

import { parseSchedule } from "./announcements.rules.ts";

const now = new Date("2026-12-03T10:00:00Z");

describe("parseSchedule", () => {
  it("no dates means always on", () => {
    expect(parseSchedule(undefined, undefined, now)).toEqual({ startsAt: null, endsAt: null });
    expect(parseSchedule("", null, now)).toEqual({ startsAt: null, endsAt: null });
  });
  it("accepts a start in the past and an end in the future", () => {
    expect(parseSchedule("2026-12-01T00:00:00Z", "2026-12-10T00:00:00Z", now)).toEqual({
      startsAt: "2026-12-01T00:00:00.000Z",
      endsAt: "2026-12-10T00:00:00.000Z",
    });
  });
  it("rejects bad dates, an end in the past, and an end before the start", () => {
    expect(parseSchedule("nope", undefined, now)).toHaveProperty("error");
    expect(parseSchedule(123, undefined, now)).toHaveProperty("error");
    expect(parseSchedule(undefined, "2026-12-01T00:00:00Z", now)).toHaveProperty("error");
    expect(parseSchedule("2026-12-09T00:00:00Z", "2026-12-08T00:00:00Z", now)).toHaveProperty("error");
  });
});
