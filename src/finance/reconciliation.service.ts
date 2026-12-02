import { Injectable } from "@nestjs/common";

import { pgQuery } from "../wallet/wallet.atomic.ts";

const EPS = "0.000001";
/** Signed effect of a ledger row on the spendable balance (amounts are stored unsigned). */
const SIGNED = `CASE WHEN t.type LIKE 'debit%' THEN -t."amountUsd" ELSE t."amountUsd" END`;

/**
 * Read-only reports that compare the wallet balances with the ledger and the payment/payout
 * records. They only look; fixing a difference is a deliberate admin action.
 */
@Injectable()
export class ReconciliationService {
  async report() {
    const [totals] = await pgQuery<{ wallets: string; liabilities: string }>(
      `SELECT count(*) AS wallets, coalesce(sum("balanceUsd" + coalesce("vaultUsd", 0)), 0) AS liabilities FROM "Wallet"`,
    );

    const walletDiffs = await pgQuery(
      `WITH d AS (
         SELECT w.id AS "walletId", w."userId", w."balanceUsd" AS balance, coalesce(w."vaultUsd", 0) AS vault,
                coalesce(sum(${SIGNED}), 0) AS "ledgerBalance",
                coalesce(sum(CASE WHEN t.type = 'debit_vault_deposit' THEN t."amountUsd"
                                  WHEN t.type = 'credit_vault_withdraw' THEN -t."amountUsd" ELSE 0 END), 0) AS "ledgerVault",
                count(t.id) AS "txCount"
           FROM "Wallet" w LEFT JOIN "WalletTransaction" t ON t."walletId" = w.id
          GROUP BY w.id)
       SELECT *, balance - "ledgerBalance" AS "balanceDiff", vault - "ledgerVault" AS "vaultDiff"
         FROM d
        WHERE abs(balance - "ledgerBalance") > ${EPS} OR abs(vault - "ledgerVault") > ${EPS}
        ORDER BY abs(balance - "ledgerBalance") DESC
        LIMIT 100`,
    );
    const [walletDiffCount] = await pgQuery<{ n: string }>(
      `SELECT count(*) AS n FROM (
         SELECT w.id FROM "Wallet" w LEFT JOIN "WalletTransaction" t ON t."walletId" = w.id
          GROUP BY w.id, w."balanceUsd", w."vaultUsd"
         HAVING abs(w."balanceUsd" - coalesce(sum(${SIGNED}), 0)) > ${EPS}
             OR abs(coalesce(w."vaultUsd", 0) - coalesce(sum(CASE WHEN t.type = 'debit_vault_deposit' THEN t."amountUsd"
                                                                   WHEN t.type = 'credit_vault_withdraw' THEN -t."amountUsd" ELSE 0 END), 0)) > ${EPS}) x`,
    );

    const [continuity] = await pgQuery<{ n: string }>(
      `SELECT count(*) AS n FROM (
         SELECT "balanceAfter", lag("balanceAfter") OVER (PARTITION BY "walletId" ORDER BY id) AS prev,
                CASE WHEN type LIKE 'debit%' THEN -"amountUsd" ELSE "amountUsd" END AS signed
           FROM "WalletTransaction") s
        WHERE prev IS NOT NULL AND abs(prev + signed - "balanceAfter") > ${EPS}`,
    );

    const paidNotCredited = await pgQuery(
      `SELECT p.id, p."userId", p.amount, p.status, p."paidAt"
         FROM "Payment" p
        WHERE p.purpose = 'topup' AND p.status IN ('paid', 'manual_accept') AND NOT p."walletCredited"
        ORDER BY p.id DESC LIMIT 100`,
    );
    const creditedNoLedger = await pgQuery(
      `SELECT p.id, p."userId", p.amount, p.status
         FROM "Payment" p
        WHERE p."walletCredited"
          AND NOT EXISTS (SELECT 1 FROM "WalletTransaction" t
                           WHERE t.type = 'credit_topup' AND t."referenceType" = 'payment' AND t."referenceId" = p.id)
        ORDER BY p.id DESC LIMIT 100`,
    );
    const ledgerTopupNoPayment = await pgQuery(
      `SELECT t.id, t."walletId", t."amountUsd"
         FROM "WalletTransaction" t
        WHERE t.type = 'credit_topup'
          AND NOT EXISTS (SELECT 1 FROM "Payment" p WHERE p.id = t."referenceId" AND p."walletCredited")
        ORDER BY t.id DESC LIMIT 100`,
    );
    const [deposits] = await pgQuery<{ paid: string; credited: string }>(
      `SELECT coalesce(sum(amount) FILTER (WHERE status IN ('paid', 'manual_accept')), 0) AS paid,
              coalesce(sum(amount) FILTER (WHERE "walletCredited"), 0) AS credited
         FROM "Payment" WHERE purpose = 'topup'`,
    );

    const failedNotRefunded = await pgQuery(
      `SELECT p.id, p."userId", p."amountUsd", p.status
         FROM "Payout" p
        WHERE p.status = 'failed'
          AND EXISTS (SELECT 1 FROM "WalletTransaction" t WHERE t.type = 'debit_payout' AND t."referenceId" = p.id)
          AND NOT EXISTS (SELECT 1 FROM "WalletTransaction" t WHERE t.type = 'credit_payout_refund' AND t."referenceId" = p.id)
        ORDER BY p.id DESC LIMIT 100`,
    );
    const activeNotDebited = await pgQuery(
      `SELECT p.id, p."userId", p."amountUsd", p.status
         FROM "Payout" p
        WHERE p.status <> 'failed'
          AND NOT EXISTS (SELECT 1 FROM "WalletTransaction" t WHERE t.type = 'debit_payout' AND t."referenceId" = p.id)
        ORDER BY p.id DESC LIMIT 100`,
    );
    const [payouts] = await pgQuery<{ requested: string; debited: string; refunded: string }>(
      `SELECT (SELECT coalesce(sum("amountUsd"), 0) FROM "Payout" WHERE status <> 'failed') AS requested,
              (SELECT coalesce(sum("amountUsd"), 0) FROM "WalletTransaction" WHERE type = 'debit_payout') AS debited,
              (SELECT coalesce(sum("amountUsd"), 0) FROM "WalletTransaction" WHERE type = 'credit_payout_refund') AS refunded`,
    );

    const walletMismatches = Number(walletDiffCount?.n ?? 0);
    const issues =
      walletMismatches +
      paidNotCredited.length +
      creditedNoLedger.length +
      ledgerTopupNoPayment.length +
      failedNotRefunded.length +
      activeNotDebited.length;

    return {
      generatedAt: new Date().toISOString(),
      ok: issues === 0,
      issueCount: issues,
      wallets: {
        count: Number(totals?.wallets ?? 0),
        totalLiabilityUsd: totals?.liabilities ?? "0",
        mismatchCount: walletMismatches,
        mismatches: walletDiffs,
        ledgerContinuityBreaks: Number(continuity?.n ?? 0),
      },
      deposits: {
        paidUsd: deposits?.paid ?? "0",
        creditedUsd: deposits?.credited ?? "0",
        paidNotCredited,
        creditedWithoutLedgerRow: creditedNoLedger,
        ledgerCreditWithoutPayment: ledgerTopupNoPayment,
      },
      withdrawals: {
        requestedUsd: payouts?.requested ?? "0",
        debitedUsd: payouts?.debited ?? "0",
        refundedUsd: payouts?.refunded ?? "0",
        failedButNotRefunded: failedNotRefunded,
        activeButNotDebited: activeNotDebited,
      },
    };
  }

