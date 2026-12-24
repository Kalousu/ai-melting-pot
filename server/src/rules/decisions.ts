import type { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type DraftEvent } from "@amp/shared";
import { EFFECTIVE_ISSUE } from "../views.ts";

export function setDecisionValid(db: Database, id: string, valid: boolean, person: string, now: Date): DraftEvent[] | "unknown decision" {
  const decision = db
    .query(
      `SELECT e.project, ${EFFECTIVE_ISSUE} AS issue, json_extract(e.body, '$.payload.title') AS title, coalesce(st.valid, 1) AS valid
       FROM events e LEFT JOIN sessions s ON s.session_id = e.session_id LEFT JOIN decision_status st ON st.decision_id = e.id
       WHERE e.id = ? AND e.type = 'decision.published'`,
    )
    .get(id) as { project: string; issue: number | null; title: string; valid: number } | null;
  if (!decision) return "unknown decision";
  if ((decision.valid === 1) === valid) return [];
  const at = now.toISOString();
  db.query(
    `INSERT INTO decision_status (decision_id, valid, person, at) VALUES (?, ?, ?, ?)
     ON CONFLICT (decision_id) DO UPDATE SET valid = excluded.valid, person = excluded.person, at = excluded.at`,
  ).run(id, valid ? 1 : 0, person, at);
  return [
    {
      schema_version: SCHEMA_VERSION,
      id: crypto.randomUUID(),
      ts: at,
      session_id: null,
      project: decision.project,
      issue: decision.issue,
      provider: null,
      type: valid ? "decision.restored" : "decision.withdrawn",
      payload: { decision_id: id, title: decision.title },
    },
  ];
}
