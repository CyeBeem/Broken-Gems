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
