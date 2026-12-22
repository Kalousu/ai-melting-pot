-- Current state of pull requests (issue view, #33). Events only know "opened" and "merged";
-- a PR closed without merging would look open forever.
CREATE TABLE pulls (
  project        TEXT NOT NULL,
  number         INTEGER NOT NULL,
  title          TEXT NOT NULL,
  branch         TEXT NOT NULL,
  state          TEXT NOT NULL,                    -- open | closed | merged
  draft          INTEGER NOT NULL DEFAULT 0,
  linked_issues  TEXT NOT NULL DEFAULT '[]',       -- JSON array of issue numbers
  updated_at     TEXT NOT NULL,
  PRIMARY KEY (project, number)
);
-- Poll GitHub once from the start so existing PRs get a row. Known events dedup by their stable id.
DELETE FROM kv WHERE key = 'github.poll.since';
