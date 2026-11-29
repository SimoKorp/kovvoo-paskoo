-- KOVVOO PASKOO -tietokanta (Cloudflare D1). Ajo: npx wrangler d1 execute kovvoo --remote --file=schema.sql
CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  token_hash TEXT NOT NULL UNIQUE,
  invited_by INTEGER,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS invites (
  code TEXT PRIMARY KEY,
  created_by INTEGER,
  used_by INTEGER,
  created INTEGER NOT NULL,
  used INTEGER
);
-- nimike: id = "<laji>:<lähde-id>", esim. movie:550, tv:1399, game:14593, music:14879699
CREATE TABLE IF NOT EXISTS items (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  sub TEXT,
  year TEXT,
  cover TEXT,
  created INTEGER NOT NULL
);
CREATE TABLE IF NOT EXISTS reviews (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  item_id TEXT NOT NULL REFERENCES items(id),
  user_id INTEGER NOT NULL REFERENCES users(id),
  score INTEGER NOT NULL CHECK (score BETWEEN 1 AND 5),
  text TEXT NOT NULL DEFAULT '',
  headline TEXT NOT NULL DEFAULT '',   -- pitkän jutun otsikko (vapaaehtoinen)
  body TEXT NOT NULL DEFAULT '',       -- pitkä juttu (vapaaehtoinen); vanhaan kantaan lisätään itsestään (kovvoo.js ensureSchema)
  created INTEGER NOT NULL,
  updated INTEGER NOT NULL,
  UNIQUE (item_id, user_id)
);
CREATE INDEX IF NOT EXISTS reviews_new ON reviews (updated DESC);
CREATE INDEX IF NOT EXISTS reviews_item ON reviews (item_id);
CREATE TABLE IF NOT EXISTS meta (k TEXT PRIMARY KEY, v TEXT NOT NULL);  -- esim. IGDB:n Twitch-token
