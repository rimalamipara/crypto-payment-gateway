-- Favorite games. Additive and idempotent. Mirrors contract model Favorite.
CREATE TABLE IF NOT EXISTS "Favorite" (
  "id"        SERIAL PRIMARY KEY,
  "userId"    INTEGER     NOT NULL,
  "game"      TEXT        NOT NULL,
  "createdAt" TIMESTAMPTZ NOT NULL DEFAULT now()
);
CREATE UNIQUE INDEX IF NOT EXISTS "Favorite_userId_game_key" ON "Favorite" ("userId", "game");
