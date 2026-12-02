-- Optional schedule for announcements. Additive and idempotent. Mirrors contract model Announcement.
ALTER TABLE "Announcement" ADD COLUMN IF NOT EXISTS "startsAt" TIMESTAMPTZ;
ALTER TABLE "Announcement" ADD COLUMN IF NOT EXISTS "endsAt"   TIMESTAMPTZ;
