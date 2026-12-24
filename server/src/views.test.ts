import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION, type ClientEvent } from "@amp/shared";
import { addPerson, createIdentity } from "./auth.ts";
import { createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { issueEvents, pullEvents, pushEvent, type Mapped } from "./github/map.ts";
import { assignIssueManually } from "./rules/issue-mapping.ts";
import { ISSUE_SCOPE, closedIssues, issueDetail, openIssues, sessionDetail } from "./views.ts";

const NOW = new Date("2026-12-12T12:00:00.000Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const DAY = 24 * 60;
const project = "github.com/team/repo";

function setup() {
  const db = openDb(":memory:");
  addPerson(db, "katrin", "Katrin");
  addPerson(db, "kevin", "Kevin");
  const katrin = createIdentity(db, "katrin", "katrin-main").identity;
  const kevin = createIdentity(db, "kevin", "kevin-main").identity;
  const app = createApp({ db, now: () => NOW });
  const ctx = { db, project, now: NOW };
  const gh = (m: Mapped[]) => m.forEach((x) => app.ingest(app.ctx, null, [x.event], x.person));
  return {
    db,
    katrin,
    kevin,
    send: (id: typeof katrin, ...events: ClientEvent[]) => app.ingest(app.ctx, id, events),
    issue: (number: number, title: string, minAgo: number, over: object = {}) => gh(issueEvents(ctx, { number, title, state: "open", assignees: [], updated_at: ago(minAgo), ...over })),
    pull: (number: number, body: string, minAgo: number, over: object = {}) =>
      gh(pullEvents(ctx, { number, title: `PR ${number}`, body, state: "open", html_url: `https://github.com/team/repo/pull/${number}`, head: { ref: `b${number}` }, user: { login: "kevin" }, created_at: ago(minAgo), updated_at: ago(minAgo), ...over })),
    push: (branch: string, minAgo: number) => gh(pushEvent(ctx, { ref: `refs/heads/${branch}`, after: "a".repeat(40), commits: [{}], sender: { login: "kevin" }, head_commit: { timestamp: ago(minAgo) } })),
  };
}

const ev = (sid: string, minAgo: number, type: ClientEvent["type"], payload: object, issue: number | null = null): ClientEvent =>
  ({ schema_version: SCHEMA_VERSION, id: crypto.randomUUID(), ts: ago(minAgo), session_id: sid, project, issue, provider: "claude-code", type, payload }) as ClientEvent;
const edit = (sid: string, minAgo: number, target: string, issue: number | null = null) => ev(sid, minAgo, "tool.succeeded", { tool: "Edit", tool_use_id: crypto.randomUUID(), target }, issue);
const fail = (sid: string, minAgo: number, sig = "bash:x", over: object = {}) =>
  ev(sid, minAgo, "tool.failed", { tool: "Bash", tool_use_id: crypto.randomUUID(), target: "bun test", error: "Exit code 1\nboom", error_signature: sig, detected_by: "hook", ...over });
const start = (sid: string, minAgo: number, branch: string) => ev(sid, minAgo, "session.started", { source: "startup", branch });
const summary = (sid: string, minAgo: number, issue: number | null = null) => ev(sid, minAgo, "summary.published", { done: "d", open: "o", next_step: "n" }, issue);

const decision = (sid: string, minAgo: number, title: string, issue: number | null = null) => ev(sid, minAgo, "decision.published", { title, decision: "d", reason: "r" }, issue);

describe("decisions (K4, #46)", () => {
  test("issue and session show their own decisions, newest first, even when the timeline is full", () => {
    const s = setup();
    s.issue(42, "Login", 5 * DAY);
    s.issue(57, "Search", 5 * DAY);
    s.send(s.katrin, start("a", 600, "42-login"), decision("a", 590, "first", 42), decision("a", 580, "second", 42));
    s.send(s.kevin, start("b", 500, "57-search"), decision("b", 490, "other", 57));
    s.send(s.katrin, ...Array.from({ length: 210 }, (_, i) => summary("a", 400 - i, 42)));
    const issue = issueDetail(s.db, 42, false, NOW)!;
    expect(issue.truncated).toBe(true);
    expect(issue.events.some((e) => e.type === "decision.published")).toBe(false);
    expect(issue.decisions.map((e) => [e.payload.title, e.identity])).toEqual([["second", "katrin-main"], ["first", "katrin-main"]]);
    expect(sessionDetail(s.db, "b", false, NOW)!.decisions.map((e) => e.payload.title)).toEqual(["other"]);
  });

  test("a corrected session takes its decisions to the right issue (E13)", () => {
    const s = setup();
    s.issue(42, "Login", 5 * DAY);
    s.issue(57, "Search", 5 * DAY);
    s.send(s.katrin, start("a", 60, "42-login"), decision("a", 50, "moved", 42));
    assignIssueManually(s.db, "a", 57);
    expect(issueDetail(s.db, 42, false, NOW)!.decisions).toEqual([]);
    expect(issueDetail(s.db, 57, false, NOW)!.decisions).toHaveLength(1);
  });
});

describe("open issues (#33)", () => {
  test("who works on it, open PR, last push and last activity; closed issues are left out", () => {
    const s = setup();
    s.issue(42, "Login", 5 * DAY, { assignees: [{ login: "katrin" }] });
    s.issue(57, "Search", 4 * DAY);
    s.issue(60, "Checkout", 5 * DAY);
    s.issue(61, "Done", 10, { state: "closed", closed_at: ago(10) });
    s.send(s.katrin, start("a", 30, "42-login"), edit("a", 5, "a.ts", 42));
    s.push("60-checkout", 120);
    s.pull(70, "Closes #60", 90, { draft: true });
    const rows = new Map(openIssues(s.db, NOW).map((r) => [r.number, r]));
    expect([...rows.keys()].sort()).toEqual([42, 57, 60]);
    expect(rows.get(42)).toMatchObject({ assignees: ["katrin"], last_activity: ago(5), pull: null, agents: [{ identity: "katrin-main", name: "Katrin", status: "running" }] });
    expect(rows.get(57)).toMatchObject({ last_activity: ago(4 * DAY), pushed_at: null, agents: [], pull: null });
    expect(rows.get(60)).toMatchObject({ last_activity: ago(90), pushed_at: ago(120), pull: { number: 70, state: "open", draft: true } });
  });

  test("an older event that arrives late does not hide newer activity", () => {
    const s = setup();
    s.issue(42, "Login", 5 * DAY);
    s.push("42-login", 10);
    s.push("42-login-old", 300);
    expect(openIssues(s.db, NOW)[0]).toMatchObject({ last_activity: ago(10) });
  });

  test("a PR closed without merging is no open PR; ended or silent sessions are not active", () => {
    const s = setup();
    s.issue(42, "Login", 10 * DAY);
    s.pull(70, "Closes #42", 9 * DAY, { state: "closed" });
    s.send(s.katrin, start("ended", 300, "42-login"), ev("ended", 299, "session.ended", { reason: "other" }));
    s.send(s.kevin, start("silent", 200, "42-login"));
    expect(openIssues(s.db, NOW)[0]).toMatchObject({ pull: null, agents: [], last_activity: ago(200) });
  });
});

describe("recently closed issues (#33)", () => {
  test("last 14 days by closing time, newest first, with the merged PR", () => {
    const s = setup();
    const closed = (number: number, min: number, over: object = {}) => s.issue(number, `T${number}`, min, { state: "closed", closed_at: ago(min), ...over });
    closed(1, 13 * DAY, { assignees: [{ login: "kevin" }] });
    closed(2, 60);
    closed(3, 15 * DAY);
    closed(4, 20 * DAY, { updated_at: ago(5) }); // closed long ago, commented just now
    s.issue(5, "Open", 60);
    s.pull(70, "Closes #2", 90, { state: "closed", merged_at: ago(60), updated_at: ago(60) });
    s.pull(71, "Closes #1", 13 * DAY, { state: "closed" }); // not merged
    expect(closedIssues(s.db, NOW)).toMatchObject([
      { number: 2, closed_at: ago(60), assignees: [], pull: { number: 70, state: "merged" } },
      { number: 1, closed_at: ago(13 * DAY), assignees: ["kevin"], pull: null },
    ]);
  });

  test("a reopened issue is open again; closed twice counts once with the later time", () => {
    const s = setup();
    s.issue(1, "A", 300, { state: "closed", closed_at: ago(300) });
    s.issue(1, "A", 200);
    expect(closedIssues(s.db, NOW)).toEqual([]);
    s.issue(1, "A", 100, { state: "closed", closed_at: ago(100) });
    expect(closedIssues(s.db, NOW)).toMatchObject([{ number: 1, closed_at: ago(100) }]);
    expect(openIssues(s.db, NOW)).toEqual([]);
  });
});

describe("issue detail (#33)", () => {
  test("history without single tool calls, files counted, tools on request", () => {
    const s = setup();
    s.issue(42, "Login", 3 * DAY, { assignees: [{ login: "katrin" }] });
    // the session starts without an issue number; the start still belongs to the issue's history
    s.send(s.katrin, start("a", 60, "main"), edit("a", 50, "a.ts", 42), edit("a", 49, "a.ts", 42), edit("a", 48, "b.ts", 42), edit("a", 47, "(outside repo)", 42), fail("a", 46), summary("a", 40, 42), ev("a", 39, "session.idle", { summary_requested: false }));
    const d = issueDetail(s.db, 42, false, NOW)!;
    expect(d.issue).toMatchObject({ title: "Login", state: "open", assignees: ["katrin"] });
    expect(d.events.map((e) => e.type)).toEqual(["summary.published", "session.started", "issue.assigned"]);
    expect(d).toMatchObject({ calls: 5, failures: 1, files: [{ path: "a.ts", edits: 2 }, { path: "b.ts", edits: 1 }], last_activity: ago(39), truncated: false });
    expect(d.sessions).toMatchObject([{ session_id: "a", status: "idle", issue_source: "prompt" }]);
    expect(issueDetail(s.db, 42, true, NOW)!.events).toHaveLength(9);
  });

  test("a manual correction moves the whole session to the other issue (E13)", () => {
    const s = setup();
    s.issue(42, "Login", DAY);
    s.issue(51, "Cart", DAY);
    s.send(s.katrin, start("a", 60, "42-login"), edit("a", 50, "a.ts", 42), summary("a", 40, 42));
    assignIssueManually(s.db, "a", 51);
    s.send(s.katrin, summary("a", 5, 42)); // the connector still sends the old number
    expect(issueDetail(s.db, 42, true, NOW)).toMatchObject({ events: [], sessions: [], calls: 0, last_activity: ago(DAY) });
    expect(issueDetail(s.db, 51, false, NOW)!.events.map((e) => e.type)).toEqual(["summary.published", "summary.published", "session.started"]);
    const rows = new Map(openIssues(s.db, NOW).map((r) => [r.number, r]));
    expect(rows.get(42)!.last_activity).toBe(ago(DAY));
    expect(rows.get(51)!.last_activity).toBe(ago(5));
  });

  test("a session that moved on keeps its earlier events on the first issue", () => {
    const s = setup();
    s.issue(42, "Login", DAY);
    s.issue(51, "Cart", DAY);
    s.send(s.katrin, start("a", 60, "main"), summary("a", 40, 42), summary("a", 5, 51));
    expect(issueDetail(s.db, 42, false, NOW)).toMatchObject({ sessions: [], events: [{ type: "summary.published" }], last_activity: ago(40) });
    expect(issueDetail(s.db, 51, false, NOW)!.events.map((e) => e.ts)).toEqual([ago(5), ago(60)]);
  });

  test("one issue is found through indexes, never by walking all events", () => {
    const steps = setup().db.query(`EXPLAIN QUERY PLAN ${ISSUE_SCOPE} SELECT * FROM scope`).all({ n: 42, project }) as { detail: string }[];
    const plan = steps.map((s) => s.detail);
    expect(plan).toContainEqual(expect.stringMatching(/^SEARCH e USING COVERING INDEX events_session/));
    expect(plan.filter((d) => /^SCAN (e|events)\b/.test(d))).toEqual([]);
  });

  test("a PR that closes several issues shows up in each of them", () => {
    const s = setup();
    s.issue(11, "One", DAY);
    s.issue(12, "Two", DAY);
    s.pull(28, "Closes #11\nCloses #12", 60);
    s.pull(28, "Closes #11\nCloses #12", 60, { state: "closed", merged_at: ago(30), updated_at: ago(30) });
    for (const n of [11, 12]) {
      const d = issueDetail(s.db, n, false, NOW)!;
      expect(d.pulls).toMatchObject([{ number: 28, state: "merged" }]);
      expect(d.events.map((e) => e.type)).toEqual(["pr.merged", "pr.opened"]);
    }
  });

  test("number without a GitHub issue: activity is shown; nothing at all is unknown", () => {
    const s = setup();
    s.send(s.katrin, summary("a", 10, 35));
    expect(issueDetail(s.db, 35, false, NOW)).toMatchObject({ issue: null, sessions: [{ session_id: "a" }] });
    expect(issueDetail(s.db, 999, false, NOW)).toBeNull();
  });
});

describe("agent detail (#33)", () => {
  test("alert with the failures behind it, until the next summary", () => {
    const s = setup();
    s.issue(51, "Cart", DAY);
    s.send(s.kevin, start("k", 60, "51-cart"), summary("k", 50, 51), edit("k", 20, "cart.ts", 51), fail("k", 30, "other"), fail("k", 9), fail("k", 8, "bash:x", { is_interrupt: true }), fail("k", 6), fail("k", 3));
    const d = sessionDetail(s.db, "k", false, NOW)!;
    expect(d.session).toMatchObject({ identity: "kevin-main", person: "kevin", name: "Kevin", issue: 51, issue_source: "branch", branch: "51-cart", status: "needs_help", since: ago(60) });
    expect(d.issue_title).toBe("Cart");
    expect(d.alert!.event.payload).toMatchObject({ rule: "same_error", count: 3 });
    expect(d.alert!.failures.map((f) => f.ts)).toEqual([ago(9), ago(6), ago(3)]);
    expect(d.summaries).toHaveLength(1);
    expect(d).toMatchObject({ calls: 6, failures: 5, files: [{ path: "cart.ts", edits: 1 }] });
    expect(d.events.some((e) => e.type === "tool.succeeded")).toBe(false);
    expect(sessionDetail(s.db, "k", true, NOW)!.events.some((e) => e.type === "tool.succeeded")).toBe(true);

    s.send(s.kevin, summary("k", 1, 51));
    expect(sessionDetail(s.db, "k", false, NOW)).toMatchObject({ alert: null, session: { status: "running" } });
  });

  test("ended sessions stay readable, unknown ones do not exist; long logs are cut and say so", () => {
    const s = setup();
    s.send(s.katrin, start("a", 90, "main"), ...Array.from({ length: 90 }, (_, i) => edit("a", 80, `f${i}.ts`)));
    s.send(s.katrin, ...Array.from({ length: 120 }, (_, i) => edit("a", 70, `g${i}.ts`)), ev("a", 60, "session.ended", { reason: "other" }));
    const d = sessionDetail(s.db, "a", true, NOW)!;
    expect(d.session.status).toBe("inactive");
    expect(d.events).toHaveLength(200);
    expect(d).toMatchObject({ truncated: true, calls: 210 });
    expect(d.files).toHaveLength(50);
    expect(sessionDetail(s.db, "nope", false, NOW)).toBeNull();
  });
});
