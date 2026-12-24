import type { Database } from "bun:sqlite";
import {
  CLOSED_WINDOW_MS,
  DECISION_LIFETIME_MS,
  QUESTION_LIFETIME_MS,
  STALE_AFTER_MS,
  type ClosedIssueRow,
  type CurrentDecision,
  type Decision,
  type DecisionWithStatus,
  type IssueDetail,
  type IssueRow,
  type Payload,
  type PullInfo,
  type QuestionInfo,
  type SessionDetail,
  type SessionInfo,
  type StoredEvent,
  type Timeline,
  type ToolStats,
} from "@amp/shared";
import { ACTIVE_WINDOW_MS, sessionStatus } from "./presence.ts";
import { overlapsOfIssue } from "./rules/overlaps.ts";
import { rowToEvent, type EventRow } from "./store.ts";

const MAX_TIMELINE = 200;
const MAX_FILES = 50;
const MAX_SESSIONS = 20;
const MAX_DECISIONS = 20;
const MAX_CURRENT_DECISIONS = 200;
const MAX_QUESTIONS = 50;
const LATE_ARRIVALS_COVERED = 50;

type SessionRow = Omit<SessionInfo, "status"> & { status: string; needs_help: number };
const SESSION_SELECT = `
  SELECT s.session_id, i.name AS identity, p.github_login AS person, p.name AS name, s.project, s.issue, s.issue_source,
         s.branch, s.status, s.needs_help, s.started_at AS since, s.last_seen
  FROM sessions s JOIN identities i ON i.id = s.identity_id JOIN persons p ON p.id = i.person_id`;

const toSession = ({ needs_help, ...r }: SessionRow, now: Date): SessionInfo => ({ ...r, status: sessionStatus({ ...r, needs_help }, now) });

type PullRow = Omit<PullInfo, "draft"> & { draft: number; linked_issues: string };
const PULL_SELECT = "SELECT number, title, branch, state, draft, linked_issues, updated_at FROM pulls";
const toPull = ({ linked_issues: _, draft, ...r }: PullRow): PullInfo => ({ ...r, draft: draft === 1 });

function latestTimestamp(...ts: (string | null | undefined)[]): string | null {
  const ms = ts.filter((t): t is string => !!t).map((t) => Date.parse(t));
  return ms.length ? new Date(Math.max(...ms)).toISOString() : null;
}

export const EFFECTIVE_ISSUE = "CASE WHEN s.issue_source = 'manual' THEN s.issue ELSE coalesce(e.issue, s.issue) END";

const issueKey = (project: string, number: number) => `${project}#${number}`;

function pullsByIssue(db: Database, state: PullInfo["state"]): Map<string, PullInfo> {
  const out = new Map<string, PullInfo>();
  const rows = db.query(`${PULL_SELECT.replace("SELECT", "SELECT project,")} WHERE state = ? ORDER BY updated_at`).all(state) as (PullRow & { project: string })[];
  for (const { project, ...row } of rows) for (const n of JSON.parse(row.linked_issues) as number[]) out.set(issueKey(project, n), toPull(row));
  return out;
}

export function openIssues(db: Database, now = new Date()): IssueRow[] {
  const issues = db.query("SELECT project, number, title, assignees, updated_at FROM issues WHERE state = 'open' ORDER BY number DESC LIMIT 500").all() as {
    project: string;
    number: number;
    title: string;
    assignees: string;
    updated_at: string;
  }[];
  const key = issueKey;

  const agents = new Map<string, IssueRow["agents"]>();
  const active = db
    .query(`${SESSION_SELECT} WHERE s.issue IS NOT NULL AND s.status != 'ended' AND s.last_seen >= ? ORDER BY s.last_seen DESC`)
    .all(new Date(now.getTime() - ACTIVE_WINDOW_MS).toISOString()) as SessionRow[];
  for (const row of active) {
    const { session_id, identity, person, name, status } = toSession(row, now);
    const k = key(row.project, row.issue!);
    agents.set(k, [...(agents.get(k) ?? []), { session_id, identity, person, name, status }]);
  }

  const seen = new Map<string, string>();
  for (const r of db.query("SELECT project, issue, max(last_seen) AS ts FROM sessions WHERE issue IS NOT NULL GROUP BY project, issue").all() as { project: string; issue: number; ts: string }[])
    seen.set(key(r.project, r.issue), r.ts);

  const pushed = new Map<string, string>();
  for (const r of db
    .query("SELECT project, issue, max(ts) AS ts FROM events WHERE type = 'git.pushed' AND ts >= ? AND issue IS NOT NULL GROUP BY project, issue")
    .all(new Date(now.getTime() - STALE_AFTER_MS).toISOString()) as { project: string; issue: number; ts: string }[])
    pushed.set(key(r.project, r.issue), r.ts);

  const pulls = pullsByIssue(db, "open");

  const lastEvent = db.query(
    `SELECT max(ts) AS ts FROM (
       SELECT e.ts FROM events e LEFT JOIN sessions s ON s.session_id = e.session_id
       WHERE e.issue = $n AND e.project = $project AND ${EFFECTIVE_ISSUE} = $n ORDER BY e.seq DESC LIMIT ${LATE_ARRIVALS_COVERED})`,
  );
  return issues.map((i) => {
    const k = key(i.project, i.number);
    const pull = pulls.get(k) ?? null;
    const event = lastEvent.get({ n: i.number, project: i.project }) as { ts: string | null };
    return {
      project: i.project,
      number: i.number,
      title: i.title,
      assignees: JSON.parse(i.assignees) as string[],
      last_activity: latestTimestamp(i.updated_at, event.ts, seen.get(k), pull?.updated_at)!,
      pushed_at: pushed.get(k) ?? null,
      agents: agents.get(k) ?? [],
      pull,
    };
  });
}

