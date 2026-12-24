import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { CurrentDecision, StoredEvent } from "@amp/shared";
import { loadErrorText, relTime, validFor } from "./lib.ts";
import { api, Actor, DecisionCard, LoadProblem, useLive } from "./ui.tsx";

export function Decisions({ live, badge }: { live: { events: StoredEvent[]; tick: number }; badge: ReactNode }) {
  const { data, error, load, refresh } = useLive<CurrentDecision[]>("/api/decisions");
  const [problem, setProblem] = useState<string | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const rev = useMemo(() => live.events.findLast((e) => e.type.startsWith("decision."))?.seq, [live.events]);
  useEffect(refresh, [refresh, rev, live.tick]);

  const setValid = (id: string, valid: boolean) => {
    setProblem(null);
    setSaving(id);
    api(`/api/decisions/${id}/valid`, { method: "POST", body: JSON.stringify({ valid }) })
      .then(load)
      .catch((e: Error) => setProblem(loadErrorText(e)))
      .finally(() => setSaving(null));
  };

  const valid = data?.filter((d) => !d.withdrawn).length ?? 0;
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Entscheidungen</h1>
          <p className="sub">{valid === 1 ? "1 gilt gerade." : `${valid || "Keine"} gelten gerade.`} Die Agenten im Team bekommen sie automatisch mit.</p>
        </div>
        <span className="spacer" />
        {badge}
      </header>
      {problem && <p className="error" role="alert">{problem}</p>}
      {!data && <LoadProblem error={error} unknown="Die Entscheidungen konnten nicht geladen werden." retry={load} />}
      {data && (
        <section className="glass card" aria-label="Entscheidungen">
          {data.length === 0 && <p className="empty">Noch keine. Sag deinem Agenten, er soll eine Entscheidung ans Team melden, dann steht sie hier.</p>}
          {data.map((d) => (
            <DecisionCard
              key={d.id}
              e={d}
              withdrawn={d.withdrawn}
              meta={
                <>
                  {d.by} · <Actor e={d} /> · {d.effective_issue ? <a href={`#issues/${d.effective_issue}`}>#{d.effective_issue}{d.issue_title && ` ${d.issue_title}`}</a> : "ohne Issue"} · {relTime(d.ts)}
                  {!d.withdrawn && ` · ${validFor(d.ts)}`}
                </>
              }
              action={
                <button className="btn" disabled={saving === d.id} onClick={() => setValid(d.id, !!d.withdrawn)}>
                  {d.withdrawn ? "Rückgängig" : "Gilt nicht mehr"}
                </button>
              }
            />
          ))}
          <p className="muted">Entscheidungen laufen nach 30 Tagen ab. Was dauerhaft gelten soll, gehört in die CLAUDE.md.</p>
        </section>
      )}
    </>
  );
}
