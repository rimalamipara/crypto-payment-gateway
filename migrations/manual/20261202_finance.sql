-- Idempotency keys and disputes. Additive and idempotent. Mirrors contract models IdempotencyKey / Dispute.
CREATE TABLE IF NOT EXISTS "IdempotencyKey" (
  "id"        SERIAL PRIMARY KEY,
  "userId"    INTEGER     NOT NULL,
  "scope"     TEXT        NOT NULL,
  "key"       TEXT        NOT NULL,
  "status"    TEXT        NOT NULL DEFAULT 'pending',
  "response"  TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "IdempotencyKey_userId_scope_key_key" ON "IdempotencyKey" ("userId", "scope", "key");

CREATE TABLE IF NOT EXISTS "Dispute" (
  "id"         SERIAL PRIMARY KEY,
  "userId"     INTEGER     NOT NULL,
  "kind"       TEXT        NOT NULL,
  "refId"      INTEGER     NOT NULL,
  "reason"     TEXT        NOT NULL,
  "status"     TEXT        NOT NULL DEFAULT 'open',
  "refundUsd"  NUMERIC,
  "note"       TEXT,
  "resolvedBy" INTEGER,
  "resolvedAt" TIMESTAMPTZ,
  "createdAt"  TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt"  TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS "Dispute_userId_idx" ON "Dispute" ("userId");
CREATE INDEX IF NOT EXISTS "Dispute_status_idx" ON "Dispute" ("status");
-- One open dispute per payment/payout.
CREATE UNIQUE INDEX IF NOT EXISTS "Dispute_one_open_per_ref" ON "Dispute" ("kind", "refId") WHERE "status" = 'open';
