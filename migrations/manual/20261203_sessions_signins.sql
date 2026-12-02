-- Sign-out-everywhere cutoff and sign-in history. Additive and idempotent. Mirrors contract (User.sessionsValidAfter, LoginEvent).
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "sessionsValidAfter" TIMESTAMPTZ;

CREATE TABLE IF NOT EXISTS "LoginEvent" (
  "id"        SERIAL PRIMARY KEY,
  "userId"    INTEGER REFERENCES "User"("id") ON DELETE CASCADE,
  "email"     TEXT,
  "ip"        TEXT,
  "userAgent" TEXT,
  "success"   BOOLEAN     NOT NULL,
  "reason"    TEXT,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "LoginEvent_userId_createdAt_idx" ON "LoginEvent" ("userId", "createdAt" DESC);
CREATE INDEX IF NOT EXISTS "LoginEvent_ip_createdAt_idx" ON "LoginEvent" ("ip", "createdAt" DESC);
