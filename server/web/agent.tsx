import { useEffect, useMemo, useState } from "react";
import type { SessionDetail, StoredEvent } from "@amp/shared";
import { alertTitle, describe, relTime } from "./lib.ts";
import { Question } from "./questions.tsx";
import { AssignIssue, DecisionCard, Files, isBad, LoadProblem, since, SOURCE_LABEL, STATUS_LABEL, Summary, ToolsToggle, useLive, when } from "./ui.tsx";

export function Agent({ id, me, live, onAssigned }: { id: string; me: string; live: { events: StoredEvent[]; tick: number }; onAssigned: () => void }) {
  const [tools, setTools] = useState(false);
  const { data: d, error, load, refresh } = useLive<SessionDetail>(`/api/sessions/${id}${tools ? "?tools=1" : ""}`);
  const rev = useMemo(() => live.events.findLast((e) => e.session_id === id)?.seq, [live.events, id]);
  useEffect(refresh, [refresh, rev, live.tick]);

  const back = <a href="#">Übersicht</a>;
  if (!d)
    return (
      <>
        {back}
        <LoadProblem error={error} unknown="Diese Sitzung gibt es nicht (mehr). Sitzungen werden nach der Aufbewahrungsfrist gelöscht." retry={load} />
      </>
    );

  const { session: s, alert } = d;
  const own = s.person === me;
  const active = s.status !== "inactive";
  const failure = alert?.failures.at(-1);
  const issue = s.issue ? (
    <a href={`#issues/${s.issue}`}>
      #{s.issue}
      {d.issue_title && ` ${d.issue_title}`}
    </a>
  ) : (
    "ohne Issue"
  );
  return (
    <>
      <header className="page-head agent-head">
        <div>
          {back}
          <h1 className="mono">{s.identity}</h1>
          <p className="sub">
            Agent von {s.name} · Claude Code · {active ? `Sitzung ${since(s.since)}` : `zuletzt gesehen ${relTime(s.last_seen)}`}
          </p>
        </div>
        <span className="spacer" />
        <span className="pill glass">
          <span className={`st ${s.status}`}>{STATUS_LABEL[s.status]}</span>
        </span>
      </header>

      <div className="agent-cols">
        <div className="stack">
          {alert && (
            <section className="glass card attention alert-card" aria-label="Warnung">
              <div className="section-head">
                <h2>{alertTitle(alert)}</h2>
                <span>{issue}</span>
              </div>
              {failure && (
                <pre>
                  {failure.payload.tool}
                  {failure.payload.target && ` · ${failure.payload.target}`}
                  {"\n"}
                  {failure.payload.error}
                </pre>
              )}
              {alert.failures.length > 0 && (
                <p className="times">
                  Aufgetreten{" "}
                  {alert.failures.slice(-6).map((f) => (
                    <time key={f.seq} dateTime={f.ts}>
                      {when(f.ts)}
                    </time>
                  ))}
                </p>
              )}
              <p className="sub">Der Fehlertext ist gekürzt, Secrets sind entfernt.{!own && ` Am besten ${s.name} direkt ansprechen.`}</p>
            </section>
          )}

          {d.questions.length > 0 && (
            <section className="glass card" aria-label="Fragen">
              <h2>Fragen dieser Sitzung</h2>
              {d.questions.map((q) => (
                <Question key={q.id} q={q} me={me} onAnswered={load} />
              ))}
            </section>
          )}

          {d.decisions.length > 0 && (
            <section className="glass card" aria-label="Entscheidungen">
              <h2>Entscheidungen dieser Sitzung</h2>
              {d.decisions.map((e) => (
                <DecisionCard key={e.seq} e={e} withdrawn={e.withdrawn} meta={when(e.ts)} />
              ))}
            </section>
          )}

          <section className="glass card" aria-label="Zusammenfassungen">
            <h2>Zusammenfassungen dieser Sitzung</h2>
            {d.summaries.map((e) => (
              <Summary key={e.seq} e={e} meta={when(e.ts)} />
            ))}
            {d.summaries.length === 0 && <p className="empty">Noch keine.{active && " Sie kommt, bevor der Agent nach getaner Arbeit aufhört."}</p>}
          </section>

          <section className="glass log-card session-log" aria-label="Protokoll dieser Sitzung">
            <div className="section-head">
              <h2>Protokoll dieser Sitzung</h2>
              <ToolsToggle on={tools} set={setTools} />
            </div>
            <ul className="log">
              {d.events.map((e) => (
                <li key={e.seq} className={isBad(e) ? "bad" : e.type === "summary.published" ? "good" : ""}>
                  <time dateTime={e.ts} title={e.ts}>
                    {when(e.ts)}
                  </time>
                  <span className="text">{e.type === "summary.published" ? "Zusammenfassung gemeldet" : describe(e)}</span>
                </li>
              ))}
            </ul>
            {d.truncated && <p className="notice">Nur die neuesten {d.events.length} Ereignisse. Ältere sind hier ausgelassen.</p>}
          </section>
        </div>

        <aside className="stack" aria-label="Sitzung">
          <section className="glass card">
            <h2>Sitzung</h2>
            <dl className="pairs">
              <div>
                <dt>Person</dt>
                <dd>{s.name}</dd>
              </div>
              <div>
                <dt>Issue</dt>
                <dd>
                  {issue}
                  {s.issue_source && <span className="muted"> {SOURCE_LABEL[s.issue_source]}</span>}
                  {own && (
                    <div className="assign">
                      <AssignIssue
                        sessionId={s.session_id}
                        current={s.issue}
                        onDone={() => {
                          load();
                          onAssigned();
                        }}
                      />
                    </div>
                  )}
                </dd>
              </div>
              <div>
                <dt>Branch</dt>
                <dd className="mono">{s.branch ?? "–"}</dd>
              </div>
              <div>
                <dt>Gestartet</dt>
                <dd>{when(s.since)}</dd>
              </div>
              <div>
                <dt>Zuletzt gesehen</dt>
                <dd>{relTime(s.last_seen)}</dd>
              </div>
              <div>
                <dt>Werkzeugaufrufe</dt>
                <dd>
                  {d.calls}
                  {d.failures > 0 && `, davon ${d.failures} fehlgeschlagen`}
                </dd>
              </div>
            </dl>
          </section>
          {d.files.length > 0 && (
            <section className="glass card">
              <h2>Geänderte Dateien</h2>
              <Files files={d.files} />
            </section>
          )}
          <p className="privacy">Geteilt werden Werkzeug, Pfad und gekürzte Fehler. Prompts, Datei-Inhalte und Antworten von Claude bleiben auf dem Rechner von {s.name}.</p>
        </aside>
      </div>
    </>
  );
}
