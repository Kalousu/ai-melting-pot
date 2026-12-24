import { useEffect, useMemo, useState } from "react";
import { MAX_ANSWER_CHARS, type QuestionInfo, type StoredEvent } from "@amp/shared";
import { answerReachesText, relTime } from "./lib.ts";
import { api, useLive } from "./ui.tsx";

export function OpenQuestions({ me, live }: { me: string; live: { events: StoredEvent[]; tick: number } }) {
  const { data, load, refresh } = useLive<QuestionInfo[]>("/api/questions");
  const rev = useMemo(() => live.events.findLast((e) => e.type.startsWith("question."))?.seq, [live.events]);
  useEffect(refresh, [refresh, rev, live.tick]);
  if (!data?.length) return null;
  const forMeFirst = data.toSorted((a, b) => Number(b.to?.login === me) - Number(a.to?.login === me));
  return (
    <section className="glass attention" aria-label="Offene Fragen">
      <h2>
        <span className="diamond" />
        Offene Fragen · {data.length}
      </h2>
      {forMeFirst.map((q) => (
        <Question key={q.id} q={q} me={me} onAnswered={load} />
      ))}
    </section>
  );
}

export function Question({ q, me, onAnswered }: { q: QuestionInfo; me: string; onAnswered: () => void }) {
  const [text, setText] = useState("");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const send = () => {
    setSaving(true);
    setProblem(null);
    api(`/api/questions/${q.id}/answer`, { method: "POST", body: JSON.stringify({ answer: text }) })
      .then(onAnswered)
      .catch((e: Error) => {
        if (e.message === "already answered") onAnswered();
        else setProblem("Die Antwort wurde nicht gespeichert. Bitte versuche es noch einmal.");
      })
      .finally(() => setSaving(false));
  };
  const addressee = !q.to ? "das Team" : q.to.login === me ? "dich" : q.to.name;
  return (
    <div className="question">
      <div className="meta">
        <a href={`#agent/${q.session_id}`}>{q.identity}</a> ({q.by}) fragt {addressee}
        {q.issue && (
          <>
            {" · "}
            <a href={`#issues/${q.issue}`}>
              #{q.issue}
              {q.issue_title && ` ${q.issue_title}`}
            </a>
          </>
        )}
        {" · "}
        {relTime(q.asked_at)}
      </div>
      <p className="q">{q.question}</p>
      {q.answer ? (
        <p className="a">
          <strong>{q.answer.by}:</strong> {q.answer.text} <span className="muted">· {relTime(q.answer.at)}</span>
        </p>
      ) : (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            send();
          }}
        >
          <textarea value={text} onChange={(e) => setText(e.target.value)} maxLength={MAX_ANSWER_CHARS} rows={2} placeholder="Antwort schreiben" aria-label={`Antwort auf: ${q.question}`} />
          <button className="btn" disabled={saving || !text.trim()}>
            Antworten
          </button>
          <span className="muted">{answerReachesText(q)}</span>
        </form>
      )}
      {problem && (
        <p className="error" role="alert">
          {problem}
        </p>
      )}
    </div>
  );
}
