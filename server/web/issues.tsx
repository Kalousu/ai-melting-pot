import { useEffect, useMemo, useState } from "react";
import type { ClosedIssueRow, IssueDetail, IssueRow, StoredEvent } from "@amp/shared";
import {
  closedText,
  describe,
  duration,
  githubUrl,
  ISSUE_FILTERS,
  isStale,
  issueBranches,
  issueState,
  matchesFilter,
  pullState,
  relTime,
  sortIssues,
  type IssueFilter,
} from "./lib.ts";
import { Question } from "./questions.tsx";
import { Actor, DecisionCard, Files, isBad, LoadProblem, since, SOURCE_LABEL, STATUS_LABEL, Summary, ToolsToggle, useLive } from "./ui.tsx";

type Live = { events: StoredEvent[]; tick: number };
const unique = (xs: string[]) => [...new Set(xs)];

export function Issues({ selected, me, names, live, badge }: { selected: number | null; me: string; names: Map<string, string>; live: Live; badge: React.ReactNode }) {
  const { data, error, load, refresh } = useLive<IssueRow[]>("/api/issues/open");
  const closed = useLive<ClosedIssueRow[]>("/api/issues/closed");
  const [filter, setFilter] = useState<IssueFilter>("open");
  const head = live.events.at(-1)?.seq;
  useEffect(refresh, [refresh, head, live.tick]);
  const lastGithub = useMemo(() => live.events.findLast((e) => e.type === "issue.closed" || e.type === "pr.merged")?.seq, [live.events]);
  useEffect(closed.refresh, [closed.refresh, lastGithub, live.tick]);

  const rows = useMemo(() => sortIssues(data ?? []), [data]);
  const nameOf = (login: string) => names.get(login) ?? login;
  const shown =
    filter === "closed"
      ? (closed.data ?? []).map((r) => ({ number: r.number, title: r.title, kind: "closed", text: closedText(r), who: r.assignees.map(nameOf) }))
      : rows
          .filter((r) => matchesFilter(r, filter))
          .map((r) => {
            const { kind, text } = issueState(r);
            return { number: r.number, title: r.title, kind, text, who: unique(r.agents.length ? r.agents.map((a) => a.name) : r.assignees.map(nameOf)) };
          });
  const count = (f: IssueFilter) => (f === "closed" ? closed.data?.length : rows.filter((r) => matchesFilter(r, f)).length);
  const stale = rows.filter((r) => isStale(r)).length;
  return (
    <>
      <header className="page-head">
        <div>
          <h1>Issues</h1>
          {data && (
            <p className="sub">
              {rows.length} offen{stale > 0 && ` · ${stale} ${stale === 1 ? "liegt" : "liegen"} seit über 3 Tagen`}
            </p>
          )}
        </div>
        <span className="spacer" />
        {badge}
      </header>
      <div className={selected ? "issue-cols has-detail" : "issue-cols"}>
        <section className="issue-list" aria-label="Issue-Liste">
          {!data ? (
            <LoadProblem error={error} unknown="" retry={load} />
          ) : (
            <>
              <div className="chips" role="group" aria-label="Filter">
                {ISSUE_FILTERS.map((f) => (
                  <button key={f.id} className="chip" aria-pressed={filter === f.id} onClick={() => setFilter(f.id)}>
                    {f.label} <span className="n">{count(f.id)}</span>
                  </button>
                ))}
              </div>
              {filter === "closed" && !closed.data && <LoadProblem error={closed.error} unknown="" retry={closed.load} />}
              {filter === "closed" && closed.data && <p className="hint">In den letzten 14 Tagen geschlossen.</p>}
              {shown.length === 0 && (filter !== "closed" || closed.data) && (
                <p className="empty">{filter === "closed" ? "Keine." : rows.length ? "Kein Issue passt zu diesem Filter." : "Keine offenen Issues."}</p>
              )}
              {shown.length > 0 && (
                <ul className="glass irows">
                  {shown.map((r) => (
                    <li key={r.number}>
                      <a className="irow" href={`#issues/${r.number}`} aria-current={selected === r.number ? "true" : undefined}>
                        <span className="top">
                          <span className="num">#{r.number}</span>
                          <span className="title">{r.title}</span>
                        </span>
                        <span className="bottom">
                          <span className={`st ${r.kind}`}>{r.text}</span>
                          <span className="who">{r.who.join(", ") || "niemand"}</span>
                        </span>
                      </a>
                    </li>
                  ))}
                </ul>
              )}
            </>
          )}
        </section>
        {selected ? (
          <Detail key={selected} n={selected} me={me} names={names} live={live} />
        ) : (
          <p className="empty pick">Wähle links ein Issue, um Beteiligte, Branch, PR und Verlauf zu sehen.</p>
        )}
      </div>
    </>
  );
}

