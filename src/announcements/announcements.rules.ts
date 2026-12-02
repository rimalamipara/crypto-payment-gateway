/** Turns the optional start/end from a request into ISO strings (or null), or an error message. */
export function parseSchedule(
  startsAt: unknown,
  endsAt: unknown,
  now: Date = new Date(),
): { startsAt: string | null; endsAt: string | null } | { error: string } {
  const parse = (v: unknown): Date | null | "bad" => {
    if (v === undefined || v === null || v === "") return null;
    const d = typeof v === "string" ? new Date(v) : new Date(NaN);
    return Number.isNaN(d.getTime()) ? "bad" : d;
  };
  const s = parse(startsAt);
  if (s === "bad") return { error: "startsAt is not a valid date" };
  const e = parse(endsAt);
  if (e === "bad") return { error: "endsAt is not a valid date" };
  if (e && e <= now) return { error: "endsAt must be in the future" };
  if (s && e && e <= s) return { error: "endsAt must be after startsAt" };
  return { startsAt: s?.toISOString() ?? null, endsAt: e?.toISOString() ?? null };
}
