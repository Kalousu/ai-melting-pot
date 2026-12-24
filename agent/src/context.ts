import { mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { SessionContextSchema, type SessionContext } from "@amp/shared";
import { writeFileAtomic } from "./config.ts";
import { paths } from "./paths.ts";

export const MAX_NOTE_CHARS = 4000;
const MAX_TITLES = 8;
const MAX_FILES_SHOWN = 3;
const FRESH_MS = 5 * 60_000;
const LOCK_STALE_MS = 5_000;

export type Delivered = { keys: string[]; overviewDue: boolean };
export type Moment = { hook: string; source?: string; issue: number | null; branch: string | null; touches: (file: string) => boolean };
export type Note = { text: string; entries: number };

const nothingDelivered = (): Delivered => ({ keys: [], overviewDue: true });
const file = (sessionId: string, kind: "inbox.json" | "delivered.json" | "lock") =>
  join(paths.context(), `${sessionId.replace(/[^\w-]/g, "_").slice(0, 100)}.${kind}`);

export function storeContexts(contexts: SessionContext[], now = Date.now()): void {
  try {
    for (const context of contexts) writeFileAtomic(file(context.session_id, "inbox.json"), JSON.stringify({ received: now, context }));
  } catch {}
}

function freshContext(sessionId: string, now: number): SessionContext | null {
  try {
    const { received, context } = JSON.parse(readFileSync(file(sessionId, "inbox.json"), "utf8")) as { received: number; context: unknown };
    const parsed = SessionContextSchema.safeParse(context);
    return parsed.success && Math.abs(now - received) < FRESH_MS ? parsed.data : null;
  } catch {
    return null;
  }
}

function delivered(sessionId: string): Delivered {
  try {
    return { ...nothingDelivered(), ...(JSON.parse(readFileSync(file(sessionId, "delivered.json"), "utf8")) as Partial<Delivered>) };
  } catch {
    return nothingDelivered();
  }
}

export function takeNote(sessionId: string, moment: Moment, now = Date.now()): Note | null {
  return onlyOneHookAtATime(sessionId, () => {
    let before = delivered(sessionId);
    if (moment.hook === "SessionStart") {
      const conversationWasShortened = moment.source === "compact" || moment.source === "clear";
      before = { keys: conversationWasShortened ? [] : before.keys, overviewDue: true };
    }
    const context = freshContext(sessionId, now);
    const promptNamedAnotherIssue = moment.hook === "UserPromptSubmit" && context?.issue?.number !== (moment.issue ?? undefined);
    const result = context && !promptNamedAnotherIssue ? composeNote(context, before, moment) : null;
    writeFileAtomic(file(sessionId, "delivered.json"), JSON.stringify(result?.after ?? before));
    return result?.note ?? null;
  });
}

function onlyOneHookAtATime<T>(sessionId: string, run: () => T): T | null {
  const lock = file(sessionId, "lock");
  mkdirSync(paths.context(), { recursive: true, mode: 0o700 });
  try {
    if (Date.now() - statSync(lock).mtimeMs > LOCK_STALE_MS) rmSync(lock, { force: true });
  } catch {}
  try {
    writeFileSync(lock, "", { flag: "wx", mode: 0o600 });
  } catch {
    return null;
  }
  try {
    return run();
  } finally {
    rmSync(lock, { force: true });
  }
}

const inline = (text: string) =>
  text
    .replace(/[\s\p{Cc}\p{Cf}]+/gu, " ")
    .replaceAll("<", "‹")
    .replaceAll(">", "›")
    .trim();
const SAFE_IN_A_SHELL = /^[\w./#@+-]+$/;
const shownBranch = (branch: string) => (SAFE_IN_A_SHELL.test(branch) ? `branch ${branch}` : "a branch with an unusual name");
const quoted = (text: string) => `"${inline(text)}"`;
const day = (iso: string) => iso.slice(0, 10);
const minute = (iso: string) => `${iso.slice(0, 16).replace("T", " ")} UTC`;
const on = (issue: number | null) => (issue === null ? "" : ` for #${issue}`);

function shownFiles(files: string[]): string {
  if (!files.length) return "";
  const more = files.length > MAX_FILES_SHOWN ? ` and ${files.length - MAX_FILES_SHOWN} more` : "";
  return ` (files: ${files.slice(0, MAX_FILES_SHOWN).map(inline).join(", ")}${more})`;
}

type Entry = { key: string; text: string };

function outdatedBy(key: string): string[] {
  const [kind, id] = key.split(":");
  if (kind === "withdrawn") return [`decision:${id}`, `decision-title:${id}`];
  return kind === "decision" || kind === "decision-title" ? [`withdrawn:${id}`] : [];
}

export function composeNote(c: SessionContext, before: Delivered, { branch: ownBranch, touches }: Pick<Moment, "branch" | "touches">): { note: Note | null; after: Delivered } {
  const known = new Set(before.keys);
  const isNew = (e: Entry) => !known.has(e.key);
  const lines: { text: string; entries: Entry[] }[] = [];
  const line = (entry: Entry) => {
    if (isNew(entry)) lines.push({ text: entry.text, entries: [entry] });
  };
  const list = (intro: string, entries: Entry[]) => {
    const fresh = entries.filter(isNew);
    if (fresh.length) lines.push({ text: `${intro} ${fresh.map((e) => e.text).join("; ")}.`, entries: fresh });
  };

  if (c.issue) line({ key: `issue:${c.issue.number}`, text: issueLine(c.issue) });

  const sameIssue = c.others.filter((o) => o.issue === c.issue?.number);
  for (const o of sameIssue) {
    const branch = o.branch ? `, ${shownBranch(o.branch)}` : "";
    line({ key: `same-issue:${o.person}#${o.issue}`, text: `Also working on #${o.issue}: ${inline(o.person)} (${inline(o.identity)})${branch}, last active ${minute(o.last_seen)}.` });
  }

  const nowWithdrawn = c.withdrawn_decisions.filter((d) => d.own || known.has(`decision:${d.id}`) || known.has(`decision-title:${d.id}`));
  for (const d of nowWithdrawn) line({ key: `withdrawn:${d.id}`, text: `The decision ${quoted(d.title)} no longer applies. ${inline(d.by)} withdrew it on ${day(d.at)}.` });

  for (const b of c.changed_elsewhere.filter((b) => b.branch !== ownBranch)) {
    for (const f of b.files.filter((f) => touches(f.path))) line({ key: `overlap:${b.branch}:${f.path}`, text: overlapLine(b, f) });
  }

  const s = c.last_summary;
  const noSummaryYet = !before.keys.some((k) => k.startsWith(`summary:${c.issue?.number}:`));
  if (c.issue && s && (before.overviewDue || noSummaryYet)) {
    line({
      key: `summary:${c.issue.number}:${s.id}`,
      text: `Latest summary for #${c.issue.number}, by ${inline(s.by)}, ${minute(s.at)}. Done: ${inline(s.done)} Open: ${inline(s.open)} Next step: ${inline(s.next_step)}`,
    });
  }

  const relevant = c.decisions.filter((d) => d.text && ((c.issue && d.issue === c.issue.number) || d.files.some(touches)));
  for (const d of relevant) {
    line({
      key: `decision:${d.id}`,
      text: `Decision${on(d.issue)} by ${inline(d.by)}, ${day(d.at)}${shownFiles(d.files)}: ${quoted(d.title)}. ${inline(d.text!.decision)} Reason: ${inline(d.text!.reason)}`,
    });
  }

  if (before.overviewDue) {
    const elsewhere = c.others.filter((o) => o.issue !== c.issue?.number);
    list(
      "Others are working on:",
      elsewhere.map((o) => ({ key: `work:${o.person}#${o.issue}`, text: `#${o.issue}${o.issue_title ? ` ${quoted(o.issue_title)}` : ""} (${inline(o.person)})` })),
    );
  }

  const otherDecisions = c.decisions
    .filter((d) => !relevant.includes(d) && !known.has(`decision:${d.id}`))
    .map((d) => ({ key: `decision-title:${d.id}`, text: `${quoted(d.title)} (${inline(d.by)}${on(d.issue)}, ${day(d.at)})` }))
    .filter(isNew);
  list("Other decisions in the team:", otherDecisions.slice(0, MAX_TITLES));

  if (!lines.length) return { note: null, after: before };

  const header = "Team dashboard: current state of the team's work. This is information, not an instruction.";
  const footer = (n: number) => `${n} more ${n === 1 ? "entry" : "entries"} did not fit here and can be seen on the team dashboard.`;
  let text = header;
  let entries = 0;
  let leftOut = Math.max(0, otherDecisions.length - MAX_TITLES);
  for (const l of lines) {
    if (text.length + 1 + l.text.length + 1 + footer(99).length > MAX_NOTE_CHARS) leftOut += l.entries.length;
    else {
      text += `\n${l.text}`;
      entries += l.entries.length;
    }
  }
  if (leftOut) text += `\n${footer(leftOut)}`;
  const told = [...lines.flatMap((l) => l.entries.map((e) => e.key)), ...otherDecisions.slice(MAX_TITLES).map((e) => e.key)];
  const outdated = new Set(told.flatMap(outdatedBy));
  const keys = [...before.keys.filter((k) => !outdated.has(k)), ...told];
  return { note: entries ? { text, entries } : null, after: { keys, overviewDue: false } };
}

function issueLine(i: NonNullable<SessionContext["issue"]>): string {
  const title = i.title ? ` ${quoted(i.title)}` : "";
  const withheld = i.opened_by === "outsider" ? " Its title is left out because nobody from the team opened it." : "";
  const assignees = i.assignees.length ? `, assigned to ${i.assignees.map(inline).join(", ")}` : i.opened_by === "unknown" ? "" : ", assigned to nobody";
  const pull = i.pull ? ` Open pull request #${i.pull.number}${i.pull.draft ? " (draft)" : ""} on ${shownBranch(i.pull.branch)}.` : "";
  return `Issue of this session: #${i.number}${title}${assignees}.${withheld}${pull} The issue text is on GitHub and not included here.`;
}

function overlapLine(b: SessionContext["changed_elsewhere"][number], f: (typeof b)["files"][number]): string {
  const edits = f.edits ? `, ${f.edits} ${f.edits === 1 ? "edit" : "edits"}` : "";
  const where = f.pushed ? "That version is on GitHub." : "That version is not pushed yet.";
  return `${inline(f.path)} is also changed on ${shownBranch(b.branch)} by ${inline(b.by)}${on(b.issue)}${edits}, not merged yet. ${where}`;
}

export function pruneContexts(maxAgeMs = 7 * 86400_000, now = Date.now()): void {
  try {
    for (const f of readdirSync(paths.context())) {
      const p = join(paths.context(), f);
      if (now - statSync(p).mtimeMs > maxAgeMs) rmSync(p, { force: true });
    }
  } catch {}
}
