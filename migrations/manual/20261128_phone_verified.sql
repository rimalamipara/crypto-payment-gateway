-- Phone verification timestamp on User. Additive and idempotent.
ALTER TABLE "User" ADD COLUMN IF NOT EXISTS "phoneVerifiedAt" TIMESTAMPTZ;
