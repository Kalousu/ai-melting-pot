import type { Database } from "bun:sqlite";
import { MAX_ANSWER_CHARS, SCHEMA_VERSION, sanitizeText, type DraftEvent } from "@amp/shared";
import { EFFECTIVE_ISSUE } from "../views.ts";

export function answerQuestion(db: Database, id: string, text: string, person: string, now: Date): DraftEvent[] | "unknown question" | "already answered" {
  const question = db
    .query(`SELECT e.project, ${EFFECTIVE_ISSUE} AS issue FROM events e LEFT JOIN sessions s ON s.session_id = e.session_id WHERE e.id = ? AND e.type = 'question.asked'`)
    .get(id) as { project: string; issue: number | null } | null;
  if (!question) return "unknown question";
  const at = now.toISOString();
  const answer = sanitizeText(text, MAX_ANSWER_CHARS);
  const { changes } = db.query("INSERT INTO question_answers (question_id, answer, person, at) VALUES (?, ?, ?, ?) ON CONFLICT DO NOTHING").run(id, answer, person, at);
  if (!changes) return "already answered";
  return [
    { schema_version: SCHEMA_VERSION, id: crypto.randomUUID(), ts: at, session_id: null, project: question.project, issue: question.issue, provider: null, type: "question.answered", payload: { question_id: id, answer } },
  ];
}
