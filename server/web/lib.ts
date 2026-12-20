// Pure view logic for the dashboard (tested with bun test). Principle A6: exceptions, not every step.
import type { PresenceRow, StoredEvent } from "@amp/shared";

export type Issue = { number: number; title: string; state: string; assignees: string[] };

export type IssueGroup = {
  issue: number | null;
  title: string | null;
  latestSeq: number;
  alerts: StoredEvent[];
  summaries: StoredEvent[];
  highlights: StoredEvent[]; // PRs, pushes, issue changes, decisions, questions
  toolCalls: number;
  failures: number;
  files: string[];
  people: string[];
};

const HIGHLIGHT = new Set([
  "pr.opened",
  "pr.merged",
  "git.pushed",
  "git.branch_created",
  "issue.assigned",
  "issue.closed",
  "decision.published",
  "question.asked",
]);

/** "New since your last visit", grouped by issue; groups with alerts first, then most recent. */
export function groupByIssue(events: StoredEvent[], issues: Map<number, Issue>): IssueGroup[] {
  const groups = new Map<string, IssueGroup>();
  for (const e of events) {
    const key = String(e.issue ?? "none");
    let g = groups.get(key);
    if (!g) {
      g = { issue: e.issue, title: e.issue ? (issues.get(e.issue)?.title ?? null) : null, latestSeq: 0, alerts: [], summaries: [], highlights: [], toolCalls: 0, failures: 0, files: [], people: [] };
      groups.set(key, g);
    }
    g.latestSeq = Math.max(g.latestSeq, e.seq);
    if (e.person && !g.people.includes(e.person)) g.people.push(e.person);
    if (e.type === "alert.threshold") g.alerts.push(e);
    else if (e.type === "summary.published") g.summaries.push(e);
    else if (HIGHLIGHT.has(e.type)) g.highlights.push(e);
    else if (e.type === "tool.succeeded" || e.type === "tool.failed") {
      g.toolCalls++;
      if (e.type === "tool.failed") g.failures++;
      const t = e.payload.target;
      if (t && ["Edit", "Write", "MultiEdit", "NotebookEdit"].includes(e.payload.tool) && !g.files.includes(t)) g.files.push(t);
    }
  }
  return [...groups.values()]
    .filter((g) => g.alerts.length || g.summaries.length || g.highlights.length || g.toolCalls)
    .sort((a, b) => (b.alerts.length ? 1 : 0) - (a.alerts.length ? 1 : 0) || b.latestSeq - a.latestSeq);
}

/** Issues that concern me: assigned to me, or touched by me or my agents. */
export function myIssues(me: string, events: StoredEvent[], issues: Issue[], presence: PresenceRow[]): Set<number> {
  const s = new Set<number>();
  for (const i of issues) if (i.assignees.includes(me)) s.add(i.number);
  for (const e of events) if (e.person === me && e.issue) s.add(e.issue);
  for (const p of presence) if (p.person === me) for (const a of p.agents) if (a.issue) s.add(a.issue);
  return s;
}

export type Attention = { person: string; name: string; session_id: string; identity: string; issue: number | null; text: string };

/** Action required (Phase 1: threshold alerts on running agents). */
export function attention(presence: PresenceRow[], events: StoredEvent[]): Attention[] {
  const out: Attention[] = [];
  for (const p of presence) {
    for (const a of p.agents) {
      if (a.status !== "needs_help") continue;
      const alert = [...events].reverse().find((e) => e.type === "alert.threshold" && e.payload.target_session === a.session_id);
      let text = "braucht Hilfe";
      if (alert && alert.type === "alert.threshold") {
        text =
          alert.payload.rule === "same_error"
            ? `${alert.payload.count}× derselbe Fehler${alert.payload.tool ? ` (${alert.payload.tool})` : ""}`
            : `${alert.payload.count} Fehler in ${Math.round(alert.payload.window_s / 60)} min`;
      }
      out.push({ person: p.person, name: p.name, session_id: a.session_id, identity: a.identity, issue: a.issue, text });
    }
  }
  return out;
}

export function describe(e: StoredEvent): string {
  switch (e.type) {
    case "session.started":
      return e.payload.source === "startup" ? "Sitzung gestartet" : `Sitzung fortgesetzt (${e.payload.source})`;
    case "session.idle":
      return e.payload.summary_requested ? "wollte aufhören – Zusammenfassung angefordert" : "wartet";
    case "session.ended":
      return "Sitzung beendet";
    case "tool.started":
      return `startet ${e.payload.tool}${e.payload.target ? ` ${e.payload.target}` : ""}`;
    case "tool.succeeded":
      return `${e.payload.tool}${e.payload.target ? ` ${e.payload.target}` : ""}`;
    case "tool.failed":
      return `Fehler bei ${e.payload.tool}: ${e.payload.error.split("\n")[0]}`;
    case "summary.published":
      return `Zusammenfassung: ${e.payload.done}`;
    case "decision.published":
      return `Entscheidung: ${e.payload.title}`;
    case "question.asked":
      return `Frage: ${e.payload.question}`;
    case "question.answered":
      return `Antwort: ${e.payload.answer}`;
    case "alert.threshold":
      return e.payload.rule === "same_error" ? `Warnung: ${e.payload.count}× derselbe Fehler` : `Warnung: ${e.payload.count} Fehler in kurzer Zeit`;
    case "git.branch_created":
      return `Branch ${e.payload.branch} angelegt`;
    case "git.pushed":
      return `${e.payload.commits} Commit(s) nach ${e.payload.branch} gepusht`;
    case "pr.opened":
      return `PR #${e.payload.number} geöffnet: ${e.payload.title}`;
    case "pr.merged":
      return `PR #${e.payload.number} gemergt`;
    case "issue.assigned":
      return `Issue #${e.payload.number} zugewiesen an ${e.payload.assignees.join(", ")}`;
    case "issue.closed":
      return `Issue #${e.payload.number} geschlossen`;
    default:
      return e.type;
  }
}

