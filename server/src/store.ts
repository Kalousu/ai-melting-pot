// Event store: append with seq + dedup by id, cursor reads, session state (K3, requirement 4).
import type { Database } from "bun:sqlite";
import {
  issueFromBranch,
  isCritical,
  type DraftEvent,
  type EventsPage,
  type IssueSource,
  type StoredEvent,
} from "@amp/shared";
import type { Identity } from "./auth.ts";

export type AppendResult = {
  stored: { id: string; seq: number; duplicate: boolean }[];
  rejected: { id: string; reason: string }[];
  /** Only newly stored events, in seq order (for broadcast and rules). */
  fresh: StoredEvent[];
};

export type EventRow = { seq: number; body: string; identity: string | null; person: string | null; critical: number };

export function rowToEvent(r: EventRow): StoredEvent {
  return { ...(JSON.parse(r.body) as DraftEvent), seq: r.seq, identity: r.identity, person: r.person, critical: r.critical === 1 };
}

/**
 * Append validated events. identity comes from the token (never from the client);
 * null only for relay/GitHub producers.
 */
export function appendEvents(db: Database, identity: Identity | null, drafts: DraftEvent[], person: string | null = identity?.person ?? null): AppendResult {
  const result: AppendResult = { stored: [], rejected: [], fresh: [] };
  const findById = db.query("SELECT seq, identity FROM events WHERE id = ?");
  const sessionOwner = db.query("SELECT identity_id FROM sessions WHERE session_id = ?");
  const insert = db.query(
    `INSERT INTO events (id, ts, type, identity, person, session_id, project, issue, critical, body)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?) RETURNING seq`,
  );

  db.transaction(() => {
    for (const e of drafts) {
      const existing = findById.get(e.id) as { seq: number; identity: string | null } | null;
      if (existing) {
        if (existing.identity === (identity?.name ?? null)) result.stored.push({ id: e.id, seq: existing.seq, duplicate: true });
        else result.rejected.push({ id: e.id, reason: "id_conflict" });
        continue;
      }
      if (identity && e.session_id) {
        const owner = sessionOwner.get(e.session_id) as { identity_id: number } | null;
        if (owner && owner.identity_id !== identity.id) {
          result.rejected.push({ id: e.id, reason: "foreign_session" });
          continue;
        }
      }
      const critical = isCritical(e.type);
      const { seq } = insert.get(
        e.id, e.ts, e.type, identity?.name ?? null, person, e.session_id, e.project, e.issue, critical ? 1 : 0, JSON.stringify(e),
      ) as { seq: number };
      result.stored.push({ id: e.id, seq, duplicate: false });
      const stored: StoredEvent = { ...e, seq, identity: identity?.name ?? null, person, critical };
      result.fresh.push(stored);
      if (identity && e.session_id) updateSession(db, identity, stored);
    }
  })();
  return result;
}

/** Keeps the sessions table (presence) in step with agent events. */
function updateSession(db: Database, identity: Identity, e: StoredEvent): void {
  if (!e.session_id) return;
  const cur = db.query("SELECT branch, issue, issue_source FROM sessions WHERE session_id = ?").get(e.session_id) as
    | { branch: string | null; issue: number | null; issue_source: IssueSource | null }
    | null;

  const branch =
    e.type === "session.started" || e.type === "session.idle" ? (e.payload.branch ?? cur?.branch ?? null) : (cur?.branch ?? null);
  let issue = cur?.issue ?? null;
  let source: IssueSource | null = cur?.issue_source ?? null;
  if (source !== "manual") {
    const fromBranch = branch ? issueFromBranch(branch) : null;
    if (e.issue != null) {
      issue = e.issue;
      source = fromBranch === e.issue ? "branch" : "prompt";
    } else if (issue == null && fromBranch != null) {
      issue = fromBranch;
      source = "branch";
    }
  }

  const status = e.type === "session.ended" ? "ended" : e.type === "session.idle" ? "idle" : "running";
  const clearHelp = e.type === "summary.published" || e.type === "session.ended";

  db.query(
    `INSERT INTO sessions (session_id, identity_id, project, branch, issue, issue_source, started_at, last_seen, status)
     VALUES ($sid, $iid, $project, $branch, $issue, $source, $ts, $ts, $status)
     ON CONFLICT(session_id) DO UPDATE SET
       branch = $branch, issue = $issue, issue_source = $source,
       last_seen = max(last_seen, $ts), status = $status,
       started_at = CASE WHEN $started THEN $ts ELSE started_at END,
       needs_help = CASE WHEN $clear THEN 0 ELSE needs_help END`,
  ).run({
    sid: e.session_id,
    iid: identity.id,
    project: e.project,
    branch,
    issue,
    source,
    ts: e.ts,
    status,
    started: e.type === "session.started" && e.payload.source === "startup" ? 1 : 0,
    clear: clearHelp ? 1 : 0,
  });
}

export function markNeedsHelp(db: Database, sessionId: string): void {
  db.query("UPDATE sessions SET needs_help = 1 WHERE session_id = ?").run(sessionId);
}

/** Cursor read: events with seq > after. seq has no gaps today, but callers must not rely on that. */
export function readEvents(db: Database, after: number, limit: number): EventsPage {
  const rows = db
    .query("SELECT seq, body, identity, person, critical FROM events WHERE seq > ? ORDER BY seq LIMIT ?")
    .all(after, limit + 1) as EventRow[];
  const has_more = rows.length > limit;
  const events = rows.slice(0, limit).map(rowToEvent);
  return { events, next_after: events.at(-1)?.seq ?? after, has_more };
}

export function headSeq(db: Database): number {
  return (db.query("SELECT coalesce(max(seq), 0) AS s FROM events").get() as { s: number }).s;
}

// ---- delivery cursor per identity (K3) ----
export function getCursor(db: Database, identityId: number): number {
  const r = db.query("SELECT last_seq FROM cursors WHERE identity_id = ?").get(identityId) as { last_seq: number } | null;
  return r?.last_seq ?? 0;
}

/** Cursors only move forward. */
export function advanceCursor(db: Database, identityId: number, seq: number): number {
  db.query(
    `INSERT INTO cursors (identity_id, last_seq) VALUES (?, ?)
     ON CONFLICT(identity_id) DO UPDATE SET last_seq = max(last_seq, excluded.last_seq)`,
  ).run(identityId, seq);
  return getCursor(db, identityId);
}

// ---- "new since last visit" per person ----
export function getLastVisit(db: Database, personId: number): number {
  const r = db.query("SELECT last_seq FROM visits WHERE person_id = ?").get(personId) as { last_seq: number } | null;
  return r?.last_seq ?? 0;
}

export function setLastVisit(db: Database, personId: number, seq: number, now = new Date()): void {
  db.query(
    `INSERT INTO visits (person_id, last_seq, updated_at) VALUES (?, ?, ?)
     ON CONFLICT(person_id) DO UPDATE SET last_seq = max(last_seq, excluded.last_seq), updated_at = excluded.updated_at`,
  ).run(personId, seq, now.toISOString());
}
