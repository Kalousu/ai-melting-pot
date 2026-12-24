import type { Database } from "bun:sqlite";
import { BRANCH_FORGOTTEN_AFTER_MS } from "./rules/overlaps.ts";

export function prune(db: Database, retentionDays: number, now = new Date()): { events: number; sessions: number; webSessions: number } {
  const nowIso = now.toISOString();
  const webSessions = db.query("DELETE FROM web_sessions WHERE expires_at <= ?").run(nowIso).changes;
  db.query("DELETE FROM branch_files WHERE last_at < ?").run(new Date(now.getTime() - BRANCH_FORGOTTEN_AFTER_MS).toISOString());
  if (retentionDays <= 0) return { events: 0, sessions: 0, webSessions };
  const cutoff = new Date(now.getTime() - retentionDays * 86400_000).toISOString();
  // SQLite can hand out the highest rowid again after a delete, so the newest event stays: https://www.sqlite.org/autoinc.html
  const events = db.query("DELETE FROM events WHERE ts < ? AND seq < (SELECT max(seq) FROM events)").run(cutoff).changes;
  const sessions = db.query("DELETE FROM sessions WHERE last_seen < ?").run(cutoff).changes;
  db.run("DELETE FROM decision_status WHERE decision_id NOT IN (SELECT id FROM events WHERE type = 'decision.published')");
  db.run("DELETE FROM question_answers WHERE question_id NOT IN (SELECT id FROM events WHERE type = 'question.asked')");
  return { events, sessions, webSessions };
}

export function issueMappingRate(db: Database, days = 7, now = new Date()): { mapped: number; total: number; rate: number | null } {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  const r = db
    .query(
      `SELECT count(*) AS total, sum(CASE WHEN e.issue IS NOT NULL OR s.issue IS NOT NULL THEN 1 ELSE 0 END) AS mapped
       FROM events e LEFT JOIN sessions s ON s.session_id = e.session_id
       WHERE e.identity IS NOT NULL AND e.type IN ('tool.succeeded', 'tool.failed') AND e.ts >= ?`,
    )
    .get(since) as { total: number; mapped: number | null };
  const mapped = r.mapped ?? 0;
  return { mapped, total: r.total, rate: r.total ? mapped / r.total : null };
}

export function contextCost(db: Database, days = 7, now = new Date()): { sessions: number; notes: number; chars: number } {
  const since = new Date(now.getTime() - days * 86400_000).toISOString();
  return db
    .query(
      `SELECT count(DISTINCT session_id) AS sessions, count(*) AS notes, coalesce(sum(json_extract(body, '$.payload.chars')), 0) AS chars
       FROM events WHERE type = 'context.injected' AND ts >= ?`,
    )
    .get(since) as { sessions: number; notes: number; chars: number };
}

export function startMaintenance(db: Database, retentionDays: number): () => void {
  const run = () => {
    try {
      const r = prune(db, retentionDays);
      if (r.events || r.sessions) console.log(`retention: removed ${r.events} events, ${r.sessions} sessions`);
    } catch (e) {
      console.error("maintenance failed:", (e as Error).message);
    }
  };
  run();
  const t = setInterval(run, 6 * 3600_000);
  return () => clearInterval(t);
}
