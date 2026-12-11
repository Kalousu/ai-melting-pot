-- Phase 1 schema (04_Architektur.md "Datenmodell"). Claims, approvals, messages follow in later phases.

CREATE TABLE persons (
  id            INTEGER PRIMARY KEY,
  github_login  TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name          TEXT NOT NULL,
  enabled       INTEGER NOT NULL DEFAULT 1,      -- only enabled accounts may log in (E11)
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

CREATE TABLE identities (
  id          INTEGER PRIMARY KEY,
  person_id   INTEGER NOT NULL REFERENCES persons(id),
  name        TEXT NOT NULL UNIQUE,               -- e.g. "kevin-backend"
  token_hash  TEXT NOT NULL UNIQUE,               -- sha256 of the token, never the token itself
  revoked     INTEGER NOT NULL DEFAULT 0,
  created_at  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now'))
);

-- seq is the rowid alias WITHOUT AUTOINCREMENT: no gaps from ignored duplicates (ADR 0001, V5).
-- Cursors still treat seq as monotonic, not dense.
CREATE TABLE events (
  seq         INTEGER PRIMARY KEY,
  id          TEXT NOT NULL UNIQUE,
  ts          TEXT NOT NULL,
  received_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ','now')),
  type        TEXT NOT NULL,
  identity    TEXT,
  person      TEXT,
  session_id  TEXT,
  project     TEXT NOT NULL,
  issue       INTEGER,
  critical    INTEGER NOT NULL DEFAULT 0,
  body        TEXT NOT NULL                       -- full validated event as JSON
);
CREATE INDEX events_session ON events(session_id, seq);
CREATE INDEX events_issue ON events(issue, seq);
CREATE INDEX events_type_ts ON events(type, ts);

CREATE TABLE sessions (
  session_id    TEXT PRIMARY KEY,
  identity_id   INTEGER NOT NULL REFERENCES identities(id),
  project       TEXT NOT NULL,
  branch        TEXT,
  issue         INTEGER,
  issue_source  TEXT,                              -- prompt | branch | pr | manual
  started_at    TEXT NOT NULL,
  last_seen     TEXT NOT NULL,
  status        TEXT NOT NULL DEFAULT 'running',   -- running | idle | ended
  needs_help    INTEGER NOT NULL DEFAULT 0,
  paused        INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX sessions_identity ON sessions(identity_id, last_seen);

CREATE TABLE issues (
  project     TEXT NOT NULL,
  number      INTEGER NOT NULL,
  title       TEXT NOT NULL,
  state       TEXT NOT NULL,                       -- open | closed
  assignees   TEXT NOT NULL DEFAULT '[]',          -- JSON array of logins
  updated_at  TEXT NOT NULL,
  PRIMARY KEY (project, number)
);

-- delivery cursor per identity (K3)
CREATE TABLE cursors (
  identity_id INTEGER PRIMARY KEY REFERENCES identities(id),
  last_seq    INTEGER NOT NULL DEFAULT 0
);

-- "new since your last visit" per person (dashboard)
CREATE TABLE visits (
  person_id   INTEGER PRIMARY KEY REFERENCES persons(id),
  last_seq    INTEGER NOT NULL DEFAULT 0,
  updated_at  TEXT NOT NULL
);

-- dashboard login sessions (GitHub OAuth)
CREATE TABLE web_sessions (
  token_hash  TEXT PRIMARY KEY,
  person_id   INTEGER NOT NULL REFERENCES persons(id),
  expires_at  TEXT NOT NULL
);
