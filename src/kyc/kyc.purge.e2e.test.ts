/** Photo purge on a real database. Skips when DATABASE_URL is unset. Uses a 10-year window so only its own rows qualify. */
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

describe.skipIf(!process.env.DATABASE_URL)("KYC photo purge (real DB)", { timeout: 30_000 }, () => {
  const tag = `purge-${Date.now()}`;
  let q: typeof import("../wallet/wallet.atomic.ts").pgQuery;
  const ids: Record<string, number> = {};

  beforeAll(async () => {
    ({ pgQuery: q } = await import("../wallet/wallet.atomic.ts"));
    // [name, status, days since decision]
    for (const [name, status, ageDays] of [["oldApproved", "approved", 4000], ["oldRejected", "rejected", 4000], ["recentApproved", "approved", 1], ["oldPending", "pending", 4000]] as const) {
      const [u] = await q<{ id: number }>(`INSERT INTO "User"(email,"passwordHash","updatedAt") VALUES ($1,'x',now()) RETURNING id`, [`${tag}-${name}@example.com`]);
      await q(
        `INSERT INTO "Kyc"("userId",status,"fullName","dateOfBirth",country,"docType","docNumber","docFrontUrl","docBackUrl","selfieUrl","reviewedAt","updatedAt")
         VALUES ($1,$2,'T','1990-01-01','IN','passport','X','data:front','data:back','data:selfie', now() - make_interval(days => $3), now())`,
        [u!.id, status, ageDays],
      );
      ids[name] = u!.id;
    }
  });

  afterAll(async () => {
    const list = Object.values(ids);
    await q(`DELETE FROM "Kyc" WHERE "userId" = ANY($1)`, [list]);
    await q(`DELETE FROM "User" WHERE id = ANY($1)`, [list]);
  });

  it("blanks photos of old decided submissions only, and keeps the decision", async () => {
    const { KycService } = await import("./kyc.service.ts");
    const svc = new KycService(null as never, { get: () => "3650" } as never, null as never, null as never);
    expect(await svc.purgeOldPhotos()).toBeGreaterThanOrEqual(2);
    const rows = await q<{ userId: number; status: string; docFrontUrl: string; docBackUrl: string | null; selfieUrl: string }>(
      `SELECT "userId", status, "docFrontUrl", "docBackUrl", "selfieUrl" FROM "Kyc" WHERE "userId" = ANY($1)`,
      [Object.values(ids)],
    );
    const by = (name: string) => rows.find((r) => r.userId === ids[name])!;
    for (const name of ["oldApproved", "oldRejected"]) {
      expect(by(name)).toMatchObject({ docFrontUrl: "", docBackUrl: null, selfieUrl: "" });
    }
    expect(by("oldApproved").status).toBe("approved");
    expect(by("recentApproved").docFrontUrl).toBe("data:front");
    expect(by("oldPending").docFrontUrl).toBe("data:front");
  });
});
