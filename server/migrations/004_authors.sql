-- Who opened an issue or pull request, only if that person is on the team. NULL means: opened by someone else.
-- The repo is public, so text by others must never reach an agent's context (#47, ADR 0005).
ALTER TABLE issues ADD COLUMN author TEXT;
ALTER TABLE pulls ADD COLUMN author TEXT;
-- Poll GitHub once from the start so existing rows get their author. Known events dedup by their stable id.
DELETE FROM kv WHERE key = 'github.poll.since';
