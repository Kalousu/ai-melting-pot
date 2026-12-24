import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DashboardServerMessage, PresenceRow, StoredEvent } from "@amp/shared";
import {
  attention,
  describe,
  feedStart,
  groupByIssue,
  identityAction,
  loadErrorText,
  loginNotice,
  logEntries,
  MAX_EVENTS,
  projectLabel,
  mergeEvents,
  myIssues,
  parseRoute,
  relTime,
  type Issue,
  type IssueGroup,
  type Route,
} from "./lib.ts";
import { Agent } from "./agent.tsx";
import { Issues } from "./issues.tsx";
import { Actor, api, AssignIssue, clock, DecisionCard, Icon, isBad, IssueLink, since, SOURCE_LABEL, STATUS_LABEL, Summary, ToolsToggle } from "./ui.tsx";

type Me = { person: string; name: string; last_visit_seq: number; head_seq: number };

const FEED_PAGE = 1000;
const EARLIER_EVENTS_FOR_LOG = 1500;

/** Reads the feed after `after`, at most 20 pages (= MAX_EVENTS); `next_after` is the last seq read. */
async function loadFeed(after: number): Promise<{ events: StoredEvent[]; next_after: number }> {
  const events: StoredEvent[] = [];
  for (let i = 0; i < MAX_EVENTS / FEED_PAGE; i++) {
    const page = await api<{ events: StoredEvent[]; next_after: number; has_more: boolean }>(`/api/feed?after=${after}&limit=${FEED_PAGE}`);
    events.push(...page.events);
    after = page.next_after;
    if (!page.has_more) break;
  }
  return { events, next_after: after };
}

const HUMAN_LABEL: Record<string, string> = {
  "git.pushed": "hat gepusht",
  "git.branch_created": "hat einen Branch angelegt",
  "pr.opened": "hat einen PR geöffnet",
  "pr.merged": "hat einen PR gemergt",
  "issue.assigned": "Issue zugewiesen",
};

const VIEWS: { id: Route["view"]; hash: string; label: string; icon: string }[] = [
  { id: "overview", hash: "#", label: "Übersicht", icon: "M3 12h4l3-7 4 14 3-7h4" },
  { id: "issues", hash: "#issues", label: "Issues", icon: "M12 4a8 8 0 1 0 0 16 8 8 0 0 0 0-16M12 11.2a.8.8 0 1 0 0 1.6.8.8 0 0 0 0-1.6" },
  { id: "log", hash: "#protokoll", label: "Protokoll", icon: "M5 7h14M5 12h14M5 17h9" },
  { id: "setup", hash: "#verbinden", label: "Agent verbinden", icon: "M10 14a4 4 0 0 0 5.7 0l3-3a4 4 0 0 0-5.7-5.7l-1 1M14 10a4 4 0 0 0-5.7 0l-3 3a4 4 0 0 0 5.7 5.7l1-1" },
];

function useRoute(): Route {
  const [route, setRoute] = useState<Route>(() => parseRoute(location.hash));
  useEffect(() => {
    const on = () => {
      setRoute(parseRoute(location.hash));
      scrollTo(0, 0);
    };
    addEventListener("hashchange", on);
    return () => removeEventListener("hashchange", on);
  }, []);
  return route;
}

