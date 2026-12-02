import os from "node:os";

import { BadRequestException, Injectable } from "@nestjs/common";

import { pgQuery } from "../wallet/wallet.atomic.ts";

export const REPORT_SECTIONS = ["users", "games", "providers", "performance", "financial", "support"] as const;
export type ReportSection = (typeof REPORT_SECTIONS)[number];

/** A user counts as active on a day when they signed in or moved money (wallet ledger). */
const ACTIVITY = `SELECT w."userId" AS uid, t."createdAt" AS ts FROM "WalletTransaction" t JOIN "Wallet" w ON w.id = t."walletId"
                  UNION ALL SELECT "userId", "createdAt" FROM "LoginEvent" WHERE success AND "userId" IS NOT NULL`;

const SINCE = `now() - make_interval(days => $1)`;

@Injectable()
export class ReportsService {
  section(name: string, days: number) {
    switch (name as ReportSection) {
      case "users":
        return this.users(days);
      case "games":
        return this.games(days);
      case "providers":
        return this.providers(days);
      case "performance":
        return this.performance(days);
      case "financial":
        return this.financial(days);
      case "support":
        return this.support(days);
      default:
        throw new BadRequestException("Unknown report");
    }
  }

  private async users(days: number) {
    const [totals] = await pgQuery(
      `SELECT count(*)::int AS total, count(*) FILTER (WHERE "createdAt" > ${SINCE})::int AS "newInWindow" FROM "User"`,
      [days],
    );
    const registrationsByDay = await pgQuery(
      `SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day, count(*)::int AS n
         FROM "User" WHERE "createdAt" > ${SINCE} GROUP BY 1 ORDER BY 1`,
      [days],
    );
    const [active] = await pgQuery(
      `WITH a AS (${ACTIVITY})
       SELECT count(DISTINCT uid) FILTER (WHERE ts > now() - interval '1 day')::int AS dau,
              count(DISTINCT uid) FILTER (WHERE ts > now() - interval '7 days')::int AS wau,
              count(DISTINCT uid) FILTER (WHERE ts > now() - interval '30 days')::int AS mau FROM a`,
    );
    // Weekly signup groups: did they come back 1-7 days (D7) or 1-30 days (D30) after signing up?
    // A group only counts once that period has fully passed.
    const retention = await pgQuery<{ d7: number; d7Eligible: number; d30: number; d30Eligible: number }>(
      `WITH a AS (${ACTIVITY}), c AS (SELECT id, "createdAt" FROM "User" WHERE "createdAt" > now() - interval '8 weeks')
       SELECT to_char(date_trunc('week', c."createdAt"), 'YYYY-MM-DD') AS week, count(*)::int AS size,
              count(*) FILTER (WHERE c."createdAt" < now() - interval '8 days')::int AS "d7Eligible",
              count(*) FILTER (WHERE c."createdAt" < now() - interval '8 days' AND EXISTS (
                SELECT 1 FROM a WHERE a.uid = c.id AND a.ts > c."createdAt" + interval '1 day' AND a.ts <= c."createdAt" + interval '8 days'))::int AS d7,
              count(*) FILTER (WHERE c."createdAt" < now() - interval '31 days')::int AS "d30Eligible",
              count(*) FILTER (WHERE c."createdAt" < now() - interval '31 days' AND EXISTS (
                SELECT 1 FROM a WHERE a.uid = c.id AND a.ts > c."createdAt" + interval '1 day' AND a.ts <= c."createdAt" + interval '31 days'))::int AS d30
         FROM c GROUP BY 1 ORDER BY 1`,
    );
    const pct = (n: number, of: number) => (of > 0 ? Math.round((1000 * n) / of) / 10 : null);
    return {
      totals,
      active,
      registrationsByDay,
      retention: retention.map((r) => ({ ...r, d7Pct: pct(r.d7, r.d7Eligible), d30Pct: pct(r.d30, r.d30Eligible) })),
    };
  }

  private async games(days: number) {
    const rows = await pgQuery<{ game: string; sessions: number; avgSeconds: number | null; players: number | null }>(
      `SELECT 'Poker' AS game, count(*)::int AS sessions, round(avg(extract(epoch FROM ("endedAt" - "startedAt"))))::int AS "avgSeconds",
              (SELECT count(DISTINCT p."userId")::int FROM "PokerHandPlayer" p JOIN "PokerHand" h2 ON h2.id = p."handId" WHERE h2."startedAt" > ${SINCE}) AS players
         FROM "PokerHand" WHERE "startedAt" > ${SINCE} AND "endedAt" IS NOT NULL AND status <> 'cancelled'
       UNION ALL
       SELECT 'Teen Patti', count(*)::int, round(avg(extract(epoch FROM ("endedAt" - "startedAt"))))::int, NULL
         FROM "TeenPattiHand" WHERE "startedAt" > ${SINCE} AND "endedAt" IS NOT NULL AND status <> 'cancelled'
       UNION ALL
       SELECT 'Rummy', count(*)::int, round(avg(extract(epoch FROM ("endedAt" - "startedAt"))))::int, NULL
         FROM "RummyHand" WHERE "startedAt" > ${SINCE} AND "endedAt" IS NOT NULL AND status <> 'cancelled'
       UNION ALL
       SELECT 'Color (rounds)', count(*)::int, round(avg("durationSec"))::int,
              (SELECT count(DISTINCT "userId")::int FROM "ColorBet" WHERE "createdAt" > ${SINCE})
         FROM "ColorRound" WHERE "createdAt" > ${SINCE} AND status <> 'cancelled'`,
      [days],
    );
    return { games: rows.sort((a, b) => b.sessions - a.sessions) };
  }

