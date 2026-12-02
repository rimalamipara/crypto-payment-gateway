-- Ledger integrity. Idempotent.
-- 1) WalletTransaction is append-only: UPDATE is refused; DELETE is refused except when
--    it is part of a cascading FK delete (removing a user/wallet), detected by trigger depth.
-- 2) At most one top-up credit per payment, one debit and one refund per payout/dispute,
--    enforced by the database so a retry or race can never double-process.

CREATE OR REPLACE FUNCTION wallet_tx_append_only() RETURNS trigger AS $$
BEGIN
  IF TG_OP = 'UPDATE' THEN
    RAISE EXCEPTION 'WalletTransaction is append-only (UPDATE refused)';
  END IF;
  IF pg_trigger_depth() > 1 THEN
    RETURN OLD;
  END IF;
  RAISE EXCEPTION 'WalletTransaction is append-only (DELETE refused)';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS wallet_tx_no_update ON "WalletTransaction";
CREATE TRIGGER wallet_tx_no_update BEFORE UPDATE ON "WalletTransaction"
  FOR EACH ROW EXECUTE FUNCTION wallet_tx_append_only();

DROP TRIGGER IF EXISTS wallet_tx_no_delete ON "WalletTransaction";
CREATE TRIGGER wallet_tx_no_delete BEFORE DELETE ON "WalletTransaction"
  FOR EACH ROW EXECUTE FUNCTION wallet_tx_append_only();

CREATE UNIQUE INDEX IF NOT EXISTS "WalletTransaction_once_per_ref"
  ON "WalletTransaction" ("type", "referenceType", "referenceId")
  WHERE "referenceId" IS NOT NULL
    AND "type" IN ('credit_topup', 'debit_payout', 'credit_payout_refund', 'credit_refund');
