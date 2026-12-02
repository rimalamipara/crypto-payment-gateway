import type { Pool } from "pg";

/**
 * One atomic wallet movement: the balance check and the change happen in a single
 * UPDATE (row-locked, re-evaluated after any lock wait) and the ledger row is written
 * in the same transaction. This is what stops concurrent requests from each passing
 * a stale "enough balance" check (double spend).
 */
export interface AtomicMove {
  userId: number;
  /** Signed decimal strings, e.g. "-25.00000000". */
  balanceDelta: string;
  vaultDelta?: string;
  type: string;
  /** Unsigned magnitude recorded on the ledger row. */
  amountUsd: string;
  referenceType: string;
  referenceId: number | null;
  description: string;
}

export interface AtomicResult {
  walletId: number;
  balanceUsd: string;
  vaultUsd: string;
}

let pool: Pool | undefined;

async function getPool(): Promise<Pool> {
  if (pool) return pool;
  const url = process.env.DATABASE_URL;
  if (!url) throw new Error("DATABASE_URL is not set");
  const { default: pg } = await import("pg");
  pool = new pg.Pool({ connectionString: url, max: 5 });
  return pool;
}

/** Returns null when the guarded UPDATE matched nothing (insufficient funds or no wallet). */
export async function atomicWalletMove(move: AtomicMove): Promise<AtomicResult | null> {
  const client = await (await getPool()).connect();
  try {
    await client.query("BEGIN");
    const vaultDelta = move.vaultDelta ?? "0";
    const upd = await client.query<{ id: number; balanceUsd: string; vaultUsd: string }>(
      `UPDATE "Wallet"
          SET "balanceUsd" = "balanceUsd" + $2::numeric,
              "vaultUsd"   = coalesce("vaultUsd", 0) + $3::numeric,
              "updatedAt"  = now()
        WHERE "userId" = $1
          AND "balanceUsd" + $2::numeric >= 0
          AND coalesce("vaultUsd", 0) + $3::numeric >= 0
        RETURNING id, "balanceUsd", "vaultUsd"`,
      [move.userId, move.balanceDelta, vaultDelta],
    );
    const row = upd.rows[0];
    if (!row) {
      await client.query("ROLLBACK");
      return null;
    }
    await client.query(
      `INSERT INTO "WalletTransaction"
         ("walletId", type, "amountUsd", "balanceAfter", "referenceType", "referenceId", description)
       VALUES ($1, $2, $3::numeric, $4::numeric, $5, $6, $7)`,
      [row.id, move.type, move.amountUsd, row.balanceUsd, move.referenceType, move.referenceId, move.description],
    );
    await client.query("COMMIT");
    return { walletId: row.id, balanceUsd: row.balanceUsd, vaultUsd: row.vaultUsd };
  } catch (error) {
    await client.query("ROLLBACK").catch(() => undefined);
    throw error;
  } finally {
    client.release();
  }
}

/** Read-only helper for reports (reconciliation, ledger browsing). */
export async function pgQuery<T extends Record<string, unknown>>(sql: string, params: unknown[] = []): Promise<T[]> {
  const res = await (await getPool()).query<T>(sql, params);
  return res.rows;
}
