// Limited retention (security rules: "begrenzte Aufbewahrung") and housekeeping.
// The retention period itself is an open decision (07); default 90 days, AMP_RETENTION_DAYS overrides.
import type { Database } from "bun:sqlite";

export function prune(db: Database, retentionDays: number, now = new Date()): { events: number; sessions: number; webSessions: number } {
  const nowIso = now.toISOString();
  const webSessions = db.query("DELETE FROM web_sessions WHERE expires_at <= ?").run(nowIso).changes;
  if (retentionDays <= 0) return { events: 0, sessions: 0, webSessions };
  const cutoff = new Date(now.getTime() - retentionDays * 86400_000).toISOString();
  // keep the newest event so seq never restarts below a cursor (rowid reuse, ADR 0001 V5)
  const events = db.query("DELETE FROM events WHERE ts < ? AND seq < (SELECT max(seq) FROM events)").run(cutoff).changes;
  const sessions = db.query("DELETE FROM sessions WHERE last_seen < ?").run(cutoff).changes;
  return { events, sessions, webSessions };
}

/**
 * Share of agent activity mapped to an issue (Phase 1 acceptance: ≥ 80 %), team level only.
 * Measured on tool events of the last `days` days; an event counts as mapped if it carried an issue
 * or its session got one later (PR text, manual).
 */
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