export function closedIssues(db: Database, now = new Date()): ClosedIssueRow[] {
  const rows = db
    .query(
      `SELECT i.project, i.number, i.title, i.assignees, max(e.ts) AS closed_at
       FROM events e JOIN issues i ON i.project = e.project AND i.number = e.issue AND i.state = 'closed'
       WHERE e.type = 'issue.closed' AND e.ts >= ? GROUP BY i.project, i.number ORDER BY closed_at DESC, i.number DESC LIMIT 200`,
    )
    .all(new Date(now.getTime() - CLOSED_WINDOW_MS).toISOString()) as (Omit<ClosedIssueRow, "assignees" | "pull"> & { assignees: string })[];
  const merged = pullsByIssue(db, "merged");
  return rows.map((r) => ({ ...r, assignees: JSON.parse(r.assignees) as string[], pull: merged.get(issueKey(r.project, r.number)) ?? null }));
}

type Params = Record<string, string | number | null>;

function toolStats(db: Database, from: string, params: Params): { stats: ToolStats; newest: string | null } {
  const { newest, ...counts } = db
    .query(
      `${from} SELECT coalesce(sum(e.type IN ('tool.succeeded', 'tool.failed')), 0) AS calls,
         coalesce(sum(e.type = 'tool.failed'), 0) AS failures, max(e.ts) AS newest FROM scope e`,
    )
    .get(params) as { calls: number; failures: number; newest: string | null };
  const files = db
    .query(
      `${from} SELECT json_extract(e.body, '$.payload.target') AS path, count(*) AS edits FROM scope e
       WHERE e.type = 'tool.succeeded' AND json_extract(e.body, '$.payload.tool') IN ('Edit', 'Write', 'MultiEdit', 'NotebookEdit')
         AND path IS NOT NULL AND path != '(outside repo)'
       GROUP BY path ORDER BY edits DESC, path LIMIT ${MAX_FILES}`,
    )
    .all(params) as { path: string; edits: number }[];
  return { stats: { ...counts, files }, newest };
}

function timeline(db: Database, from: string, params: Params, hidden: string[]): Timeline {
  const rows = db
    .query(
      `${from} SELECT e.seq, e.body, e.identity, e.person, e.critical FROM scope e
       WHERE e.type NOT IN (${hidden.map((t) => `'${t}'`).join(", ") || "''"}) ORDER BY e.ts DESC, e.seq DESC LIMIT ${MAX_TIMELINE + 1}`,
    )
    .all(params) as EventRow[];
  return { events: rows.slice(0, MAX_TIMELINE).map(rowToEvent), truncated: rows.length > MAX_TIMELINE };
}

type DecisionRow = EventRow & { withdrawn_at: string | null; withdrawn_by: string | null };
const DECISION_COLUMNS = "e.seq, e.body, e.identity, e.person, e.critical, st.at AS withdrawn_at, coalesce(w.name, st.person) AS withdrawn_by";
const DECISION_STATUS = "LEFT JOIN decision_status st ON st.decision_id = e.id AND st.valid = 0 LEFT JOIN persons w ON w.github_login = st.person";

const toDecision = (r: DecisionRow): DecisionWithStatus => ({
  ...(rowToEvent(r) as Decision),
  withdrawn: r.withdrawn_at && r.withdrawn_by ? { by: r.withdrawn_by, at: r.withdrawn_at } : null,
});

function decisions(db: Database, from: string, params: Params): DecisionWithStatus[] {
  const rows = db
    .query(`${from} SELECT ${DECISION_COLUMNS} FROM scope e ${DECISION_STATUS} WHERE e.type = 'decision.published' ORDER BY e.ts DESC, e.seq DESC LIMIT ${MAX_DECISIONS}`)
    .all(params) as DecisionRow[];
  return rows.map(toDecision);
}

