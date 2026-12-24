import type { Database } from "bun:sqlite";
import { SCHEMA_VERSION, issueFromBranch, type DraftEvent, type Overlap, type SessionContext, type StoredEvent } from "@amp/shared";
import { stableUuid } from "../github/map.ts";

export const BRANCH_FORGOTTEN_AFTER_MS = 14 * 86400_000;
const MAX_FILES_IN_CONTEXT = 300;
const MAX_FILES_IN_VIEW = 50;
const EDIT_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit"]);
const DEFAULT_BRANCHES = new Set(["main", "master"]);
const CHANGED_BY_EVERYONE = /(^|\/)(README\.md|CLAUDE\.md|CHANGELOG\.md|package-lock\.json|bun\.lockb|[^/]+\.lock)$/;

export type FileChange = { project: string; branch: string; path: string; issue: number | null; person: string | null; at: string; pushed: boolean };
type Row = { branch: string; path: string; issue: number | null; person: string | null };

const liveRow = (f: string) => `${f}.last_at >= $since AND NOT EXISTS (
  SELECT 1 FROM pulls WHERE pulls.project = ${f}.project AND pulls.branch = ${f}.branch AND pulls.author IS NOT NULL AND pulls.closed_at >= ${f}.last_at)`;
const since = (now: Date) => new Date(now.getTime() - BRANCH_FORGOTTEN_AFTER_MS).toISOString();

const countsAsOwnWork = (c: FileChange) =>
  !DEFAULT_BRANCHES.has(c.branch) && !CHANGED_BY_EVERYONE.test(c.path) && c.path.length <= 300 && !/^(\/|~|\.\.\/|\()/.test(c.path);

export function editedFiles(db: Database, fresh: StoredEvent[]): { change: FileChange; event: StoredEvent }[] {
  const session = db.query("SELECT issue FROM sessions WHERE session_id = ?");
  return fresh.flatMap((e) => {
    if (e.type !== "tool.succeeded" || !EDIT_TOOLS.has(e.payload.tool) || !e.payload.target || !e.payload.branch) return [];
    const { branch } = e.payload;
    const s = session.get(e.session_id) as { issue: number | null } | null;
    const issue = issueFromBranch(branch) ?? e.issue ?? s?.issue ?? null;
    return [{ event: e, change: { project: e.project, branch, path: e.payload.target, issue, person: e.person, at: e.ts, pushed: false } }];
  });
}

export function recordChange(db: Database, c: FileChange, now: Date, sessionId: string | null = null): DraftEvent[] {
  if (!countsAsOwnWork(c)) return [];
  const key = { project: c.project, branch: c.branch, path: c.path };
  const alreadyLive = db.query(`SELECT 1 FROM branch_files f WHERE f.project = $project AND f.branch = $branch AND f.path = $path AND ${liveRow("f")}`).get({ ...key, since: since(now) });
  if (!alreadyLive) db.query("DELETE FROM branch_files WHERE project = $project AND branch = $branch AND path = $path").run(key);
  db.query(
    `INSERT INTO branch_files (project, branch, path, issue, person, edits, pushed, last_at) VALUES ($project, $branch, $path, $issue, $person, $edits, $pushed, $at)
     ON CONFLICT (project, branch, path) DO UPDATE SET issue = coalesce(excluded.issue, issue), person = coalesce(excluded.person, person),
       edits = edits + excluded.edits, pushed = max(pushed, excluded.pushed), last_at = max(last_at, excluded.last_at)`,
  ).run({ ...key, issue: c.issue, person: c.person, edits: c.pushed ? 0 : 1, pushed: c.pushed ? 1 : 0, at: c.at });

  const others = db
    .query(`SELECT f.branch, f.path, f.issue, f.person FROM branch_files f WHERE f.project = $project AND f.path = $path AND f.branch != $branch AND ${liveRow("f")}`)
    .all({ ...key, since: since(now) }) as Row[];
  return others.map((o) => ({
    schema_version: SCHEMA_VERSION,
    id: stableUuid(`${c.project}|overlap|${c.path}|${[c.branch, o.branch].sort().join("|")}`),
    ts: c.at,
    session_id: sessionId,
    project: c.project,
    issue: c.issue,
    provider: null,
    type: "overlap.detected",
    payload: { path: c.path, branch: c.branch, other_branch: o.branch, ...(o.issue ? { other_issue: o.issue } : {}) },
  }));
}

export function forgetBranch(db: Database, project: string, branch: string): void {
  db.query("DELETE FROM branch_files WHERE project = ? AND branch = ?").run(project, branch);
}

export function changedElsewhere(db: Database, project: string, ownBranch: string | null, now: Date): SessionContext["changed_elsewhere"] {
  const rows = db
    .query(
      `SELECT f.branch, f.path, f.issue, p.name AS by, f.edits, f.pushed FROM branch_files f JOIN persons p ON p.github_login = f.person AND p.enabled = 1
       WHERE f.project = $project AND f.branch IS NOT $ownBranch AND ${liveRow("f")} ORDER BY f.last_at DESC LIMIT ${MAX_FILES_IN_CONTEXT}`,
    )
    .all({ project, ownBranch, since: since(now) }) as { branch: string; path: string; issue: number | null; by: string; edits: number; pushed: number }[];
  const branches = new Map<string, SessionContext["changed_elsewhere"][number]>();
  for (const { branch, issue, by, path, edits, pushed } of rows) {
    const b = branches.get(branch) ?? { branch, issue, by, files: [] };
    b.files.push({ path, edits, pushed: pushed === 1 });
    branches.set(branch, b);
  }
  return [...branches.values()];
}

export function overlapsOfIssue(db: Database, project: string, issue: number, now: Date): Overlap[] {
  const rows = db
    .query(
      `SELECT f.path, o.branch, o.issue, coalesce(p.name, o.person) AS name, o.last_at FROM branch_files f
         JOIN branch_files o ON o.project = f.project AND o.path = f.path AND o.branch != f.branch LEFT JOIN persons p ON p.github_login = o.person
       WHERE f.project = $project AND f.issue = $issue AND o.issue IS NOT $issue AND ${liveRow("f")} AND ${liveRow("o")}
       GROUP BY f.path, o.branch ORDER BY f.path, o.last_at DESC LIMIT ${MAX_FILES_IN_VIEW}`,
    )
    .all({ project, issue, since: since(now) }) as { path: string; branch: string; issue: number | null; name: string | null; last_at: string }[];
  const byPath = new Map<string, Overlap>();
  for (const { path, ...other } of rows) byPath.set(path, { path, others: [...(byPath.get(path)?.others ?? []), other] });
  return [...byPath.values()];
}