function Detail({ n, me, names, live }: { n: number; me: string; names: Map<string, string>; live: Live }) {
  const [tools, setTools] = useState(false);
  const { data: d, error, load, refresh } = useLive<IssueDetail>(`/api/issues/${n}${tools ? "?tools=1" : ""}`);
  const rev = useMemo(() => {
    const own = new Set(d?.sessions.map((s) => s.session_id));
    return live.events.findLast((e) => e.issue === n || (e.session_id !== null && own.has(e.session_id)))?.seq;
  }, [live.events, d, n]);
  useEffect(refresh, [refresh, rev, live.tick]);

  const back = (
    <a className="back" href="#issues">
      Alle Issues
    </a>
  );
  if (!d)
    return (
      <article className="glass issue-detail">
        {back}
        <LoadProblem error={error} unknown={`Zu #${n} gibt es hier noch nichts.`} retry={load} />
      </article>
    );

  const active = d.sessions.filter((s) => s.status !== "inactive");
  const earlier = d.sessions.filter((s) => s.status === "inactive");
  const branches = issueBranches(d);
  const open = d.issue?.state === "open";
  const stale = d.last_activity !== null && isStale({ agents: active, last_activity: d.last_activity });
  const project = d.issue?.project ?? d.sessions[0]?.project;
  const url = d.issue && githubUrl(project, "issues", n);
  const assignees = d.issue?.assignees.map((l) => names.get(l) ?? l) ?? [];
  return (
    <article className="glass issue-detail" aria-labelledby="issue-title">
      {back}
      <header>
        <div>
          <span className="kicker">
            #{n}
            {d.issue && ` · ${open ? "offen" : "geschlossen"}`}
          </span>
          <h2 id="issue-title">{d.issue?.title ?? "Kein Issue mit dieser Nummer"}</h2>
          <p>
            {d.issue
              ? assignees.length
                ? `Zugewiesen an ${assignees.join(", ")}`
                : "Niemandem zugewiesen"
              : "Agenten haben diese Nummer genannt, GitHub kennt aber kein solches Issue. Vielleicht ist es ein Pull Request."}
            {d.last_activity && ` · zuletzt aktiv ${relTime(d.last_activity)}`}
          </p>
        </div>
        {url && (
          <a className="btn" href={url} target="_blank" rel="noreferrer">
            Auf GitHub ansehen
          </a>
        )}
      </header>

      <section aria-label="Wer arbeitet daran">
        <h3 className="caps">Wer arbeitet daran</h3>
        {active.length === 0 && <p className="nobody">Gerade kein Agent.</p>}
        {active.map((s) => (
          <div key={s.session_id} className="worker">
            <strong>{s.name}</strong>
            <span className={`st ${s.status}`}>{STATUS_LABEL[s.status]}</span>
            <a className="who-mono" href={`#agent/${s.session_id}`}>
              {s.identity}
            </a>
            {s.issue_source && <span className="muted">zugeordnet {SOURCE_LABEL[s.issue_source]}</span>}
            <span className="since">{since(s.since)}</span>
          </div>
        ))}
        {earlier.length > 0 && (
          <details className="earlier">
            <summary>
              {earlier.length} {earlier.length === 1 ? "frühere Sitzung" : "frühere Sitzungen"}
            </summary>
            <ul>
              {earlier.map((s) => (
                <li key={s.session_id}>
                  <a className="who-mono" href={`#agent/${s.session_id}`}>
                    {s.identity}
                  </a>{" "}
                  <span className="muted">
                    · {s.name} · {relTime(s.last_seen)}
                  </span>
                </li>
              ))}
            </ul>
          </details>
        )}
      </section>

      <dl className="facts">
        <div>
          <dt>Branch</dt>
          <dd className="mono">{branches.length ? branches.slice(0, 3).join(", ") + (branches.length > 3 ? ` +${branches.length - 3}` : "") : "noch keiner"}</dd>
        </div>
        <div>
          <dt>Pull Request</dt>
          <dd>
            {d.pulls.length === 0 && "noch keiner"}
            {d.pulls.slice(0, 3).map((p) => {
              const href = githubUrl(project, "pull", p.number);
              const text = `#${p.number} ${pullState(p)}`;
              return (
                <span key={p.number} className="pr" title={p.title}>
                  {href ? (
                    <a href={href} target="_blank" rel="noreferrer">
                      {text}
                    </a>
                  ) : (
                    text
                  )}
                </span>
              );
            })}
          </dd>
        </div>
        <div>
          <dt>Geänderte Dateien</dt>
          <dd>{d.files.length}</dd>
        </div>
        {open && d.last_activity && (
          <div>
            <dt>Liegt?</dt>
            <dd className={stale ? "stale" : "fine"}>{stale ? `seit ${duration(d.last_activity)}` : "nein"}</dd>
          </div>
        )}
      </dl>

      {d.questions.length > 0 && (
        <section aria-label="Fragen">
          <h3 className="caps">Fragen</h3>
          {d.questions.map((q) => (
            <Question key={q.id} q={q} me={me} onAnswered={load} />
          ))}
        </section>
      )}

      {d.decisions.length > 0 && (
        <section aria-label="Entscheidungen">
          <h3 className="caps">Entscheidungen</h3>
          {d.decisions.map((e) => (
            <DecisionCard key={e.seq} e={e} withdrawn={e.withdrawn} meta={<><Actor e={e} /> · {relTime(e.ts)}</>} />
          ))}
        </section>
      )}

      {d.overlaps.length > 0 && (
        <section aria-label="Auch auf anderen Branches geändert">
          <h3 className="caps">Auch auf anderen Branches geändert</h3>
          <ul className="overlaps">
            {d.overlaps.map((o) => (
              <li key={o.path}>
                <span className="path">{o.path}</span>
                {o.others.map((b) => (
                  <span key={b.branch} className="muted">
                    {b.issue ? <a href={`#issues/${b.issue}`}>#{b.issue}</a> : "ohne Issue"} · {b.name ?? "unbekannt"} · <span className="mono">{b.branch}</span> · {relTime(b.last_at)}
                  </span>
                ))}
              </li>
            ))}
          </ul>
        </section>
      )}

      <section aria-label="Verlauf">
        <div className="section-head">
          <h3 className="caps">Verlauf</h3>
          <ToolsToggle on={tools} set={setTools} />
        </div>
        {d.events.length === 0 && <p className="empty">Noch keine Ereignisse.</p>}
        <ol className="timeline">
          {d.events.map((e) => (
            <li key={e.seq} className={isBad(e) ? "bad" : e.type === "summary.published" ? "sum" : ""}>
              <span className="text">{e.type === "summary.published" ? "Zusammenfassung" : describe(e)}</span>{" "}
              <span className="muted">
                · <Actor e={e} /> · <time dateTime={e.ts} title={e.ts}>{relTime(e.ts)}</time>
              </span>
              {e.type === "summary.published" && <Summary e={e} />}
            </li>
          ))}
        </ol>
        {d.truncated && <p className="notice">Nur die neuesten {d.events.length} Ereignisse. Ältere sind hier ausgelassen.</p>}
      </section>

      {d.files.length > 0 && (
        <section aria-label="Geänderte Dateien">
          <h3 className="caps">Geänderte Dateien</h3>
          <Files files={d.files} />
        </section>
      )}
    </article>
  );
}
