/**
 * The lobby's one-query seat counts and poker stats give the same numbers as the old per-table / per-hand lookups.
 * Read-only, on a real database. Skips when DATABASE_URL is unset.
 */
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

describe.skipIf(!process.env.DATABASE_URL)("lobby counts (real DB)", { timeout: 60_000 }, () => {
  it("seatedCounts matches listSeats for every table, in all three games", async () => {
    const { PrismaService } = await import("../prisma/prisma.service.ts");
    const prisma = new PrismaService();
    const { PokerRepository } = await import("../poker/poker.repository.ts");
    const { TeenPattiRepository } = await import("../teen-patti/teen-patti.repository.ts");
    const { RummyRepository } = await import("../rummy/rummy.repository.ts");
    for (const repo of [new PokerRepository(prisma), new TeenPattiRepository(prisma), new RummyRepository(prisma)]) {
      const counts = await repo.seatedCounts();
      for (const t of await repo.listTables()) {
        expect(counts.get(t.id) ?? 0, `${repo.constructor.name} table ${t.id}`).toBe((await repo.listSeats(t.id, true)).length);
      }
    }
  });

  it("poker myStats matches the old hand-by-hand calculation for the busiest player", async () => {
    const { PrismaService } = await import("../prisma/prisma.service.ts");
    const { pgQuery } = await import("../wallet/wallet.atomic.ts");
    const { addUsd } = await import("../wallet/wallet.math.ts");
    const { PokerRepository } = await import("../poker/poker.repository.ts");
    const { PokerService } = await import("../poker/poker.service.ts");
    const prisma = new PrismaService();
    const repo = new PokerRepository(prisma);
    const [busiest] = await pgQuery<{ userId: number }>(`SELECT "userId" FROM "PokerHandPlayer" GROUP BY 1 ORDER BY count(*) DESC LIMIT 1`);
    if (!busiest) return; // no poker history in this database
    const rows = await repo.listHandPlayersForUser(busiest.userId, 1000);
    let net = "0";
    let biggest = 0;
    for (const r of rows) {
      net = addUsd(net, r.netPnl);
      const hand = await repo.findHand(r.handId);
      if (hand) biggest = Math.max(biggest, Number(hand.potUsd));
    }
    const svc = Object.create(PokerService.prototype) as InstanceType<typeof PokerService>;
    const now = await svc.myStats(busiest.userId);
    expect(now.handsPlayed).toBe(rows.length);
    expect(Number(now.netPnl)).toBeCloseTo(Number(net), 6);
    expect(Number(now.biggestPot)).toBeCloseTo(biggest, 6);
  });
});
