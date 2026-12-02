-- Support tickets and messages. Additive and idempotent. Mirrors contract models SupportTicket / SupportMessage.
CREATE TABLE IF NOT EXISTS "SupportTicket" (
  "id"        SERIAL PRIMARY KEY,
  "userId"    INTEGER     NOT NULL,
  "subject"   TEXT        NOT NULL,
  "status"    TEXT        NOT NULL DEFAULT 'open',
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now(),
  "updatedAt" TIMESTAMPTZ NOT NULL
);
CREATE INDEX IF NOT EXISTS "SupportTicket_userId_idx" ON "SupportTicket" ("userId");
CREATE INDEX IF NOT EXISTS "SupportTicket_status_idx" ON "SupportTicket" ("status");

CREATE TABLE IF NOT EXISTS "SupportMessage" (
  "id"        SERIAL PRIMARY KEY,
  "ticketId"  INTEGER     NOT NULL,
  "authorId"  INTEGER     NOT NULL,
  "isStaff"   BOOLEAN     NOT NULL DEFAULT FALSE,
  "body"      TEXT        NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE INDEX IF NOT EXISTS "SupportMessage_ticketId_idx" ON "SupportMessage" ("ticketId");