export function currentDecisions(db: Database, now = new Date()): CurrentDecision[] {
  const rows = db
    .query(
      `SELECT ${DECISION_COLUMNS}, p.name AS by, ${EFFECTIVE_ISSUE} AS effective_issue,
         (SELECT title FROM issues i WHERE i.project = e.project AND i.number = ${EFFECTIVE_ISSUE}) AS issue_title
       FROM events e LEFT JOIN sessions s ON s.session_id = e.session_id JOIN persons p ON p.github_login = e.person AND p.enabled = 1 ${DECISION_STATUS}
       WHERE e.type = 'decision.published' AND e.ts >= ? ORDER BY e.ts DESC, e.seq DESC LIMIT ${MAX_CURRENT_DECISIONS}`,
    )
    .all(new Date(now.getTime() - DECISION_LIFETIME_MS).toISOString()) as (DecisionRow & Pick<CurrentDecision, "by" | "effective_issue" | "issue_title">)[];
  return rows.map((r) => ({ ...toDecision(r), by: r.by, effective_issue: r.effective_issue, issue_title: r.issue_title }));
}

type QuestionRow = Pick<QuestionInfo, "id" | "asked_at" | "by" | "identity" | "session_id" | "project" | "issue" | "issue_title"> & {
  payload: string;
  answer: string | null;
  answered_by: string | null;
  answered_at: string | null;
  session_over: number;
};
const questionSelect = (from: string) => `
  SELECT e.id, e.ts AS asked_at, p.name AS by, e.identity, e.session_id, e.project, ${EFFECTIVE_ISSUE} AS issue, json_extract(e.body, '$.payload') AS payload,
    (SELECT title FROM issues i WHERE i.project = e.project AND i.number = ${EFFECTIVE_ISSUE}) AS issue_title,
    a.answer, coalesce(w.name, a.person) AS answered_by, a.at AS answered_at, coalesce(s.status, 'ended') = 'ended' AS session_over
  FROM ${from} e LEFT JOIN sessions s ON s.session_id = e.session_id JOIN persons p ON p.github_login = e.person AND p.enabled = 1
    LEFT JOIN question_answers a ON a.question_id = e.id LEFT JOIN persons w ON w.github_login = a.person
  WHERE e.type = 'question.asked'`;

function toQuestions(db: Database, rows: QuestionRow[]): QuestionInfo[] {
  const persons = db.query("SELECT github_login AS login, name FROM persons WHERE enabled = 1").all() as { login: string; name: string }[];
  const addressee = (said: string | undefined): QuestionInfo["to"] => {
    const wanted = said?.trim().replace(/^@/, "").toLowerCase();
    if (!wanted) return null;
    return persons.find((p) => [p.login.toLowerCase(), p.name.toLowerCase()].includes(wanted)) ?? { login: null, name: said!.trim() };
  };
  return rows.map(({ payload, answer, answered_by, answered_at, session_over, ...r }) => {
    const { question, to } = JSON.parse(payload) as Payload<"question.asked">;
    return {
      ...r,
      question,
      to: addressee(to),
      answer: answer !== null && answered_by && answered_at ? { text: answer, by: answered_by, at: answered_at } : null,
      answer_reaches: !session_over ? "session" : r.issue ? "issue" : "nobody",
    };
  });
}

const questions = (db: Database, from: string, params: Params): QuestionInfo[] =>
  toQuestions(db, db.query(`${from} ${questionSelect("scope")} ORDER BY e.ts DESC, e.seq DESC LIMIT ${MAX_QUESTIONS}`).all(params) as QuestionRow[]);

export function openQuestions(db: Database, now = new Date()): QuestionInfo[] {
  const since = new Date(now.getTime() - QUESTION_LIFETIME_MS).toISOString();
  return toQuestions(db, db.query(`${questionSelect("events")} AND a.question_id IS NULL AND e.ts >= ? ORDER BY e.ts DESC, e.seq DESC LIMIT ${MAX_QUESTIONS}`).all(since) as QuestionRow[]);
}

// SQLite never reorders a CROSS JOIN; with a plain JOIN it walks all events here: https://www.sqlite.org/optoverview.html#crossjoin
export const ISSUE_SCOPE = `
  WITH hits(seq) AS (
    SELECT seq FROM events WHERE issue = $n
    UNION SELECT e.seq FROM sessions s CROSS JOIN events e ON e.session_id = s.session_id WHERE s.issue = $n
    UNION SELECT e.seq FROM events e, json_each(e.body, '$.payload.linked_issues') l WHERE e.type IN ('pr.opened', 'pr.merged') AND l.value = $n
  ), scope AS (
    SELECT e.* FROM hits CROSS JOIN events e ON e.seq = hits.seq LEFT JOIN sessions s ON s.session_id = e.session_id
    WHERE ($project IS NULL OR e.project = $project) AND (e.type IN ('pr.opened', 'pr.merged') OR ${EFFECTIVE_ISSUE} = $n)
  )`;
