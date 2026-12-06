-- best run per name
CREATE TABLE IF NOT EXISTS scores (
  name  TEXT PRIMARY KEY,
  score INTEGER NOT NULL,
  stars INTEGER NOT NULL,
  time  INTEGER NOT NULL,
  dist  INTEGER NOT NULL DEFAULT 0,
  at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS scores_by_score ON scores (score DESC);
-- one post per address every few seconds
CREATE TABLE IF NOT EXISTS posts (
  ip TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
-- multiplayer: open lobbies (the host's browser runs the game; this only lists them)
CREATE TABLE IF NOT EXISTS lobbies (
  id      TEXT PRIMARY KEY,
  code    TEXT NOT NULL UNIQUE,
  token   TEXT NOT NULL,
  name    TEXT NOT NULL,
  pub     INTEGER NOT NULL,
  info    TEXT NOT NULL,
  seen    INTEGER NOT NULL,
  created INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS lobbies_by_seen ON lobbies (seen);
-- connection handshakes between browsers (deleted as soon as they are read)
CREATE TABLE IF NOT EXISTS signals (
  id    INTEGER PRIMARY KEY AUTOINCREMENT,
  lobby TEXT NOT NULL,
  dest  TEXT NOT NULL,
  src   TEXT NOT NULL,
  body  TEXT NOT NULL,
  at    INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS signals_by_dest ON signals (lobby, dest);
