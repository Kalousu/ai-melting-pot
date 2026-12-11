-- small key/value store for relay bookkeeping (e.g. GitHub polling watermark)
CREATE TABLE kv (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);