const ISSUE_HIDDEN = ["tool.started", "tool.succeeded", "tool.failed", "session.idle", "session.ended", "context.injected"];

export function issueDetail(db: Database, number: number, withTools: boolean, now = new Date()): IssueDetail | null {
  const row = db.query("SELECT project, title, state, assignees, updated_at FROM issues WHERE number = ? ORDER BY updated_at DESC LIMIT 1").get(number) as {
    project: string;
    title: string;
    state: "open" | "closed";
    assignees: string;
    updated_at: string;
  } | null;
  const params = { n: number, project: row?.project ?? null };
  const sessions = (
    db.query(`${SESSION_SELECT} WHERE s.issue = $n AND ($project IS NULL OR s.project = $project) ORDER BY s.last_seen DESC LIMIT ${MAX_SESSIONS}`).all(params) as SessionRow[]
  ).map((s) => toSession(s, now));
  const pulls = (
    db
      .query(
        `${PULL_SELECT} WHERE ($project IS NULL OR project = $project)
           AND EXISTS (SELECT 1 FROM json_each(pulls.linked_issues) WHERE value = $n) ORDER BY updated_at DESC, number DESC`,
      )
      .all(params) as PullRow[]
  ).map(toPull);
  const history = timeline(db, ISSUE_SCOPE, params, withTools ? [] : ISSUE_HIDDEN);
  const { stats, newest } = toolStats(db, ISSUE_SCOPE, params);
  if (!row && !sessions.length && !newest) return null;
  return {
    number,
    issue: row && { project: row.project, title: row.title, state: row.state, assignees: JSON.parse(row.assignees) as string[] },
    last_activity: latestTimestamp(row?.updated_at, sessions[0]?.last_seen, pulls[0]?.updated_at, newest),
    sessions,
    pulls,
    decisions: decisions(db, ISSUE_SCOPE, params),
    questions: questions(db, ISSUE_SCOPE, params),
    overlaps: params.project ? overlapsOfIssue(db, params.project, number, now) : [],
    ...stats,
    ...history,
  };
}

const SESSION_SCOPE = "WITH scope AS (SELECT * FROM events WHERE session_id = $sid)";

export function sessionDetail(db: Database, sessionId: string, withTools: boolean, now = new Date()): SessionDetail | null {
  const row = db.query(`${SESSION_SELECT} WHERE s.session_id = ?`).get(sessionId) as SessionRow | null;
  if (!row) return null;
  const params = { sid: sessionId };
  const select = (where: string, extra: Record<string, string> = {}): StoredEvent[] =>
    (db.query(`${SESSION_SCOPE} SELECT seq, body, identity, person, critical FROM scope WHERE ${where}`).all({ ...params, ...extra }) as EventRow[]).map(rowToEvent);

  let alert: SessionDetail["alert"] = null;
  const event = row.needs_help === 1 ? select("type = 'alert.threshold' ORDER BY seq DESC LIMIT 1")[0] : undefined;
  if (event?.type === "alert.threshold") {
    const failures = select(
      `type = 'tool.failed' AND ts >= $since AND coalesce(json_extract(body, '$.payload.is_interrupt'), 0) = 0
         AND ($sig = '' OR json_extract(body, '$.payload.error_signature') = $sig) ORDER BY ts, seq LIMIT ${MAX_TIMELINE}`,
      { since: new Date(Date.parse(event.ts) - event.payload.window_s * 1000).toISOString(), sig: event.payload.error_signature ?? "" },
    );
    alert = { event, failures: failures.filter((f) => f.type === "tool.failed") };
  }
  const title = row.issue
    ? (db.query("SELECT title FROM issues WHERE project = ? AND number = ?").get(row.project, row.issue) as { title: string } | null)
    : null;
  return {
    session: toSession(row, now),
    issue_title: title?.title ?? null,
    summaries: select("type = 'summary.published' ORDER BY seq DESC LIMIT 20").filter((e) => e.type === "summary.published"),
    decisions: decisions(db, SESSION_SCOPE, params),
    questions: questions(db, SESSION_SCOPE, params),
    alert,
    ...toolStats(db, SESSION_SCOPE, params).stats,
    ...timeline(db, SESSION_SCOPE, params, withTools ? [] : ["tool.started", "tool.succeeded", "context.injected"]),
  };
}
