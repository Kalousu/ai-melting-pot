import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION, type ClientEvent } from "@amp/shared";
import { addPerson } from "../auth.ts";
import { createApp } from "../app.ts";
import { openDb } from "../db.ts";
import { appendEvents } from "../store.ts";
import { assignIssueManually } from "../rules/issue-mapping.ts";
import { linkedIssues, stableUuid } from "./map.ts";
import { pollOnce } from "./poll.ts";
import { githubWebhookRoute, verifySignature } from "./webhook.ts";

const SECRET = "test-webhook-secret";
const REPO = "team/repo";
const repository = { html_url: "https://github.com/team/repo" };

function setup() {
  const db = openDb(":memory:");
  addPerson(db, "katrin", "Katrin");
  addPerson(db, "kevin", "Kevin");
  const app = createApp({ db, now: () => new Date("2026-12-12T10:00:00Z") });
  app.use(githubWebhookRoute(app, { secret: SECRET, repo: REPO }));
  return { db, app };
}

const sign = (body: string, secret = SECRET) => "sha256=" + new Bun.CryptoHasher("sha256", secret).update(body).digest("hex");

async function hook(app: ReturnType<typeof setup>["app"], event: string, payload: object, opts: { secret?: string; delivery?: string } = {}) {
  const body = JSON.stringify(payload);
  return (await app.fetch(
    new Request("http://relay/webhooks/github", {
      method: "POST",
      headers: { "x-github-event": event, "x-github-delivery": opts.delivery ?? crypto.randomUUID(), "x-hub-signature-256": sign(body, opts.secret) },
      body,
    }),
  ))!;
}

const types = (db: ReturnType<typeof setup>["db"]) => (db.query("SELECT type FROM events ORDER BY seq").all() as { type: string }[]).map((r) => r.type);

const pr = (over: object = {}) => ({
  number: 7,
  title: "Login page",
  body: "Closes #42",
  state: "open",
  merged_at: null,
  html_url: "https://github.com/team/repo/pull/7",
  head: { ref: "login-page" },
  user: { login: "katrin" },
  created_at: "2026-12-12T09:00:00Z",
  updated_at: "2026-12-12T09:00:00Z",
  ...over,
});

describe("webhook security", () => {
  test("signature check", () => {
    expect(verifySignature(SECRET, "abc", sign("abc"))).toBe(true);
    expect(verifySignature(SECRET, "abc", sign("abd"))).toBe(false);
    expect(verifySignature(SECRET, "abc", null)).toBe(false);
    expect(verifySignature(SECRET, "abc", "sha256=short")).toBe(false);
  });

  test("bad signature is refused, other repos are ignored", async () => {
    const { app, db } = setup();
    expect((await hook(app, "push", { repository }, { secret: "wrong" })).status).toBe(401);
    expect((await hook(app, "issues", { repository: { html_url: "https://github.com/evil/repo" }, issue: { number: 1, title: "x", state: "open", updated_at: "2026-12-12T09:00:00Z" } })).status).toBe(202);
    expect(types(db)).toEqual([]);
  });
});

describe("webhook mapping (E15)", () => {
  test("push → git.pushed with issue from branch; deleted branches ignored", async () => {
    const { app, db } = setup();
    const sha = "a".repeat(40);
    await hook(app, "push", { repository, ref: "refs/heads/42-login", after: sha, commits: [{}, {}], sender: { login: "kevin" } });
    await hook(app, "push", { repository, ref: "refs/heads/old", after: "0".repeat(40), deleted: true, sender: { login: "kevin" } });
    const e = db.query("SELECT type, issue, person, identity, body FROM events").all() as { type: string; issue: number; person: string; identity: null; body: string }[];
    expect(e).toHaveLength(1);
    expect(e[0]!.issue).toBe(42);
    expect(e[0]!.person).toBe("kevin");
    expect(e[0]!.identity).toBeNull();
    expect(JSON.parse(e[0]!.body).payload).toEqual({ branch: "42-login", login: "kevin", commits: 2, head_sha: sha });
  });

  test("outsiders' logins are not stored", async () => {
    const { app, db } = setup();
    await hook(app, "push", { repository, ref: "refs/heads/x", after: "b".repeat(40), commits: [], sender: { login: "stranger" } });
    const e = db.query("SELECT person, body FROM events").get() as { person: string | null; body: string };
    expect(e.person).toBeNull();
    expect(e.body).not.toContain("stranger");
  });

  test("redelivery and webhook+poll of the same fact are stored once", async () => {
    const { app, db } = setup();
    await hook(app, "pull_request", { repository, action: "opened", pull_request: pr() });
    await hook(app, "pull_request", { repository, action: "edited", pull_request: pr() });
    expect(types(db)).toEqual(["pr.opened"]);
    await hook(app, "pull_request", { repository, action: "closed", pull_request: pr({ state: "closed", merged_at: "2026-12-12T09:30:00Z" }) });
    expect(types(db)).toEqual(["pr.opened", "pr.merged"]);
  });

  test("pulls: current state is kept, a PR closed without merging is not open (#33)", async () => {
    const { app, db } = setup();
    const row = () => db.query("SELECT number, state, draft, linked_issues FROM pulls").all();
    await hook(app, "pull_request", { repository, action: "opened", pull_request: pr({ draft: true }) });
    expect(row()).toEqual([{ number: 7, state: "open", draft: 1, linked_issues: "[42]" }]);
    await hook(app, "pull_request", { repository, action: "closed", pull_request: pr({ state: "closed", updated_at: "2026-12-12T09:20:00Z" }) });
    expect(row()).toEqual([{ number: 7, state: "closed", draft: 0, linked_issues: "[42]" }]);
    // a late, older delivery does not reopen it
    await hook(app, "pull_request", { repository, action: "edited", pull_request: pr() });
    expect(row()).toEqual([{ number: 7, state: "closed", draft: 0, linked_issues: "[42]" }]);
    await hook(app, "pull_request", { repository, action: "closed", pull_request: pr({ state: "closed", merged_at: "2026-12-12T09:30:00Z", updated_at: "2026-12-12T09:30:00Z" }) });
    expect(row()).toEqual([{ number: 7, state: "merged", draft: 0, linked_issues: "[42]" }]);
  });

  test("issues: table is kept current, assignment and close become events", async () => {
    const { app, db } = setup();
    const issue = { number: 42, title: "Login", state: "open", assignees: [{ login: "katrin" }, { login: "stranger" }], updated_at: "2026-12-12T09:00:00Z" };
    await hook(app, "issues", { repository, action: "assigned", issue });
    await hook(app, "issues", { repository, action: "closed", issue: { ...issue, state: "closed", closed_at: "2026-12-12T09:50:00Z", updated_at: "2026-12-12T09:50:00Z" } });
    expect(types(db)).toEqual(["issue.assigned", "issue.closed"]);
    expect(db.query("SELECT number, title, state, assignees FROM issues").get()).toEqual({ number: 42, title: "Login", state: "closed", assignees: '["katrin"]' });
  });
});