  private async providers(days: number) {
    const providers = await pgQuery(
      `SELECT source, count(*)::int AS calls, count(*) FILTER (WHERE NOT success)::int AS errors,
              round(100.0 * count(*) FILTER (WHERE success) / count(*), 2) AS "successPct",
              round(avg("durationMs"))::int AS "avgMs",
              round(percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs"))::int AS "p95Ms"
         FROM "ApiRequestLog" WHERE direction = 'outbound' AND "createdAt" > ${SINCE} GROUP BY source ORDER BY calls DESC`,
      [days],
    );
    const recentErrors = await pgQuery(
      `SELECT source, path, "responseStatus", "errorMessage", "createdAt" FROM "ApiRequestLog"
        WHERE direction = 'outbound' AND NOT success AND "createdAt" > ${SINCE} ORDER BY id DESC LIMIT 20`,
      [days],
    );
    const payments = await pgQuery(
      `SELECT status, count(*)::int AS n FROM "Payment" WHERE "createdAt" > ${SINCE} GROUP BY status ORDER BY n DESC`,
      [days],
    );
    return { providers, recentErrors, payments };
  }

  private async performance(days: number) {
    const [latency] = await pgQuery(
      `SELECT count(*)::int AS requests, round(avg("durationMs"))::int AS "avgMs",
              round(percentile_cont(0.5) WITHIN GROUP (ORDER BY "durationMs"))::int AS "p50Ms",
              round(percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs"))::int AS "p95Ms",
              round(percentile_cont(0.99) WITHIN GROUP (ORDER BY "durationMs"))::int AS "p99Ms",
              count(*) FILTER (WHERE "responseStatus" >= 500)::int AS "serverErrors"
         FROM "ApiRequestLog" WHERE direction = 'inbound' AND "createdAt" > ${SINCE}`,
      [days],
    );
    const slowest = await pgQuery(
      `SELECT method, regexp_replace(path, '/[0-9]+', '/:id', 'g') AS route, count(*)::int AS requests,
              round(avg("durationMs"))::int AS "avgMs",
              round(percentile_cont(0.95) WITHIN GROUP (ORDER BY "durationMs"))::int AS "p95Ms"
         FROM "ApiRequestLog" WHERE direction = 'inbound' AND "createdAt" > ${SINCE} AND "durationMs" IS NOT NULL
        GROUP BY 1, 2 HAVING count(*) >= 5 ORDER BY "p95Ms" DESC LIMIT 10`,
      [days],
    );
    // Snapshot of this API process right now. There is no history: trends need a metrics service or the host's dashboard.
    const mem = process.memoryUsage();
    const uptimeSec = Math.round(process.uptime());
    const cpu = process.cpuUsage();
    const server = {
      uptimeSec,
      rssMb: Math.round(mem.rss / 1048576),
      heapUsedMb: Math.round(mem.heapUsed / 1048576),
      systemMemUsedPct: Math.round((100 * (os.totalmem() - os.freemem())) / os.totalmem()),
      cpuCores: os.cpus().length,
      processCpuPct: uptimeSec > 0 ? Math.round((100 * (cpu.user + cpu.system)) / 1e6 / uptimeSec) : 0,
      loadAvg1m: Math.round(os.loadavg()[0]! * 100) / 100, // always 0 on Windows
    };
    return { latency, slowest, server };
  }

  private async financial(days: number) {
    const byDay = await pgQuery(
      `SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day,
              coalesce(sum("amountUsd") FILTER (WHERE type = 'credit_topup'), 0) AS deposits,
              coalesce(sum(abs("amountUsd")) FILTER (WHERE type = 'debit_payout'), 0) AS withdrawals,
              coalesce(sum("amountUsd") FILTER (WHERE type IN ('credit_payout_refund', 'credit_refund')), 0) AS refunds
         FROM "WalletTransaction" WHERE "createdAt" > ${SINCE} GROUP BY 1 ORDER BY 1`,
      [days],
    );
    const [rake] = await pgQuery(
      `SELECT coalesce(sum("rakeUsd"), 0) AS "pokerRake" FROM "PokerHand" WHERE "startedAt" > ${SINCE}`,
      [days],
    );
    const disputes = await pgQuery(
      `SELECT status, count(*)::int AS n FROM "Dispute" WHERE "createdAt" > ${SINCE} GROUP BY status ORDER BY n DESC`,
      [days],
    );
    return { byDay, rake, disputes };
  }

  private async support(days: number) {
    const [summary] = await pgQuery(
      `SELECT count(*) FILTER (WHERE status <> 'closed')::int AS open,
              count(*) FILTER (WHERE "createdAt" > ${SINCE})::int AS "newInWindow",
              count(*) FILTER (WHERE status = 'closed' AND "createdAt" > ${SINCE})::int AS "closedInWindow",
              round((avg(extract(epoch FROM ("updatedAt" - "createdAt")) / 3600) FILTER (WHERE status = 'closed' AND "createdAt" > ${SINCE}))::numeric, 1) AS "avgResolutionHours",
              round((extract(epoch FROM (now() - min("createdAt") FILTER (WHERE status <> 'closed'))) / 3600)::numeric, 1) AS "oldestOpenHours"
         FROM "SupportTicket"`,
      [days],
    );
    const byDay = await pgQuery(
      `SELECT to_char(date_trunc('day', "createdAt"), 'YYYY-MM-DD') AS day, count(*)::int AS n
         FROM "SupportTicket" WHERE "createdAt" > ${SINCE} GROUP BY 1 ORDER BY 1`,
      [days],
    );
    return { summary, byDay };
  }
}
