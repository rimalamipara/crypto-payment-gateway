-- Admin-managed key/value settings, email OTP storage, email verification stamp.
-- Additive and idempotent. Mirrors contract models AppSetting / EmailOtp and User.emailVerifiedAt.

CREATE TABLE IF NOT EXISTS "AppSetting" (
  "id"        SERIAL PRIMARY KEY,
  "key"       TEXT        NOT NULL,
  "value"     TEXT        NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "AppSetting_key_key" ON "AppSetting" ("key");

CREATE TABLE IF NOT EXISTS "EmailOtp" (
  "id"        SERIAL PRIMARY KEY,
  "userId"    INTEGER     NOT NULL REFERENCES "User"("id") ON DELETE CASCADE,
  "codeHash"  TEXT        NOT NULL,
  "expiresAt" TIMESTAMPTZ NOT NULL,
  "attempts"  INTEGER     NOT NULL DEFAULT 0,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL
);
CREATE UNIQUE INDEX IF NOT EXISTS "EmailOtp_userId_key" ON "EmailOtp" ("userId");

ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "emailVerifiedAt" TIMESTAMPTZ;
