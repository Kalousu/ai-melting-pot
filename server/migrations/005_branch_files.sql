-- Which file was changed on which branch that is not merged yet (#48, ADR 0004).
-- edits: by agents with a file tool; pushed: the change is on GitHub; person: who changed it last.
CREATE TABLE branch_files (
  project  TEXT NOT NULL,
  branch   TEXT NOT NULL,
  path     TEXT NOT NULL,
  issue    INTEGER,
  person   TEXT,
  edits    INTEGER NOT NULL DEFAULT 0,
  pushed   INTEGER NOT NULL DEFAULT 0,
  last_at  TEXT NOT NULL,
  PRIMARY KEY (project, branch, path)
);
CREATE INDEX branch_files_path ON branch_files(project, path);
-- Changes made before a pull request was merged or closed no longer count.
ALTER TABLE pulls ADD COLUMN closed_at TEXT;
-- Poll GitHub once from the start so existing rows get closed_at. Known events dedup by their stable id.
DELETE FROM kv WHERE key = 'github.poll.since';
