// E13, stage "PR text": sessions on a PR's branch without an issue get the PR's linked issue.
// Never overrides prompt, branch or manual assignments.
import type { Database } from "bun:sqlite";
import type { StoredEvent } from "@amp/shared";

export function applyIssueMapping(db: Database, fresh: StoredEvent[]): void {
  const upd = db.query(
    "UPDATE sessions SET issue = ?, issue_source = 'pr' WHERE project = ? AND branch = ? AND issue IS NULL",
  );
  for (const e of fresh) {
    if (e.type !== "pr.opened") continue;
    const issue = e.payload.linked_issues[0];
    if (issue) upd.run(issue, e.project, e.payload.branch);
  }
}

/** Manual assignment from the dashboard (E13 stage 3). Always wins. */
export function assignIssueManually(db: Database, sessionId: string, issue: number | null): boolean {
  return (
    db.query("UPDATE sessions SET issue = ?, issue_source = CASE WHEN ? IS NULL THEN NULL ELSE 'manual' END WHERE session_id = ?").run(issue, issue, sessionId)
      .changes === 1
  );
}