describe("issue mapping via PR (E13)", () => {
  test("session on the PR branch without issue gets the linked issue; others untouched", async () => {
    const { app, db } = setup();
    const identity = { id: 1, name: "katrin-frontend", person_id: 1, person: "katrin" };
    db.run("INSERT INTO identities (person_id, name, token_hash) VALUES (1, 'katrin-frontend', 'x')");
    const start = (sid: string, branch: string): ClientEvent => ({
      schema_version: SCHEMA_VERSION, id: crypto.randomUUID(), ts: "2026-12-12T08:00:00.000Z", session_id: sid,
      project: "github.com/team/repo", issue: null, provider: "claude-code", type: "session.started", payload: { source: "startup", branch },
    });
    appendEvents(db, identity, [start("s1", "login-page"), start("s2", "17-other")]);
    await hook(app, "pull_request", { repository, action: "opened", pull_request: pr() });
    const rows = db.query("SELECT session_id, issue, issue_source FROM sessions ORDER BY session_id").all();
    expect(rows).toEqual([
      { session_id: "s1", issue: 42, issue_source: "pr" },
      { session_id: "s2", issue: 17, issue_source: "branch" },
    ]);
    expect(assignIssueManually(db, "s2", 5)).toBe(true);
    expect(db.query("SELECT issue, issue_source FROM sessions WHERE session_id = 's2'").get()).toEqual({ issue: 5, issue_source: "manual" });
  });

  test("linked issues from title, body and branch", () => {
    expect(linkedIssues({ title: "Fix #3", body: "Resolves #9, see #5", head: { ref: "12-x" } })).toEqual([3, 9, 5, 12]);
  });
});

describe("polling (E15)", () => {
  test("polls issues and PRs with a read-only token, advances the watermark, dedups with webhooks", async () => {
    const { app, db } = setup();
    await hook(app, "pull_request", { repository, action: "opened", pull_request: pr() });
    const calls: string[] = [];
    const fakeFetch = async (url: string, init?: RequestInit) => {
      calls.push(url);
      expect((init?.headers as Record<string, string>).authorization).toBe("Bearer ro-token");
      if (url.includes("/issues?")) return Response.json([{ number: 42, title: "Login", state: "open", assignees: [{ login: "kevin" }], updated_at: "2026-12-12T09:10:00Z" }, { number: 7, title: "PR", state: "open", pull_request: {}, updated_at: "2026-12-12T09:10:00Z" }]);
      if (url.includes("/pulls?")) return Response.json([pr()]);
      return new Response("nope", { status: 404 });
    };
    const r = await pollOnce(app, { token: "ro-token", repo: REPO, fetch: fakeFetch });
    expect(r).toEqual({ issues: 2, pulls: 1, stored: 1 }); // pr.opened already known from the webhook
    expect(types(db)).toEqual(["pr.opened", "issue.assigned"]);
    await pollOnce(app, { token: "ro-token", repo: REPO, fetch: fakeFetch });
    expect(calls.at(-2)).toContain("since=2026-12-12T09%3A59%3A00.000Z");
    expect(types(db)).toEqual(["pr.opened", "issue.assigned"]);
  });

  test("stable ids", () => {
    expect(stableUuid("a")).toBe(stableUuid("a"));
    expect(stableUuid("a")).not.toBe(stableUuid("b"));
    expect(stableUuid("a")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-8[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});
