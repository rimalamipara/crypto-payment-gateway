/** Every report section runs against the real database without a SQL error. Skips when DATABASE_URL is unset. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

try {
  for (const line of readFileSync(resolve(process.cwd(), ".env"), "utf8").split("\n")) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m && process.env[m[1]!.trim()] === undefined) process.env[m[1]!.trim()] = m[2]!.trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* no .env */
}

describe.skipIf(!process.env.DATABASE_URL)("reports (real DB)", { timeout: 30_000 }, () => {
  it("each section returns its data, and an unknown section is rejected", async () => {
    const { ReportsService, REPORT_SECTIONS } = await import("./reports.service.ts");
    const svc = new ReportsService();
    for (const name of REPORT_SECTIONS) {
      const data = (await svc.section(name, 7)) as Record<string, unknown>;
      expect(data, name).toBeTypeOf("object");
      expect(Object.keys(data).length, name).toBeGreaterThan(0);
    }
    expect(() => svc.section("nope", 7)).toThrow("Unknown report");
  });
});
