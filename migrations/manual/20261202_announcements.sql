-- Admin announcements. Additive and idempotent. Mirrors contract model Announcement.
CREATE TABLE IF NOT EXISTS "Announcement" (
  "id"        SERIAL PRIMARY KEY,
  "title"     TEXT        NOT NULL,
  "body"      TEXT        NOT NULL,
  "active"    BOOLEAN     NOT NULL DEFAULT TRUE,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
