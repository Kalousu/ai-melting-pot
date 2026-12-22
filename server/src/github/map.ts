// GitHub payloads (webhook or REST polling) → events. Same stable ids from both paths,
// so a webhook and a later poll of the same fact dedup in the event store (E15).
import type { Database } from "bun:sqlite";
import {
  SCHEMA_VERSION,
  issueFromBranch,
  issueRefsFromPrText,
  normalizeRemoteUrl,
  sanitizeText,
  type DraftEvent,
  type EventType,
  type Payload,
} from "@amp/shared";

/** Deterministic UUID (v8 layout) from a string. */
export function stableUuid(key: string): string {
  const h = new Bun.CryptoHasher("sha256").update(key).digest("hex");
  const v = (parseInt(h[16]!, 16) & 0x3) | 0x8;
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-8${h.slice(13, 16)}-${v.toString(16)}${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

export type GhUser = { login?: string } | null | undefined;
export type GhIssue = {
  number: number;
  title: string;
  state: string;
  assignees?: GhUser[];
  updated_at: string;
  closed_at?: string | null;
  pull_request?: unknown;
};
export type GhPull = {
  number: number;
  title: string;
  body?: string | null;
  state: string;
  draft?: boolean;
  merged_at?: string | null;
  html_url: string;
  head: { ref: string };
  user?: GhUser;
  updated_at: string;
  created_at: string;
};

export type GhContext = { db: Database; project: string; now: Date };

/** Only logins of known team members are stored (privacy: no data about outsiders). */
export function teamLogin(db: Database, user: GhUser): string | null {
  const login = user?.login;
  if (!login || !/^[A-Za-z0-9-]{1,39}$/.test(login)) return null;
  const r = db.query("SELECT github_login FROM persons WHERE github_login = ?").get(login) as { github_login: string } | null;
  return r?.github_login ?? null;
}

export function projectOf(repoHtmlUrl: string | undefined): string | null {
  return repoHtmlUrl ? normalizeRemoteUrl(repoHtmlUrl) : null;
}

function draft<T extends EventType>(ctx: GhContext, key: string, type: T, payload: Payload<T>, issue: number | null, ts: string): DraftEvent {
  return {
    schema_version: SCHEMA_VERSION,
    id: stableUuid(`${ctx.project}|${key}`),
    ts,
    session_id: null,
    project: ctx.project,
    issue,
    provider: null,
    type,
    payload,
  } as DraftEvent;
}

export type Mapped = { event: DraftEvent; person: string | null };

const branchOk = (b: string) => b.length > 0 && b.length <= 200;

export function linkedIssues(pr: Pick<GhPull, "title" | "body" | "head">): number[] {
  const refs = issueRefsFromPrText(`${pr.title}\n${pr.body ?? ""}`);
  const fromBranch = issueFromBranch(pr.head.ref);
  return [...new Set([...refs, ...(fromBranch ? [fromBranch] : [])])].slice(0, 20);
}

export function upsertIssue(ctx: GhContext, i: GhIssue): void {
  if (i.pull_request) return;
  const assignees = (i.assignees ?? []).map((u) => teamLogin(ctx.db, u)).filter((x): x is string => !!x);
  ctx.db
    .query(
      `INSERT INTO issues (project, number, title, state, assignees, updated_at) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(project, number) DO UPDATE SET title = excluded.title, state = excluded.state,
         assignees = excluded.assignees, updated_at = excluded.updated_at
       WHERE excluded.updated_at >= issues.updated_at`,
    )
    .run(ctx.project, i.number, sanitizeText(i.title, 200), i.state === "closed" ? "closed" : "open", JSON.stringify(assignees), i.updated_at);
}

export function issueEvents(ctx: GhContext, i: GhIssue): Mapped[] {
  if (i.pull_request) return [];
  upsertIssue(ctx, i);
  const out: Mapped[] = [];
  const assignees = (i.assignees ?? []).map((u) => teamLogin(ctx.db, u)).filter((x): x is string => !!x).sort();
  if (assignees.length && i.state !== "closed") {
    out.push({
      event: draft(ctx, `issue.assigned|${i.number}|${assignees.join(",")}`, "issue.assigned", { number: i.number, title: sanitizeText(i.title, 200), assignees }, i.number, i.updated_at),
      person: assignees[0]!,
    });
  }
  if (i.state === "closed" && i.closed_at) {
    out.push({ event: draft(ctx, `issue.closed|${i.number}|${i.closed_at}`, "issue.closed", { number: i.number }, i.number, i.closed_at), person: null });
  }
  return out;
}

/** Current PR state for the issue view (#33); like `issues`, older data never overwrites newer. */
function upsertPull(ctx: GhContext, pr: GhPull, linked: number[]): void {
  const state = pr.merged_at ? "merged" : pr.state === "closed" ? "closed" : "open";
  ctx.db
    .query(
      `INSERT INTO pulls (project, number, title, branch, state, draft, linked_issues, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(project, number) DO UPDATE SET title = excluded.title, branch = excluded.branch, state = excluded.state,
         draft = excluded.draft, linked_issues = excluded.linked_issues, updated_at = excluded.updated_at
       WHERE excluded.updated_at >= pulls.updated_at`,
    )
    .run(ctx.project, pr.number, sanitizeText(pr.title, 200), sanitizeText(pr.head.ref, 200), state, pr.draft ? 1 : 0, JSON.stringify(linked), pr.updated_at);
}

export function pullEvents(ctx: GhContext, pr: GhPull): Mapped[] {
  if (!branchOk(pr.head.ref)) return [];
  const login = teamLogin(ctx.db, pr.user);
  const linked = linkedIssues(pr);
  upsertPull(ctx, pr, linked);
  const issue = linked[0] ?? null;
  const branch = sanitizeText(pr.head.ref, 200);
  const out: Mapped[] = [
    {
      event: draft(
        ctx,
        `pr.opened|${pr.number}`,
        "pr.opened",
        { number: pr.number, title: sanitizeText(pr.title, 200), branch, ...(login ? { login } : {}), url: pr.html_url.slice(0, 300), linked_issues: linked },
        issue,
        pr.created_at,
      ),
      person: login,
    },
  ];
  if (pr.merged_at) {
    out.push({
      event: draft(ctx, `pr.merged|${pr.number}`, "pr.merged", { number: pr.number, branch, ...(login ? { login } : {}), linked_issues: linked }, issue, pr.merged_at),
      person: login,
    });
  }
  return out;
}

export function pushEvent(ctx: GhContext, p: { ref?: string; after?: string; deleted?: boolean; commits?: unknown[]; sender?: GhUser; head_commit?: { timestamp?: string } | null }): Mapped[] {
  if (!p.ref?.startsWith("refs/heads/") || p.deleted || !p.after || /^0+$/.test(p.after)) return [];
  const branch = p.ref.slice("refs/heads/".length);
  if (!branchOk(branch) || !/^[0-9a-f]{40}$/.test(p.after)) return [];
  const login = teamLogin(ctx.db, p.sender);
  return [
    {
      event: draft(
        ctx,
        `git.pushed|${p.after}|${branch}`,
        "git.pushed",
        { branch: sanitizeText(branch, 200), ...(login ? { login } : {}), commits: Array.isArray(p.commits) ? p.commits.length : 0, head_sha: p.after },
        issueFromBranch(branch),
        p.head_commit?.timestamp ? new Date(p.head_commit.timestamp).toISOString() : ctx.now.toISOString(),
      ),
      person: login,
    },
  ];
}

export function branchCreatedEvent(ctx: GhContext, p: { ref?: string; ref_type?: string; sender?: GhUser }, deliveryId: string): Mapped[] {
  if (p.ref_type !== "branch" || !p.ref || !branchOk(p.ref)) return [];
  const login = teamLogin(ctx.db, p.sender);
  return [
    {
      event: draft(ctx, `git.branch_created|${p.ref}|${deliveryId}`, "git.branch_created", { branch: sanitizeText(p.ref, 200), ...(login ? { login } : {}) }, issueFromBranch(p.ref), ctx.now.toISOString()),
      person: login,
    },
  ];
}