function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [loggedOut, setLoggedOut] = useState(false);
  const [events, setEvents] = useState<StoredEvent[]>([]);
  const [presence, setPresence] = useState<PresenceRow[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [onlyMine, setOnlyMine] = useState(true);
  const [details, setDetails] = useState(false);
  const route = useRoute();
  const view = route.view;
  const [live, setLive] = useState(false);
  const [tick, setTick] = useState(0);
  const [ready, setReady] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  // events since the last visit were left out because there were too many (#11)
  const [skipped, setSkipped] = useState(false);
  const presenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // highest seq known to be loaded without gaps; catch-up after a reconnect starts here (#10)
  const gaplessUpTo = useRef(0);

  const loadPresence = useCallback(() => {
    api<PresenceRow[]>("/api/presence").then(setPresence).catch(() => {});
  }, []);

  // first load; on failure the page offers a retry instead of hanging on "Lade …" (#12)
  const load = useCallback(async () => {
    setLoadError(null);
    try {
      const m = await api<Me>("/api/me");
      // presence and issue titles are optional: without them the rest still works (presence reloads on events)
      const [p, i] = await Promise.all([api<PresenceRow[]>("/api/presence").catch(() => []), api<Issue[]>("/api/issues").catch(() => [])]);
      // since the last visit, plus ~1500 earlier events for the log; never more than MAX_EVENTS, newest first (#11)
      const start = feedStart(Math.max(0, Math.min(m.last_visit_seq, m.head_seq - EARLIER_EVENTS_FOR_LOG)), m.head_seq);
      const feed = await loadFeed(start.after);
      gaplessUpTo.current = feed.next_after;
      setPresence(p);
      setIssues(i);
      setEvents(feed.events);
      setSkipped(start.skipped);
      setMe(m);
      setReady(true);
    } catch (e) {
      if ((e as Error).message === "401") setLoggedOut(true);
      else setLoadError(loadErrorText(e));
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // live updates; after every (re)connect fetch what was missed while offline (#10)
  useEffect(() => {
    if (!ready) return;
    let ws: WebSocket | null = null;
    let stop = false;
    let retry = 1000;
    const connect = () => {
      const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      ws = socket;
      let caughtUp = false;
      socket.onopen = async () => {
        try {
          // subscribed before these requests, so live events cover everything after them
          const { head_seq } = await api<Me>("/api/me");
          // after a very long time offline, jump to the newest MAX_EVENTS instead of loading the old gap first (#11)
          const start = feedStart(gaplessUpTo.current, head_seq);
          const feed = await loadFeed(start.after);
          if (stop || ws !== socket) return;
          setEvents((prev) =>
            start.skipped
              ? mergeEvents(feed.events, prev.filter((e) => e.seq > feed.next_after), MAX_EVENTS)
              : mergeEvents(prev, feed.events, MAX_EVENTS),
          );
          if (start.skipped) setSkipped(true);
          gaplessUpTo.current = start.skipped ? feed.next_after : Math.max(gaplessUpTo.current, feed.next_after);
          caughtUp = true;
          retry = 1000;
          setLive(true);
          loadPresence();
        } catch (e) {
          if ((e as Error).message === "401") {
            stop = true;
            setLoggedOut(true);
          }
          socket.close(); // retry the whole connect, including the catch-up
        }
      };
      socket.onclose = () => {
        if (ws !== socket) return;
        setLive(false);
        if (!stop) setTimeout(connect, (retry = Math.min(retry * 2, 30_000)));
      };
      socket.onmessage = (m) => {
        const msg = JSON.parse(String(m.data)) as DashboardServerMessage;
        if (msg.kind !== "event") return;
        setEvents((prev) => mergeEvents(prev, [msg.event], MAX_EVENTS));
        // before the catch-up finished, the gap below this event may still be open
        if (caughtUp) gaplessUpTo.current = Math.max(gaplessUpTo.current, msg.event.seq);
        if (presenceTimer.current) clearTimeout(presenceTimer.current);
        presenceTimer.current = setTimeout(loadPresence, 500);
      };
    };
    connect();
    const t = setInterval(() => setTick((x) => x + 1), 30_000);
    return () => {
      stop = true;
      ws?.close();
      clearInterval(t);
      if (presenceTimer.current) clearTimeout(presenceTimer.current);
    };
  }, [ready, loadPresence]);

  const issueMap = useMemo(() => new Map(issues.map((i) => [i.number, i])), [issues]);
  const mine = useMemo(() => (me ? myIssues(me.person, events, issues, presence) : new Set<number>()), [me, events, issues, presence]);
  const fresh = useMemo(() => (me ? events.filter((e) => e.seq > me.last_visit_seq) : []), [me, events]);
  const groups = useMemo(() => {
    const g = groupByIssue(fresh, issueMap);
    return onlyMine ? g.filter((x) => x.alerts.length || (x.issue != null && mine.has(x.issue))) : g;
  }, [fresh, issueMap, onlyMine, mine]);
  const hiddenGroups = useMemo(() => groupByIssue(fresh, issueMap).length - groups.length, [fresh, issueMap, groups]);
  const needs = useMemo(() => attention(presence, events), [presence, events]);
  const project = useMemo(() => projectLabel(events), [events]);
  const names = useMemo(() => new Map(presence.map((p) => [p.person, p.name])), [presence]);

  if (loggedOut) return <Login />;
  if (loadError)
    return (
      <div className="center">
        <div className="glass load-error" role="alert">
          <h1>Dashboard nicht geladen</h1>
          <p>{loadError}</p>
          <button className="btn-primary" onClick={() => void load()}>
            Erneut versuchen
          </button>
        </div>
      </div>
    );
  if (!me)
    return (
      <div className="center">
        <p className="loading">Lade …</p>
      </div>
    );

  const markSeen = async () => {
    const head = events.at(-1)?.seq ?? me.head_seq;
    const r = await api<{ last_visit_seq: number }>("/api/visit", { method: "POST", body: JSON.stringify({ seq: head }) });
    setMe({ ...me, last_visit_seq: r.last_visit_seq });
    setSkipped(false);
  };
  const liveBadge = (
    <span className={live ? "pill glass on" : "pill glass"} role="status">
      <span className="dot" aria-hidden="true" />
      {live ? "live" : "offline"}
    </span>
  );

  return (
    <div className="shell">
      <aside className="side">
        <div className="brand">
          <span className="logo" aria-hidden="true" />
          AI Melting Pot
        </div>
        {project && (
          <>
            <div className="label">Projekt</div>
            <div className="project glass">
              <strong>{project.name}</strong>
              <span className="mono">{project.path}</span>
            </div>
          </>
        )}
        <nav className="views" aria-label="Ansichten">
          {VIEWS.map((v) => (
            <a key={v.id} className={(view === "agent" ? "overview" : view) === v.id ? "nav on" : "nav"} href={v.hash} aria-current={view === v.id ? "page" : undefined}>
              <Icon d={v.icon} />
              {v.label}
            </a>
          ))}
        </nav>
        <div className="side-foot">
          <strong>{me.name}</strong>
          <span className="mono">{me.person}</span>
          <button className="link" onClick={() => api("/auth/logout", { method: "POST" }).finally(() => location.reload())}>
            Abmelden
          </button>
        </div>
      </aside>

      <main className="main">
        {view === "overview" && (
          <>
            <header className="page-head">
              <div>
                <h1>Übersicht</h1>
                <p className="sub">{fresh.length ? `${fresh.length} neue Ereignisse seit deinem letzten Besuch` : "Nichts Neues seit deinem letzten Besuch"}</p>
              </div>
              <span className="spacer" />
              {liveBadge}
            </header>

            {needs.length > 0 && (
              <section className="glass attention" aria-label="Braucht Aufmerksamkeit">
                <h2>
                  <span className="diamond" />
                  Braucht Aufmerksamkeit · {needs.length}
                </h2>
                {needs.map((n) => (
                  <div key={n.session_id} className="attn-row">
                    <strong>{n.name}</strong>
                    <a className="who-mono" href={`#agent/${n.session_id}`}>
                      {n.identity}
                    </a>
                    <span>
                      <IssueLink n={n.issue} issues={issueMap} />
                    </span>
                    <span className="what">{n.text}</span>
                  </div>
                ))}
              </section>
            )}

            <div className="cols">
              <section aria-label="Neu seit deinem letzten Besuch">
                <div className="section-head">
                  <h2>
                    Neu seit deinem letzten Besuch {fresh.length > 0 && <span className="count">{fresh.length}</span>}
                  </h2>
                  <label className="chk">
                    <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /> nur meine Issues
                  </label>
                  <button onClick={markSeen} disabled={!fresh.length}>
                    Alles gesehen
                  </button>
                </div>
                {skipped && (
                  <p className="notice">
                    Du warst länger weg: Geladen sind nur die neuesten rund {MAX_EVENTS.toLocaleString("de-DE")} Ereignisse. Ältere Ereignisse seit deinem letzten
                    Besuch fehlen in dieser Ansicht.
                  </p>
                )}
                {groups.length === 0 && (
                  <p className="empty">Nichts Neues{onlyMine && hiddenGroups > 0 ? ` in deinen Issues (${hiddenGroups} weitere Issues mit Neuigkeiten)` : ""}.</p>
                )}
                {groups.map((g) => (
                  <GroupCard key={String(g.issue)} g={g} />
                ))}
                {onlyMine && hiddenGroups > 0 && (
                  <button onClick={() => setOnlyMine(false)}>
                    {hiddenGroups} weitere {hiddenGroups === 1 ? "Issue" : "Issues"} mit Neuigkeiten
                  </button>
                )}
              </section>

              <div className="stack">
                <section className="glass card presence" aria-label="Wer arbeitet woran">
                  <h2>Wer arbeitet woran</h2>
                  <PresenceList presence={presence} issues={issueMap} me={me.person} onAssigned={loadPresence} />
                </section>
                <Stats />
                <section className="recent" aria-label="Zuletzt">
                  <div className="section-head">
                    <h2>Zuletzt</h2>
                    <a href="#protokoll">Ganzes Protokoll</a>
                  </div>
                  <ul>
                    {logEntries(events, false, 5).map((e) => (
                      <li key={e.seq} className={isBad(e) ? "bad" : ""}>
                        <time dateTime={e.ts} title={e.ts}>
                          {clock(e.ts)}
                        </time>
                        <span>
                          <span className="who-mono">
                            <Actor e={e} />
                          </span>{" "}
                          · <span className="text">{describe(e)}</span>
                        </span>
                      </li>
                    ))}
                  </ul>
                </section>
              </div>
            </div>
          </>
        )}

        {view === "log" && (
          <>
            <header className="page-head">
              <div>
                <h1>Protokoll</h1>
                <p className="sub">Die letzten {logEntries(events, details).length} Ereignisse, neueste zuerst.</p>
              </div>
              <span className="spacer" />
              {liveBadge}
            </header>
            <div className="section-head">
              <span className="spacer" />
              <ToolsToggle on={details} set={setDetails} />
            </div>
            <div className="glass log-card">
              <ul className="log">
                {logEntries(events, details).map((e) => (
                  <li key={e.seq} className={isBad(e) ? "bad" : ""}>
                    <time dateTime={e.ts} title={e.ts}>
                      {relTime(e.ts)}
                    </time>
                    <span className="actor">
                      <Actor e={e} />
                    </span>
                    <span className="issue">{e.issue && <a href={`#issues/${e.issue}`}>#{e.issue}</a>}</span>
                    <span className="text">{describe(e)}</span>
                  </li>
                ))}
              </ul>
            </div>
          </>
        )}

        {route.view === "issues" && <Issues selected={route.issue} names={names} live={{ events, tick }} badge={liveBadge} />}
        {route.view === "agent" && <Agent key={route.session} id={route.session} me={me.person} live={{ events, tick }} onAssigned={loadPresence} />}

        {view === "setup" && (
          <>
            <header className="page-head">
              <div>
                <h1>Agent verbinden</h1>
                <p className="sub">Token erzeugen, im Team-Repo installieren, fertig. Teilnahme ist freiwillig.</p>
              </div>
            </header>
            <Setup login={me.person} />
          </>
        )}
        <footer className="mobile-foot">
          <span>
            {me.name} <span className="mono">{me.person}</span>
          </span>
          <button className="link" onClick={() => api("/auth/logout", { method: "POST" }).finally(() => location.reload())}>
            Abmelden
          </button>
        </footer>
      </main>
    </div>
  );
}

function PresenceList({ presence, issues, me, onAssigned }: { presence: PresenceRow[]; issues: Map<number, Issue>; me: string; onAssigned: () => void }) {
  if (!presence.length) return <p className="empty">Noch niemand freigeschaltet.</p>;
  return (
    <div>
      {presence.map((p) => (
        <div key={p.person} className="person">
          <div className="p-head">
            <strong>
              {p.name}
              {p.person === me && <span className="you"> (du)</span>}
            </strong>
            {p.agents.length === 0 && !p.human_activity && <span className="nothing">gerade nichts sichtbar</span>}
          </div>
          {p.agents.map((a) => (
            <div key={a.session_id} className="agent">
              <div className="p-head">
                <span className={`st ${a.status}`}>{STATUS_LABEL[a.status]}</span>
                <span className="since">{since(a.since)}</span>
              </div>
              <div className="issue">
                <IssueLink n={a.issue} issues={issues} />
              </div>
              <div className="meta">
                <a href={`#agent/${a.session_id}`}>{a.identity}</a>
                {[a.issue_source ? SOURCE_LABEL[a.issue_source] ?? a.issue_source : null, a.branch].filter(Boolean).map((x) => ` · ${x}`)}
              </div>
              {p.person === me && (
                <div className="assign">
                  <AssignIssue sessionId={a.session_id} current={a.issue} onDone={onAssigned} />
                </div>
              )}
            </div>
          ))}
          {p.human_activity && (
            <div className="agent">
              <div className="p-head">
                <span className="st github">GitHub</span>
                <span className="since">{relTime(p.human_activity.ts)}</span>
              </div>
              <div className="issue">
                {HUMAN_LABEL[p.human_activity.kind] ?? p.human_activity.kind}
                {p.human_activity.issue && (
                  <>
                    {" · "}
                    <IssueLink n={p.human_activity.issue} issues={issues} />
                  </>
                )}
              </div>
            </div>
          )}
        </div>
      ))}
    </div>
  );
}

function GroupCard({ g }: { g: IssueGroup }) {
  return (
    <article className={g.alerts.length ? "glass card group has-alert" : "glass card group"}>
      <div className="g-head">
        <span className="num">{g.issue ? <a href={`#issues/${g.issue}`}>#{g.issue}</a> : "Ohne Issue"}</span>
        {g.title && <span className="title">{g.title}</span>}
        <span className="people">{g.people.join(", ")}</span>
      </div>
      {g.alerts.map((e) => (
        <div key={e.seq} className="g-alert">
          <span className="diamond" />
          {describe(e)}
          {e.identity && <span className="mono">{e.identity}</span>}
        </div>
      ))}
      {g.decisions.map((e) => (
        <DecisionCard key={e.seq} e={e} meta={<>Entscheidung · <Actor e={e} /> · {relTime(e.ts)}</>} />
      ))}
      {g.summaries.map((e) =>
        e.type === "summary.published" ? (
          <Summary key={e.seq} e={e} meta={<>Zusammenfassung · <Actor e={e} /> · {relTime(e.ts)}</>} />
        ) : null,
      )}
      {g.highlights.map((e) => (
        <div key={e.seq} className="g-line">
          {describe(e)} <span className="muted">· {e.person ?? e.identity ?? "GitHub"} · {relTime(e.ts)}</span>
        </div>
      ))}
      {g.toolCalls > 0 && (
        <div className="g-meta">
          {g.toolCalls} Werkzeugaufrufe{g.failures ? `, ${g.failures} fehlgeschlagen` : ""}
          {g.files.length > 0 && (
            <>
              {" · geänderte Dateien: "}
              {g.files.slice(0, 5).map((f, i) => (
                <span key={f}>
                  {i > 0 && ", "}
                  <code>{f}</code>
                </span>
              ))}
              {g.files.length > 5 ? ` +${g.files.length - 5}` : ""}
            </>
          )}
        </div>
      )}
    </article>
  );
}

function Stats() {
  const [s, setS] = useState<{ issue_mapping_7d: { mapped: number; total: number; rate: number | null } } | null>(null);
  useEffect(() => {
    api<typeof s>("/api/stats").then(setS).catch(() => {});
  }, []);
  if (!s || s.issue_mapping_7d.rate === null) return null;
  const pct = Math.round(s.issue_mapping_7d.rate * 100);
  return (
    <section className="glass card stats" aria-label="Issue-Zuordnung">
      <h2>Issue-Zuordnung · Team, 7 Tage</h2>
      <div className="big">
        <strong>{pct} %</strong>
        <span>
          {s.issue_mapping_7d.mapped} von {s.issue_mapping_7d.total} Werkzeugaufrufen
        </span>
      </div>
      <div className="bar">
        <progress max={100} value={pct} aria-label={`${pct} % zugeordnet`} />
      </div>
      <p className="note">Strich = Ziel 80 % (Abnahme Phase 1). Nur Team-Wert, keine Einzelwerte.</p>
    </section>
  );
}

type OwnIdentity = { name: string; revoked: number; created_at: string };

function Setup({ login }: { login: string }) {
  const [suffix, setSuffix] = useState("main");
  const [own, setOwn] = useState<OwnIdentity[]>([]);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [result, setResult] = useState<{ identity: string; token: string; relay: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadOwn = useCallback(() => {
    api<OwnIdentity[]>("/api/my/identities").then(setOwn).catch(() => {});
  }, []);
  useEffect(() => {
    loadOwn();
  }, [loadOwn]);

  const action = identityAction(login, suffix, own.map((i) => i.name));
  const name = `${login.toLowerCase()}-${suffix}`;
  return (
    <div className="setup">
      <section className="glass card">
        <h2>Was geteilt wird</h2>
        <p>
          Geteilt werden nur Sitzungen im Team-Repo: Start/Ende, welches Werkzeug lief, Dateipfad relativ zum Repo, gekürzte Fehlermeldungen (ohne Secrets),
          Issue-Nummer aus deinem Auftrag, Branch-Name und die Zusammenfassung deines Agenten. <b>Nie</b> geteilt: Prompt-Texte, Datei-Inhalte, Werkzeug-Ausgaben,
          Antworten von Claude. Notbremse: <code>amp disconnect</code>.
        </p>
      </section>

      <section className="glass card">
        <h2>Token erzeugen</h2>
        {own.length > 0 && (
          <>
            <p>Deine Agenten:</p>
            <ul className="own">
              {own.map((i) => (
                <li key={i.name} className={i.revoked ? "revoked" : ""} title={i.revoked ? "gesperrt" : undefined}>
                  {i.name}
                  {i.revoked ? " (gesperrt)" : ""}
                </li>
              ))}
            </ul>
          </>
        )}
        {!result ? (
          <form
            className="inline setup-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (action === "invalid") return;
              if (action === "replace" && !confirmReplace) return;
              setErr(null);
              api<{ identity: string; token: string; relay: string }>("/api/my/identities", {
                method: "POST",
                body: JSON.stringify({ suffix, replace: action === "replace" }),
              })
                .then((r) => {
                  setResult(r);
                  setConfirmReplace(false);
                  loadOwn();
                })
                .catch((x: Error) => setErr(x.message));
            }}
          >
            <label>
              Name des Agenten
              <input
                value={suffix}
                aria-invalid={action === "invalid" ? true : undefined}
                onChange={(e) => {
                  setSuffix(e.target.value);
                  setConfirmReplace(false);
                }}
                size={12}
              />
            </label>
            <button type="submit" className="btn-primary" disabled={action === "invalid" || (action === "replace" && !confirmReplace)}>
              {action === "replace" ? "Token ersetzen" : "Token erzeugen"}
            </button>
            {action === "invalid" && <span className="field-error">Nur Kleinbuchstaben, Ziffern und Bindestriche, höchstens 20 Zeichen.</span>}
            {action === "replace" && (
              // replacing cuts off a running connector until the new token is entered (#14)
              <span className="replace-warning" role="note">
                <code>{name}</code> gibt es schon. Ein neues Token macht das bisherige sofort ungültig: Ein laufender Connector mit diesem Namen sendet dann
                nichts mehr, bis du das neue Token einträgst. Für einen weiteren Rechner lieber einen neuen Namen wählen.
                <label>
                  <input type="checkbox" checked={confirmReplace} onChange={(e) => setConfirmReplace(e.target.checked)} /> Ja, Token von {name} ersetzen
                </label>
              </span>
            )}
            {err && <span className="field-error">{err}</span>}
          </form>
        ) : (
          <div>
            <p>
              Identität <b>{result.identity}</b>. Der Token wird nur jetzt angezeigt. Im Team-Repo ausführen und den Token einfügen, wenn danach gefragt wird
              (die Eingabe bleibt unsichtbar):
            </p>
            <pre>bun &lt;pfad-zum-dashboard-repo&gt;/agent/src/cli.ts install --relay {result.relay}</pre>
            <pre className="token">{result.token}</pre>
            <p>
              Den Token nie in einen Chat kopieren. Ersetzt du ein bestehendes Token, danach <code>amp install --new-token</code>.
            </p>
          </div>
        )}
      </section>

      <section className="glass card">
        <h2>Aktualisieren und prüfen</h2>
        <p>
          <code>amp status</code> zeigt Verbindung, Connector-Version und was geteilt wird. Neue Version: im Klon <code>git pull</code>, dann{" "}
          <code>amp install</code>.
        </p>
      </section>
    </div>
  );
}

function Login() {
  const notice = loginNotice(location.search);
  return (
    <div className="center">
      <div className="glass login">
        <span className="logo" aria-hidden="true" />
        <h1>AI Melting Pot</h1>
        <p>Wer arbeitet woran – Menschen und Agenten.</p>
        {notice && (
          <p className="login-notice" role="alert">
            {notice}
          </p>
        )}
        <a className="btn btn-primary" href="/auth/github/login">
          Mit GitHub anmelden
        </a>
      </div>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
