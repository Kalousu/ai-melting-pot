// Presence per person (requirement 2, A3): agents with current issue and status, plus human
// GitHub activity for people without agents. One row per person (A6).
import type { Database } from "bun:sqlite";
import type { AgentStatus, IssueSource, PresenceRow } from "@amp/shared";

export const ACTIVE_WINDOW_MS = 2 * 3600_000; // sessions seen in the last 2 h count as present
const IDLE_AFTER_MS = 10 * 60_000; // running but silent for 10 min → idle
const HUMAN_WINDOW_MS = 24 * 3600_000;

/** One rule for presence, issue view and agent detail. */
export function sessionStatus(s: { status: string; needs_help: number; last_seen: string }, now: Date): AgentStatus | "inactive" {
  const silentMs = now.getTime() - Date.parse(s.last_seen);
  if (s.status === "ended" || silentMs > ACTIVE_WINDOW_MS) return "inactive";
  if (s.needs_help === 1) return "needs_help";
  return s.status === "idle" || silentMs > IDLE_AFTER_MS ? "idle" : "running";
}

export function presence(db: Database, now = new Date()): PresenceRow[] {
  const since = new Date(now.getTime() - ACTIVE_WINDOW_MS).toISOString();
  const persons = db.query("SELECT id, github_login, name FROM persons WHERE enabled = 1 ORDER BY name").all() as {
    id: number;
    github_login: string;
    name: string;
  }[];
  const sessions = db.query(
    `SELECT s.session_id, s.issue, s.issue_source, s.branch, s.status, s.needs_help, s.started_at, s.last_seen, i.name AS identity
     FROM sessions s JOIN identities i ON i.id = s.identity_id
     WHERE i.person_id = ? AND s.status != 'ended' AND s.last_seen >= ?
     ORDER BY s.needs_help DESC, s.last_seen DESC`,
  );
  const human = db.query(
    `SELECT type, issue, ts FROM events
     WHERE person = ? AND identity IS NULL AND type IN ('git.pushed','git.branch_created','pr.opened','pr.merged','issue.assigned')
       AND ts >= ? ORDER BY ts DESC LIMIT 1`,
  );

  return persons.map((p) => {
    const rows = sessions.all(p.id, since) as {
      session_id: string;
      issue: number | null;
      issue_source: IssueSource | null;
      branch: string | null;
      status: string;
      needs_help: number;
      started_at: string;
      last_seen: string;
      identity: string;
    }[];
    const h = human.get(p.github_login, new Date(now.getTime() - HUMAN_WINDOW_MS).toISOString()) as { type: string; issue: number | null; ts: string } | null;
    return {
      person: p.github_login,
      name: p.name,
      agents: rows.map((r) => ({
        identity: r.identity,
        session_id: r.session_id,
        issue: r.issue,
        issue_source: r.issue_source,
        branch: r.branch,
        status: sessionStatus(r, now) as AgentStatus, // the query only returns active sessions
        since: r.started_at,
        last_seen: r.last_seen,
      })),
      // GitHub activity only for people without a visible agent (A3), to keep rows short (A6)
      human_activity: h && rows.length === 0 ? { issue: h.issue, kind: h.type, ts: h.ts } : null,
    };
  });
}
