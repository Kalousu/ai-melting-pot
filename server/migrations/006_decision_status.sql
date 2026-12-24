-- Decisions someone marked as no longer valid, or valid again (#59). No row means: valid.
CREATE TABLE decision_status (
  decision_id  TEXT PRIMARY KEY,
  valid        INTEGER NOT NULL,
  person       TEXT NOT NULL,
  at           TEXT NOT NULL
);
