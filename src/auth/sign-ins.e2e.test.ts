/** Sign-in history on a real database. Skips when DATABASE_URL is unset. */
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

try {
  for (const line of readFileSync(resolve(process.cwd(), ".env"), "utf8").split("\n")) {
    const m = line.match(/^([^#=]+)=(.*)$/);
    if (m && process.env[m[1]!.trim()] === undefined) process.env[m[1]!.trim()] = m[2]!.trim().replace(/^["']|["']$/g, "");
  }
} catch {
  /* no .env */
}

describe.skipIf(!process.env.DATABASE_URL)("sign-in history (real DB)", { timeout: 30_000 }, () => {
  const email = `signins-${Date.now()}@example.com`;
  let q: typeof import("../wallet/wallet.atomic.ts").pgQuery;
  let userId: number;
  const notices: string[] = [];

  beforeAll(async () => {
    ({ pgQuery: q } = await import("../wallet/wallet.atomic.ts"));
    [{ id: userId }] = (await q<{ id: number }>(`INSERT INTO "User"(email,"passwordHash","updatedAt") VALUES ($1,'x',now()) RETURNING id`, [email])) as [{ id: number }];
  });

  afterAll(async () => {
    await q(`DELETE FROM "User" WHERE id = $1`, [userId]); // events go with it (ON DELETE CASCADE)
  });

  it("records attempts, resolves the user from the email on failures, and warns only on a new IP", async () => {
    const { SignInsService } = await import("./sign-ins.service.ts");
    const svc = new SignInsService({ notify: async (_u: number, _t: string, title: string) => void notices.push(title) } as never);
    const at = (ip: string) => ({ ip, userAgent: "test-agent" });

    await svc.record({ userId, email, client: at("198.51.100.1"), success: true }); // first ever: no warning
    await svc.record({ userId, email, client: at("198.51.100.1"), success: true }); // same IP: no warning
    expect(notices).toEqual([]);
    await svc.record({ userId, email, client: at("198.51.100.2"), success: true }); // new IP
    expect(notices).toEqual(["New sign-in"]);
    await svc.record({ email, client: at("198.51.100.3"), success: false, reason: "bad_credentials" }); // failure, user found by email

    const rows = await svc.recent(userId);
    expect(rows).toHaveLength(4);
    expect(rows[0]).toMatchObject({ ip: "198.51.100.3", success: false, reason: "bad_credentials" });
    expect(notices).toHaveLength(1); // failures never warn
  });
});