/**
 * Merges events by seq: drops duplicates, keeps seq order, keeps at most `max` (newest).
 * Live events, catch-up pages after a reconnect and the first load can overlap or arrive out of order (#10).
 */
export function mergeEvents(prev: StoredEvent[], incoming: StoredEvent[], max = Infinity): StoredEvent[] {
  if (!incoming.length) return prev;
  const last = prev.at(-1)?.seq ?? 0;
  let merged: StoredEvent[];
  if (incoming.every((e, i) => e.seq > (i ? incoming[i - 1]!.seq : last))) {
    merged = prev.concat(incoming); // common case: newer events in order
  } else {
    const bySeq = new Map(prev.map((e) => [e.seq, e]));
    for (const e of incoming) bySeq.set(e.seq, e);
    merged = [...bySeq.values()].sort((a, b) => a.seq - b.seq);
  }
  return merged.length > max ? merged.slice(-max) : merged;
}

/** At most this many events are loaded and kept in the browser (20 feed pages of 1000). */
export const MAX_EVENTS = 20_000;

/**
 * Where to start reading the feed so that at most `max` events load, newest first in importance (#11).
 * seq is never reused (retention deletes the oldest rows), so head - max bounds the count; gaps only make it smaller.
 * `skipped`: events after `from` are left out because the absence was too long.
 */
export function feedStart(from: number, head: number, max = MAX_EVENTS): { after: number; skipped: boolean } {
  const floor = Math.max(0, head - max);
  return from >= floor ? { after: Math.max(0, from), skipped: false } : { after: floor, skipped: true };
}

export type IssueInput = { ok: true; issue: number | null } | { ok: false };

/** "Issue zuordnen": empty removes the mapping, "42" or "#42" sets it, anything else is refused (#13). */
export function parseIssueInput(input: string): IssueInput {
  if (input.trim() === "") return { ok: true, issue: null }; // only a really empty field removes the mapping
  const t = input.trim().replace(/^#\s*/, "");
  if (!/^\d{1,9}$/.test(t) || Number(t) === 0) return { ok: false };
  return { ok: true, issue: Number(t) };
}

/** Setup form: does this name create a new identity or replace the token of an existing one (#14)? */
export function identityAction(login: string, suffix: string, existing: string[]): "create" | "replace" | "invalid" {
  if (!/^[a-z0-9-]{1,20}$/.test(suffix)) return "invalid";
  return existing.includes(`${login.toLowerCase()}-${suffix}`) ? "replace" : "create";
}

/** Text for a failed first load (#12). fetch() rejects with a TypeError when the relay cannot be reached. */
export function loadErrorText(e: unknown): string {
  if (e instanceof TypeError) return "Das Relay ist nicht erreichbar. Prüfe deine Verbindung und versuche es erneut.";
  const detail = e instanceof Error ? e.message : String(e);
  return `Das Relay hat mit einem Fehler geantwortet (${detail}). Versuche es gleich noch einmal.`;
}

/** Notice on the login page after a refused or failed GitHub login (#15). */
export function loginNotice(search: string): string | null {
  const reason = new URLSearchParams(search).get("login");
  if (reason === "not-enabled") {
    return "Dein GitHub-Konto ist für dieses Dashboard noch nicht freigeschaltet. Bitte die Person, die das Relay betreibt, dich freizuschalten, und melde dich danach noch einmal an.";
  }
  if (reason === "failed") return "Die Anmeldung bei GitHub hat nicht geklappt. Bitte versuche es noch einmal.";
  return null;
}

/** Log view: hides single tool calls unless details are requested (A6). */
export function logEntries(events: StoredEvent[], details: boolean, max = 150): StoredEvent[] {
  const filtered = details ? events : events.filter((e) => e.type !== "tool.started" && e.type !== "tool.succeeded");
  return filtered.slice(-max).reverse();
}

export function relTime(iso: string, now = Date.now()): string {
  const s = Math.max(0, Math.round((now - Date.parse(iso)) / 1000));
  if (s < 60) return "gerade eben";
  if (s < 3600) return `vor ${Math.round(s / 60)} min`;
  if (s < 86400) return `vor ${Math.round(s / 3600)} h`;
  return `vor ${Math.round(s / 86400)} Tagen`;
}

/** Repo for the sidebar: the most frequent project among recent events (a relay serves one team repo in Phase 1). */
export function projectLabel(events: StoredEvent[]): { name: string; path: string } | null {
  const counts = new Map<string, number>();
  for (const e of events.slice(-500)) if (e.project) counts.set(e.project, (counts.get(e.project) ?? 0) + 1);
  const top = [...counts].sort((a, b) => b[1] - a[1])[0]?.[0];
  if (!top) return null;
  const parts = top.split("/");
  return { name: parts.at(-1)!, path: parts.length > 2 ? parts.slice(1).join("/") : top };
}