  /** Admin audit view of the immutable ledger, newest first. */
  async ledger(opts: { userId?: number; type?: string; page: number; limit: number }) {
    const where: string[] = [];
    const params: unknown[] = [];
    if (opts.userId) {
      params.push(opts.userId);
      where.push(`w."userId" = $${params.length}`);
    }
    if (opts.type) {
      params.push(opts.type);
      where.push(`t.type = $${params.length}`);
    }
    const clause = where.length ? `WHERE ${where.join(" AND ")}` : "";
    const [count] = await pgQuery<{ n: string }>(
      `SELECT count(*) AS n FROM "WalletTransaction" t JOIN "Wallet" w ON w.id = t."walletId" ${clause}`,
      params,
    );
    params.push(opts.limit, (opts.page - 1) * opts.limit);
    const items = await pgQuery(
      `SELECT t.id, w."userId", t.type, t."amountUsd", t."balanceAfter", t."referenceType", t."referenceId", t.description, t."createdAt"
         FROM "WalletTransaction" t JOIN "Wallet" w ON w.id = t."walletId" ${clause}
        ORDER BY t.id DESC LIMIT $${params.length - 1} OFFSET $${params.length}`,
      params,
    );
    const total = Number(count?.n ?? 0);
    return { items, page: opts.page, limit: opts.limit, total, totalPages: Math.max(1, Math.ceil(total / opts.limit)) };
  }
}
