// Pieces shared by the dashboard views.
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import type { Decision, SessionInfo, StoredEvent } from "@amp/shared";
import { duration, loadErrorText, parseIssueInput, type Issue } from "./lib.ts";

export async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(path, { ...init, headers: { "content-type": "application/json", ...(init?.headers ?? {}) } });
  if (res.status === 401) throw new Error("401");
  if (!res.ok) throw new Error(((await res.json().catch(() => ({}))) as { error?: string }).error ?? `HTTP ${res.status}`);
  return (await res.json()) as T;
}

export const STATUS_LABEL: Record<SessionInfo["status"], string> = { running: "läuft", idle: "wartet", needs_help: "braucht Hilfe", inactive: "nicht aktiv" };
export const SOURCE_LABEL: Record<string, string> = { prompt: "aus Auftrag", branch: "aus Branch", pr: "aus PR", manual: "manuell" };

export const Icon = ({ d }: { d: string }) => (
  <svg viewBox="0 0 24 24" aria-hidden="true">
    <path d={d} />
  </svg>
);

export const isBad = (e: StoredEvent) => e.type.startsWith("alert") || e.type === "tool.failed";
export const clock = (iso: string) => new Date(iso).toLocaleTimeString("de-DE", { hour: "2-digit", minute: "2-digit" });
/** Time of day, with the date when it was not today. */
export const when = (iso: string) =>
  new Date(iso).toDateString() === new Date().toDateString()
    ? clock(iso)
    : new Date(iso).toLocaleString("de-DE", { day: "2-digit", month: "2-digit", hour: "2-digit", minute: "2-digit" });
export const since = (iso: string) => `seit ${duration(iso)}`;

export const IssueLink = ({ n, issues }: { n: number | null; issues: Map<number, Issue> }) =>
  n ? (
    <a className="tlink" href={`#issues/${n}`}>
      #{n}
      {issues.get(n) ? ` ${issues.get(n)!.title}` : ""}
    </a>
  ) : (
    <>ohne Issue</>
  );

/** Who did it: agents link to their session, people and GitHub are plain text. */
export const Actor = ({ e }: { e: StoredEvent }) =>
  e.identity && e.session_id ? <a href={`#agent/${e.session_id}`}>{e.identity}</a> : <>{e.identity ?? e.person ?? "GitHub"}</>;

export const ToolsToggle = ({ on, set }: { on: boolean; set: (v: boolean) => void }) => (
  <label className="chk">
    <input type="checkbox" checked={on} onChange={(e) => set(e.target.checked)} /> einzelne Werkzeugaufrufe
  </label>
);

export function Summary({ e, meta }: { e: Extract<StoredEvent, { type: "summary.published" }>; meta?: ReactNode }) {
  return (
    <div className="summary">
      {meta && <div className="meta">{meta}</div>}
      <div className="parts">
        <div className="done">
          <h3>Erledigt</h3>
          <p>{e.payload.done}</p>
        </div>
        <div>
          <h3>Offen</h3>
          <p>{e.payload.open || "–"}</p>
        </div>
        <div className="next">
          <h3>Nächster Schritt</h3>
          <p>{e.payload.next_step || "–"}</p>
        </div>
      </div>
    </div>
  );
}

/** What was decided and why (K4). */
export function DecisionCard({ e, meta }: { e: Decision; meta?: ReactNode }) {
  const { title, decision, reason, alternatives, files } = e.payload;
  return (
    <div className="decision">
      {meta && <div className="meta">{meta}</div>}
      <h3>{title}</h3>
      <p>{decision}</p>
      <dl>
        <div>
          <dt>Warum</dt>
          <dd>{reason}</dd>
        </div>
        {alternatives && (
          <div>
            <dt>Verworfen</dt>
            <dd>{alternatives}</dd>
          </div>
        )}
        {files && files.length > 0 && (
          <div>
            <dt>Dateien</dt>
            <dd className="mono">{files.join(", ")}</dd>
          </div>
        )}
      </dl>
    </div>
  );
}

export function Files({ files }: { files: { path: string; edits: number }[] }) {
  return (
    <ul className="files">
      {files.map((f) => (
        <li key={f.path}>
          {f.path}
          {f.edits > 1 && <span className="muted"> {f.edits}×</span>}
        </li>
      ))}
    </ul>
  );
}

/**
 * Reads a view from the relay and reads it again when `rev` changes (a new live event, a reconnect or the 30 s tick),
 * at most once per second. A failed refresh keeps the last good data; the badge already says "offline".
 */
export function useLive<T>(path: string) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const current = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const load = useCallback(() => {
    const id = ++current.current;
    const isOutdated = () => id !== current.current;
    api<T>(path)
      .then((d) => {
        if (isOutdated()) return;
        setData(d);
        setError(null);
      })
      .catch((e: Error) => {
        if (isOutdated()) return;
        if (e.message.startsWith("unknown ")) setError("unknown");
        else setError(e.message === "401" ? "Du bist nicht mehr angemeldet. Bitte lade die Seite neu." : loadErrorText(e));
      });
  }, [path]);

  useEffect(() => {
    load();
    return () => {
      current.current++;
      if (timer.current) clearTimeout(timer.current);
      timer.current = null;
    };
  }, [load]);

  const refresh = useCallback(() => {
    timer.current ??= setTimeout(() => {
      timer.current = null;
      load();
    }, 1000);
  }, [load]);
  return { data, error, load, refresh };
}

export function LoadProblem({ error, unknown, retry }: { error: string | null; unknown: string; retry: () => void }) {
  if (!error) return <p className="loading">Lade …</p>;
  if (error === "unknown") return <p className="empty">{unknown}</p>;
  return (
    <div role="alert">
      <p className="empty">{error}</p>
      <button onClick={retry}>Erneut versuchen</button>
    </div>
  );
}

export function AssignIssue({ sessionId, current, onDone }: { sessionId: string; current: number | null; onDone: () => void }) {
  const [open, setOpen] = useState(false);
  const [val, setVal] = useState("");
  const [err, setErr] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  if (!open)
    return (
      <button
        className="link"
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
