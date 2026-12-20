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
  mergeEvents,
  myIssues,
  parseIssueInput,
  relTime,
  type Issue,
  type IssueGroup,
} from "./lib.ts";

type Me = { person: string; name: string; last_visit_seq: number; head_seq: number };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  if (res.status === 401) throw new Error("401");
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return (await res.json()) as T;
}

/** Reads the feed after `after`, at most 20 pages (= MAX_EVENTS); `next_after` is the last seq read. */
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
  const [loadError, setLoadError] = useState<string | null>(null);
  // events since the last visit were left out because there were too many (#11)
  const [skipped, setSkipped] = useState(false);
  const presenceTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  // highest seq known to be loaded without gaps; catch-up after a reconnect starts here (#10)
  const cursor = useRef(0);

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
      const start = feedStart(Math.max(0, Math.min(m.last_visit_seq, m.head_seq - 1500)), m.head_seq);
      const feed = await loadFeed(start.after);
      cursor.current = feed.next_after;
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
      let synced = false;
      socket.onopen = async () => {
        try {
          // subscribed before these requests, so live events cover everything after them
          const { head_seq } = await api<Me>("/api/me");
          // after a very long time offline, jump to the newest MAX_EVENTS instead of loading the old gap first (#11)
          const start = feedStart(cursor.current, head_seq);
          const feed = await loadFeed(start.after);
          if (stop || ws !== socket) return;
          setEvents((prev) =>
            start.skipped
              ? mergeEvents(feed.events, prev.filter((e) => e.seq > feed.next_after), MAX_EVENTS)
              : mergeEvents(prev, feed.events, MAX_EVENTS),
          );
          if (start.skipped) setSkipped(true);
          cursor.current = start.skipped ? feed.next_after : Math.max(cursor.current, feed.next_after);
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
        setEvents((prev) => mergeEvents(prev, [msg.event], MAX_EVENTS));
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
  if (loadError)
    return (
      <div className="load-error" role="alert">
        <h1>Team-Dashboard</h1>
        <p>{loadError}</p>
        <button onClick={() => void load()}>Erneut versuchen</button>
      </div>
    );
  if (!me) return <div className="loading">Lade …</div>;

  const markSeen = async () => {
    const head = events.at(-1)?.seq ?? me.head_seq;
    const r = await api<{ last_visit_seq: number }>("/api/visit", { method: "POST", body: JSON.stringify({ seq: head }) });
    setMe({ ...me, last_visit_seq: r.last_visit_seq });
    setSkipped(false);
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
        <PresenceTable presence={presence} issues={issueMap} me={me.person} onAssigned={loadPresence} />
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
        {skipped && (
          <p className="notice">
            Du warst länger weg: Geladen sind nur die neuesten rund {MAX_EVENTS.toLocaleString("de-DE")} Ereignisse. Ältere Ereignisse seit deinem letzten Besuch
            fehlen in dieser Ansicht.
          </p>
        )}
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
      <Setup login={me.person} />
    </div>
  );
}

function PresenceTable({ presence, issues, me, onAssigned }: { presence: PresenceRow[]; issues: Map<number, Issue>; me: string; onAssigned: () => void }) {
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
                  {p.person === me && <AssignIssue sessionId={a.session_id} current={a.issue} onDone={onAssigned} />}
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

function AssignIssue({ sessionId, current, onDone }: { sessionId: string; current: number | null; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button
        className="link small"
        onClick={() => {
          setVal(current ? String(current) : "");
          setErr(null);
          setOpen(true);
        }}
      >
        {current ? "ändern" : "Issue zuordnen"}
      </button>
    );
  return (
    <form
      className="inline"
      onSubmit={(e) => {
        e.preventDefault();
        // a typo must never silently remove a correct mapping (#13)
        const parsed = parseIssueInput(val);
        if (!parsed.ok) {
          setErr("Bitte nur eine Issue-Nummer eingeben, z. B. 42. Leer lassen entfernt die Zuordnung.");
          return;
        }
        setBusy(true);
        setErr(null);
        api(`/api/sessions/${sessionId}/issue`, { method: "POST", body: JSON.stringify({ issue: parsed.issue }) })
          .then(() => {
            setOpen(false);
            onDone();
          })
          .catch((x: Error) => setErr(x.message === "401" ? "Du bist nicht mehr angemeldet. Bitte lade die Seite neu." : `Zuordnung nicht gespeichert (${x.message}).`))
          .finally(() => setBusy(false));
      }}
    >
      <input aria-label="Issue-Nummer" aria-invalid={err ? true : undefined} value={val} onChange={(e) => setVal(e.target.value)} placeholder="#42" size={5} />
      <button type="submit" disabled={busy}>
        OK
      </button>
      <button type="button" className="link small" onClick={() => setOpen(false)}>
        Abbrechen
      </button>
      {err && (
        <span className="bad field-error" role="alert">
          {err}
        </span>
      )}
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

type OwnIdentity = { name: string; revoked: number; created_at: string };

function Setup({ login }: { login: string }) {
  const [open, setOpen] = useState(false);
  const [suffix, setSuffix] = useState("main");
  const [own, setOwn] = useState<OwnIdentity[]>([]);
  const [confirmReplace, setConfirmReplace] = useState(false);
  const [result, setResult] = useState<{ identity: string; token: string; relay: string } | null>(null);
  const [err, setErr] = useState<string | null>(null);

  const loadOwn = useCallback(() => {
    api<OwnIdentity[]>("/api/my/identities").then(setOwn).catch(() => {});
  }, []);
  useEffect(() => {
    if (open) loadOwn();
  }, [open, loadOwn]);

  if (!open)
    return (
      <footer>
        <button className="link" onClick={() => setOpen(true)}>
          Agent verbinden / Was wird geteilt?
        </button>
      </footer>
    );
  const action = identityAction(login, suffix, own.map((i) => i.name));
  const name = `${login.toLowerCase()}-${suffix}`;
  return (
    <section className="setup">
      <h2>Agent verbinden</h2>
      <p>
        Geteilt werden nur Sitzungen im Team-Repo: Start/Ende, welches Werkzeug lief, Dateipfad relativ zum Repo, gekürzte Fehlermeldungen (ohne Secrets),
        Issue-Nummer aus deinem Auftrag, Branch-Name und die Zusammenfassung deines Agenten. <b>Nie</b> geteilt: Prompt-Texte, Datei-Inhalte, Werkzeug-Ausgaben,
        Antworten von Claude. Notbremse: <code>amp disconnect</code>.
      </p>
      {own.length > 0 && (
        <p className="muted">
          Deine Agenten:{" "}
          {own.map((i, n) => (
            <span key={i.name}>
              {n > 0 && ", "}
              <code>{i.name}</code>
              {i.revoked ? " (gesperrt)" : ""}
            </span>
          ))}
        </p>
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
            Name des Agenten:{" "}
            <input
              value={suffix}
              onChange={(e) => {
                setSuffix(e.target.value);
                setConfirmReplace(false);
              }}
              size={12}
            />
          </label>{" "}
          <button type="submit" disabled={action === "invalid" || (action === "replace" && !confirmReplace)}>
            {action === "replace" ? "Token ersetzen" : "Token erzeugen"}
          </button>
          {action === "invalid" && <span className="bad field-error"> Nur Kleinbuchstaben, Ziffern und Bindestriche, höchstens 20 Zeichen.</span>}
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
          {err && <span className="bad field-error"> {err}</span>}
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
  const notice = loginNotice(location.search);
  return (
    <div className="login">
      <h1>Team-Dashboard</h1>
      <p>Wer arbeitet woran – Menschen und Agenten.</p>
      {notice && (
        <p className="login-notice" role="alert">
          {notice}
        </p>
      )}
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
