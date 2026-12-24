import type { Database } from "bun:sqlite";
import { CONTEXT_LIMITS, DECISION_LIFETIME_MS, LIMITS, sanitizeText, type Payload, type SessionContext, type TeamState } from "@amp/shared";
import type { Identity } from "./auth.ts";
import { ACTIVE_WINDOW_MS } from "./presence.ts";
import { changedElsewhere } from "./rules/overlaps.ts";
import { EFFECTIVE_ISSUE, openQuestions } from "./views.ts";

const MAX_SESSIONS_PER_RESPONSE = 10;
const MAX_ANSWERS = 10;
const ANSWER_LIFETIME_MS = DECISION_LIFETIME_MS;
const NO_SESSION = "";
const OPENED_BY_TEAM = "author IN (SELECT github_login FROM persons WHERE enabled = 1)";

type Session = { session_id: string; project: string; branch: string | null; issue: number | null };
type Params = Record<string, string | number | null>;

export function contextsFor(db: Database, identity: Identity, sessionIds: (string | null)[], now: Date): SessionContext[] {
  const ownSession = db.query("SELECT session_id, project, branch, issue FROM sessions WHERE session_id = ? AND identity_id = ?");
  const latest = [...new Set(sessionIds)].slice(-MAX_SESSIONS_PER_RESPONSE);
  try {
    return latest.flatMap((id) => {
      const session = id === null ? null : (ownSession.get(id, identity.id) as Session | null);
      return session ? [sessionContext(db, session, now)] : [];
    });
  } catch (e) {
    console.error("context failed, events are stored:", (e as Error).message);
    return [];
  }
}

export function teamState(db: Database, identity: Identity, at: Pick<Session, "project" | "branch" | "issue">, now: Date): TeamState {
  const { session_id: _, withdrawn_decisions: __, ...state } = sessionContext(db, { ...at, session_id: NO_SESSION }, now, "on request");
  const open_questions = openQuestions(db, now)
    .filter((q) => q.project === at.project)
    .map((q) => ({ question: q.question, by: q.by, to: q.to?.name ?? null, issue: q.issue, at: q.asked_at }));
  return { ...state, identity: identity.name, open_questions };
}

function sessionContext(db: Database, s: Session, now: Date, purpose: "hint" | "on request" = "hint"): SessionContext {
  const params: Params = { sid: s.session_id, project: s.project, issue: s.issue };
  return {
    session_id: s.session_id,
    issue: s.issue === null ? null : issueOf(db, s.project, s.issue),
    last_summary: s.issue === null ? null : lastSummary(db, params),
    others: others(db, params, now),
    decisions: decisions(db, params, now, purpose),
    answers: answers(db, params, now),
    withdrawn_decisions: withdrawnDecisions(db, params, now),
    changed_elsewhere: changedElsewhere(db, s.project, s.branch, now),
  };
}

function issueOf(db: Database, project: string, number: number): SessionContext["issue"] {
  const row = db.query(`SELECT title, assignees, ${OPENED_BY_TEAM} AS by_team FROM issues WHERE project = ? AND number = ?`).get(project, number) as
    | { title: string; assignees: string; by_team: number | null }
    | null;
  const pull = db
    .query(
      `SELECT number, branch, draft FROM pulls WHERE project = ? AND state = 'open' AND ${OPENED_BY_TEAM}
         AND EXISTS (SELECT 1 FROM json_each(pulls.linked_issues) WHERE value = ?) ORDER BY updated_at DESC LIMIT 1`,
    )
    .get(project, number) as { number: number; branch: string; draft: number } | null;
  const byTeam = row?.by_team === 1;
  return {
    number,
    opened_by: !row ? "unknown" : byTeam ? "team" : "outsider",
    title: row && byTeam ? row.title : null,
    assignees: row ? namesOf(db, JSON.parse(row.assignees) as string[]) : [],
    pull: pull && { ...pull, draft: pull.draft === 1 },
  };
}

function namesOf(db: Database, logins: string[]): string[] {
  const byLogin = db.query("SELECT name FROM persons WHERE github_login = ? AND enabled = 1");
  return logins.flatMap((l) => (byLogin.get(l) as { name: string } | null)?.name ?? []).slice(0, LIMITS.listItems);
}

function lastSummary(db: Database, { sid, project, issue }: Params): SessionContext["last_summary"] {
  const row = db
    .query(
      `SELECT e.id, e.ts AS at, p.name AS by, json_extract(e.body, '$.payload') AS payload
       FROM events e JOIN sessions s ON s.session_id = e.session_id JOIN persons p ON p.github_login = e.person AND p.enabled = 1
       WHERE e.type = 'summary.published' AND e.project = $project AND e.session_id != $sid AND ${EFFECTIVE_ISSUE} = $issue
       ORDER BY e.ts DESC, e.seq DESC LIMIT 1`,
    )
    .get({ sid: sid!, project: project!, issue: issue! }) as { id: string; at: string; by: string; payload: string } | null;
  if (!row) return null;
  const p = JSON.parse(row.payload) as Payload<"summary.published">;
  const short = (t: string) => sanitizeText(t, CONTEXT_LIMITS.summaryText);
  return { id: row.id, by: row.by, at: row.at, done: short(p.done), open: short(p.open), next_step: short(p.next_step) };
}

