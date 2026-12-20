import { StrictMode, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createRoot } from "react-dom/client";
import type { DashboardServerMessage, PresenceRow, StoredEvent } from "@amp/shared";
import { attention, describe, groupByIssue, logEntries, mergeEvents, myIssues, relTime, type Issue, type IssueGroup } from "./lib.ts";

type Me = { person: string; name: string; last_visit_seq: number; head_seq: number };

const LIVE_MAX_EVENTS = 5000; // kept in memory while live (limit for long absences: #11)

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  if (res.status === 401) throw new Error("401");
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Reads the feed after `after`, at most 20 pages; `next_after` is the last seq read. */
async function loadFeed(after: number): Promise<{ events: StoredEvent[]; next_after: number }> {
  const events: StoredEvent[] = [];
  for (let i = 0; i < 20; i++) {
    const page = await api<{ events: StoredEvent[]; next_after: number; has_more: boolean }>(`/api/feed?after=${after}&limit=1000`);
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
const STATUS_LABEL = { running: "läuft", idle: "wartet", needs_help: "braucht Hilfe" } as const;
const issueLabel = (n: number | null, issues: Map<number, Issue>) => (n ? `#${n}${issues.get(n) ? ` ${issues.get(n)!.title}` : ""}` : "ohne Issue");

function App() {
  const [me, setMe] = useState<Me | null>(null);
  const [loggedOut, setLoggedOut] = useState(false);
  const [events, setEvents] = useState<StoredEvent[]>([]);
  const [presence, setPresence] = useState<PresenceRow[]>([]);
  const [issues, setIssues] = useState<Issue[]>([]);
  const [onlyMine, setOnlyMine] = useState(true);
  const [details, setDetails] = useState(false);
  const [live, setLive] = useState(false);
  const [tick, setTick] = useState(0);
  const [ready, setReady] = useState(false);
  const presenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // highest seq known to be loaded without gaps; catch-up after a reconnect starts here (#10)
  const cursor = useRef(0);

  const loadPresence = useCallback(() => {
    api<PresenceRow[]>("/api/presence").then(setPresence).catch(() => {});
  }, []);

  useEffect(() => {
    (async () => {
      try {
        const m = await api<Me>("/api/me");
        setMe(m);
        const [p, i] = await Promise.all([api<PresenceRow[]>("/api/presence"), api<Issue[]>("/api/issues")]);
        setPresence(p);
        setIssues(i);
        const feed = await loadFeed(Math.max(0, Math.min(m.last_visit_seq, m.head_seq - 1500)));
        cursor.current = feed.next_after;
        setEvents(feed.events);
        setReady(true);
      } catch (e) {
        if ((e as Error).message === "401") setLoggedOut(true);
      }
    })();
  }, []);

  // live updates; after every (re)connect fetch what was missed while offline (#10)
  useEffect(() => {
    if (!ready) return;
    let ws: WebSocket | null = null;
    let stop = false;
    let retry = 1000;
    const connect = () => {
      const socket = new WebSocket(`${location.protocol === "https:" ? "wss" : "ws"}://${location.host}/ws`);
      ws = socket;
      let synced = false;
      socket.onopen = async () => {
        try {
          // subscribed before this request, so live events cover everything after it
          const feed = await loadFeed(cursor.current);
          if (stop || ws !== socket) return;
          setEvents((prev) => mergeEvents(prev, feed.events, LIVE_MAX_EVENTS));
          cursor.current = Math.max(cursor.current, feed.next_after);
          synced = true;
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
        setEvents((prev) => mergeEvents(prev, [msg.event], LIVE_MAX_EVENTS));
        // before the catch-up finished, the gap below this event may still be open
        if (synced) cursor.current = Math.max(cursor.current, msg.event.seq);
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
  void tick;

  if (loggedOut) return <Login />;
  if (!me) return <div className="loading">Lade …</div>;

  const markSeen = async () => {
    const head = events.at(-1)?.seq ?? me.head_seq;
    const r = await api<{ last_visit_seq: number }>("/api/visit", { method: "POST", body: JSON.stringify({ seq: head }) });
    setMe({ ...me, last_visit_seq: r.last_visit_seq });
  };

  return (
    <div className="app">
      <header>
        <h1>Team-Dashboard</h1>
        <span className={live ? "live on" : "live"}>{live ? "live" : "offline"}</span>
        <span className="spacer" />
        <span className="who">{me.name}</span>
        <button className="link" onClick={() => api("/auth/logout", { method: "POST" }).finally(() => location.reload())}>
          Abmelden
        </button>
      </header>

      {needs.length > 0 && (
        <section className="attention">
          <h2>Braucht Aufmerksamkeit</h2>
          {needs.map((n) => (
            <div key={n.session_id} className="row alert">
              <strong>{n.name}</strong> · {n.identity} · {issueLabel(n.issue, issueMap)} – {n.text}
            </div>
          ))}
        </section>
      )}

      <section>
        <h2>Wer arbeitet woran</h2>
        <PresenceTable presence={presence} issues={issueMap} me={me.person} />
      </section>

      <section>
        <div className="section-head">
          <h2>Neu seit deinem letzten Besuch {fresh.length > 0 && <span className="count">{fresh.length}</span>}</h2>
          <label className="toggle">
            <input type="checkbox" checked={onlyMine} onChange={(e) => setOnlyMine(e.target.checked)} /> nur meine Issues
          </label>
          <button onClick={markSeen} disabled={!fresh.length}>
            Alles gesehen
          </button>
        </div>
        {groups.length === 0 && <p className="empty">Nichts Neues{onlyMine && hiddenGroups > 0 ? ` in deinen Issues (${hiddenGroups} weitere Issues mit Neuigkeiten)` : ""}.</p>}
        {groups.map((g) => (
          <GroupCard key={String(g.issue)} g={g} />
        ))}
        {onlyMine && hiddenGroups > 0 && groups.length > 0 && (
          <button className="link" onClick={() => setOnlyMine(false)}>
            {hiddenGroups} weitere Issues anzeigen
          </button>
        )}
      </section>

      <section>
        <div className="section-head">
          <h2>Protokoll</h2>
          <label className="toggle">
            <input type="checkbox" checked={details} onChange={(e) => setDetails(e.target.checked)} /> einzelne Werkzeugaufrufe
          </label>
        </div>
        <ul className="log">
          {logEntries(events, details).map((e) => (
            <li key={e.seq} className={e.type.startsWith("alert") || e.type === "tool.failed" ? "bad" : ""}>
              <time title={e.ts}>{relTime(e.ts)}</time>
              <span className="actor">{e.identity ?? e.person ?? "GitHub"}</span>
              <span className="issue">{e.issue ? `#${e.issue}` : ""}</span>
              <span className="text">{describe(e)}</span>
            </li>
          ))}
        </ul>
      </section>

      <Stats />
      <Setup />
    </div>
  );
}

function PresenceTable({ presence, issues, me }: { presence: PresenceRow[]; issues: Map<number, Issue>; me: string }) {
  if (!presence.length) return <p className="empty">Noch niemand freigeschaltet.</p>;
  return (
    <table className="presence">
      <tbody>
        {presence.map((p) => (
          <tr key={p.person}>
            <th>{p.name}</th>
            <td>
              {p.agents.length === 0 && !p.human_activity && <span className="muted">gerade nichts sichtbar</span>}
              {p.agents.map((a) => (
                <div key={a.session_id} className={`agent ${a.status}`}>
                  <span className="dot" />
                  <span className="status">{STATUS_LABEL[a.status]}</span> {a.identity} · {issueLabel(a.issue, issues)}
                  {a.issue_source && <span className="muted"> ({a.issue_source === "prompt" ? "aus Auftrag" : a.issue_source === "branch" ? "aus Branch" : a.issue_source === "pr" ? "aus PR" : "manuell"})</span>}
                  {a.branch && <span className="muted"> · {a.branch}</span>}
                  <span className="muted"> · seit {relTime(a.since).replace("vor ", "")}</span>
                  {p.person === me && <AssignIssue sessionId={a.session_id} current={a.issue} />}
                </div>
              ))}
              {p.human_activity && (
                <div className="human">
                  <span className="muted">GitHub: </span>
                  {HUMAN_LABEL[p.human_activity.kind] ?? p.human_activity.kind} {p.human_activity.issue ? `· ${issueLabel(p.human_activity.issue, issues)}` : ""}{" "}
                  <span className="muted">{relTime(p.human_activity.ts)}</span>
                </div>
              )}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function AssignIssue({ sessionId, current }: { sessionId: string; current: number | null }) {
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState(current ? String(current) : "");
  if (!open)
    return (
      <button className="link small" onClick={() => setOpen(true)}>
        {current ? "ändern" : "Issue zuordnen"}
      </button>
    );
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault();
        const n = val.trim() ? Number(val.replace("#", "")) : null;
        api(`/api/sessions/${sessionId}/issue`, { method: "POST", body: JSON.stringify({ issue: n }) }).then(() => location.reload());
      }}
    >
      <input value={val} onChange={(e) => setVal(e.target.value)} placeholder="#42" size={5} />
      <button type="submit">OK</button>
    </form>
  );
}

function GroupCard({ g }: { g: IssueGroup }) {
  return (
    <div className={g.alerts.length ? "card has-alert" : "card"}>
      <div className="card-head">
        <strong>{g.issue ? `#${g.issue}` : "Ohne Issue"}</strong> {g.title && <span>{g.title}</span>}
        <span className="spacer" />
        <span className="muted">{g.people.join(", ")}</span>
      </div>
      {g.alerts.map((e) => (
        <div key={e.seq} className="line alert">
          ⚠ {describe(e)} <span className="muted">({e.identity})</span>
        </div>
      ))}
      {g.summaries.map((e) =>
        e.type === "summary.published" ? (
          <div key={e.seq} className="summary">
            <div className="muted">
              Zusammenfassung von {e.identity} · {relTime(e.ts)}
            </div>
            <div>
              <b>Erledigt:</b> {e.payload.done}
            </div>
            {e.payload.open && (
              <div>
                <b>Offen:</b> {e.payload.open}
              </div>
            )}
            {e.payload.next_step && (
              <div>
                <b>Nächster Schritt:</b> {e.payload.next_step}
              </div>
            )}
          </div>
        ) : null,
      )}
      {g.highlights.map((e) => (
        <div key={e.seq} className="line">
          {describe(e)} <span className="muted">· {e.person ?? e.identity ?? "GitHub"} · {relTime(e.ts)}</span>
        </div>
      ))}
      {g.toolCalls > 0 && (
        <div className="line muted">
          {g.toolCalls} Werkzeugaufrufe{g.failures ? `, ${g.failures} fehlgeschlagen` : ""}
          {g.files.length ? ` · geänderte Dateien: ${g.files.slice(0, 5).join(", ")}${g.files.length > 5 ? ` +${g.files.length - 5}` : ""}` : ""}
        </div>
      )}
    </div>
  );
}

function Stats() {
  const [s, setS] = useState<{ issue_mapping_7d: { mapped: number; total: number; rate: number | null } } | null>(null);
  useEffect(() => {
    api<typeof s>("/api/stats").then(setS).catch(() => {});
  }, []);
  if (!s || s.issue_mapping_7d.rate === null) return null;
  return (
    <p className="muted stats">
      Issue-Zuordnung (Team, 7 Tage): {Math.round(s.issue_mapping_7d.rate * 100)} % der Agenten-Aktivität ({s.issue_mapping_7d.mapped} von {s.issue_mapping_7d.total} Werkzeugaufrufen)
    </p>
  );
}

function Setup() {
  const [open, setOpen] = useState(false);
  const [suffix, setSuffix] = useState("main");
  const [result, setResult] = useState<{ identity: string; token: string; relay: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);
  if (!open)
    return (
      <footer>
        <button className="link" onClick={() => setOpen(true)}>
          Agent verbinden / Was wird geteilt?
        </button>
      </footer>
    );
  return (
    <section className="setup">
      <h2>Agent verbinden</h2>
      <p>
        Geteilt werden nur Sitzungen im Team-Repo: Start/Ende, welches Werkzeug lief, Dateipfad relativ zum Repo, gekürzte Fehlermeldungen (ohne Secrets),
        Issue-Nummer aus deinem Auftrag, Branch-Name und die Zusammenfassung deines Agenten. <b>Nie</b> geteilt: Prompt-Texte, Datei-Inhalte, Werkzeug-Ausgaben,
        Antworten von Claude. Notbremse: <code>amp disconnect</code>.
      </p>
      {!result ? (
        <form
          className="inline"
          onSubmit={(e) => {
            e.preventDefault();
            setErr(null);
            api<{ identity: string; token: string; relay: string }>("/api/my/identities", { method: "POST", body: JSON.stringify({ suffix }) })
              .then(setResult)
              .catch((x: Error) => setErr(x.message));
          }}
        >
          Name des Agenten: <input value={suffix} onChange={(e) => setSuffix(e.target.value)} size={12} /> <button type="submit">Token erzeugen</button>
          {err && <span className="bad"> {err}</span>}
        </form>
      ) : (
        <div>
          <p>
            Identität <b>{result.identity}</b>. Der Token wird nur jetzt angezeigt. Im Team-Repo ausführen und den Token einfügen, wenn danach gefragt wird:
          </p>
          <pre>bun &lt;pfad-zum-dashboard-repo&gt;/agent/src/cli.ts install --relay {result.relay}</pre>
          <pre className="token">{result.token}</pre>
        </div>
      )}
    </section>
  );
}

function Login() {
  return (
    <div className="login">
      <h1>Team-Dashboard</h1>
      <p>Wer arbeitet woran – Menschen und Agenten.</p>
      <a className="button" href="/auth/github/login">
        Mit GitHub anmelden
      </a>
    </div>
  );
}

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