function others(db: Database, params: Params, now: Date): SessionContext["others"] {
  const rows = db
    .query(
      `SELECT p.name AS person, i.name AS identity, s.issue, s.branch, max(s.last_seen) AS last_seen,
         (SELECT title FROM issues WHERE project = s.project AND number = s.issue AND ${OPENED_BY_TEAM}) AS issue_title
       FROM sessions s JOIN identities i ON i.id = s.identity_id JOIN persons p ON p.id = i.person_id AND p.enabled = 1
       WHERE s.project = $project AND s.session_id != $sid AND s.issue IS NOT NULL AND s.status != 'ended' AND s.last_seen >= $since
       GROUP BY p.id, s.issue ORDER BY coalesce(s.issue = $issue, 0) DESC, last_seen DESC LIMIT ${CONTEXT_LIMITS.others}`,
    )
    .all({ ...params, since: new Date(now.getTime() - ACTIVE_WINDOW_MS).toISOString() });
  return rows as SessionContext["others"];
}

// SQLite never reorders a CROSS JOIN; with a plain JOIN it walks all events here: https://www.sqlite.org/optoverview.html#crossjoin
function answers(db: Database, params: Params, now: Date): SessionContext["answers"] {
  const rows = db
    .query(
      `SELECT e.id, json_extract(e.body, '$.payload.question') AS question, a.answer, w.name AS by, a.at, e.session_id = $sid AS own, ${EFFECTIVE_ISSUE} AS effective_issue
       FROM question_answers a CROSS JOIN events e ON e.id = a.question_id LEFT JOIN sessions s ON s.session_id = e.session_id
         JOIN persons p ON p.github_login = e.person AND p.enabled = 1 JOIN persons w ON w.github_login = a.person AND w.enabled = 1
       WHERE e.project = $project AND a.at >= $since AND (e.session_id = $sid OR effective_issue = $issue) ORDER BY a.at DESC LIMIT ${MAX_ANSWERS}`,
    )
    .all({ ...params, since: new Date(now.getTime() - ANSWER_LIFETIME_MS).toISOString() }) as (Omit<SessionContext["answers"][number], "own"> & { own: number; effective_issue: number | null })[];
  return rows.map(({ effective_issue: _, own, question, ...r }) => ({ ...r, question: sanitizeText(question, LIMITS.shortText), own: own === 1 }));
}

function decisions(db: Database, params: Params, now: Date, purpose: "hint" | "on request"): SessionContext["decisions"] {
  const limit = purpose === "on request" ? CONTEXT_LIMITS.decisionsOnRequest : CONTEXT_LIMITS.decisions;
  const rows = db
    .query(
      `SELECT e.id, e.ts AS at, p.name AS by, ${EFFECTIVE_ISSUE} AS effective_issue, json_extract(e.body, '$.payload') AS payload
       FROM events e LEFT JOIN sessions s ON s.session_id = e.session_id JOIN persons p ON p.github_login = e.person AND p.enabled = 1
         LEFT JOIN decision_status st ON st.decision_id = e.id
       WHERE e.type = 'decision.published' AND e.project = $project AND e.ts >= $since
         AND coalesce(st.valid, 1) = 1 AND (e.session_id != $sid OR st.valid = 1)
       ORDER BY coalesce(effective_issue = $issue, 0) DESC, e.ts DESC, e.seq DESC LIMIT ${limit}`,
    )
    .all({ ...params, since: new Date(now.getTime() - DECISION_LIFETIME_MS).toISOString() }) as {
    id: string;
    at: string;
    by: string;
    effective_issue: number | null;
    payload: string;
  }[];
  return rows.map(({ id, at, by, effective_issue, payload }) => {
    const p = JSON.parse(payload) as Payload<"decision.published">;
    const files = p.files ?? [];
    const canBecomeRelevant = purpose === "on request" || files.length > 0 || (effective_issue !== null && effective_issue === params.issue);
    return {
      id,
      by,
      at,
      issue: effective_issue,
      title: sanitizeText(p.title, LIMITS.shortText),
      files,
      text: canBecomeRelevant ? { decision: sanitizeText(p.decision, CONTEXT_LIMITS.decisionText), reason: sanitizeText(p.reason, CONTEXT_LIMITS.reasonText) } : null,
    };
  });
}

// SQLite never reorders a CROSS JOIN; with a plain JOIN it walks all events here: https://www.sqlite.org/optoverview.html#crossjoin
function withdrawnDecisions(db: Database, { sid, project }: Params, now: Date): SessionContext["withdrawn_decisions"] {
  const rows = db
    .query(
      `SELECT e.id, json_extract(e.body, '$.payload.title') AS title, coalesce(w.name, st.person) AS by, st.at, e.session_id = $sid AS own
       FROM decision_status st CROSS JOIN events e ON e.id = st.decision_id JOIN persons p ON p.github_login = e.person AND p.enabled = 1
         LEFT JOIN persons w ON w.github_login = st.person
       WHERE st.valid = 0 AND e.project = $project AND st.at >= $since ORDER BY st.at DESC LIMIT ${CONTEXT_LIMITS.decisions}`,
    )
    .all({ sid: sid!, project: project!, since: new Date(now.getTime() - DECISION_LIFETIME_MS).toISOString() }) as (Omit<SessionContext["withdrawn_decisions"][number], "own"> & { own: number })[];
  return rows.map((r) => ({ ...r, title: sanitizeText(r.title, LIMITS.shortText), own: r.own === 1 }));
}
