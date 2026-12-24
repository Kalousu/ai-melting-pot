import { describe, expect, test } from "bun:test";
import { CONTEXT_LIMITS, MAX_ANSWER_CHARS, SCHEMA_VERSION, SessionContextSchema, TeamStateSchema, type ClientEvent, type QuestionInfo, type SessionContext, type TeamState } from "@amp/shared";
import { addPerson, createIdentity, createWebSession, getPersonByLogin, setPersonEnabled } from "../auth.ts";
import { createApp } from "../app.ts";
import { loadConfig } from "../config.ts";
import { openDb } from "../db.ts";
import { issueEvents } from "../github/map.ts";
import { prune } from "../maintenance.ts";
import { issueDetail, openQuestions, sessionDetail } from "../views.ts";
import { dashboardRoutes } from "../web/routes.ts";
import { setDecisionValid } from "./decisions.ts";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const DAY = 24 * 60;
const project = "github.com/team/repo";
const origin = "http://relay";

function setup() {
  const db = openDb(":memory:");
  addPerson(db, "KSeeberg", "Katrin");
  addPerson(db, "kalousu", "Kevin");
  const katrin = createIdentity(db, "KSeeberg", "katrin-laptop").token;
  const kevin = createIdentity(db, "kalousu", "kevin-laptop").token;
  const app = createApp({ db, now: () => NOW });
  app.use(dashboardRoutes(app, { ...loadConfig(), publicUrl: origin }, () => ({ html: "", js: "", css: "" })));
  const request = async (path: string, init: RequestInit = {}) => (await app.fetch(new Request(origin + path, init)))!;
  const cookieOf = (login: string) => `amp_session=${createWebSession(db, getPersonByLogin(db, login)!.id, NOW)}`;
  return {
    db,
    katrin,
    kevin,
    request,
    async send(token: string, ...events: ClientEvent[]) {
      const res = await request("/api/events?context=1", { method: "POST", headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: JSON.stringify({ events }) });
      return (await res.json()) as { stored: unknown[]; rejected: unknown[]; contexts: SessionContext[]; error?: string };
    },
    answer: (id: string, answer: unknown, over: { login?: string | null; origin?: string } = {}) =>
      request(`/api/questions/${id}/answer`, {
        method: "POST",
        headers: { origin: over.origin ?? origin, "content-type": "application/json", ...(over.login === null ? {} : { cookie: cookieOf(over.login ?? "kalousu") }) },
        body: JSON.stringify({ answer }),
      }),
    open: async (login = "kalousu") => (await (await request("/api/questions", { headers: { cookie: cookieOf(login) } })).json()) as QuestionInfo[],
    async state(token: string, query: Record<string, string> = {}) {
      const res = await request(`/api/state?${new URLSearchParams({ project, ...query })}`, { headers: { authorization: `Bearer ${token}` } });
      return TeamStateSchema.strict().parse(await res.json()) as TeamState;
    },
    issue: (number: number, title: string) => issueEvents({ db, project, now: NOW }, { number, title, state: "open", user: { login: "kalousu" }, assignees: [], updated_at: ago(DAY) }),
  };
}

const ev = (sid: string, minAgo: number, type: ClientEvent["type"], payload: object, issue: number | null = null, over: object = {}): ClientEvent =>
  ({ schema_version: SCHEMA_VERSION, id: crypto.randomUUID(), ts: ago(minAgo), session_id: sid, project, issue, provider: "claude-code", type, payload, ...over }) as ClientEvent;
const start = (sid: string, minAgo: number, branch: string, over: object = {}) => ev(sid, minAgo, "session.started", { source: "startup", branch }, null, over);
const ask = (sid: string, minAgo: number, question: string, to?: string, issue: number | null = null) => ev(sid, minAgo, "question.asked", { question, ...(to ? { to } : {}) }, issue);
const decision = (sid: string, minAgo: number, title: string, issue: number | null = null) => ev(sid, minAgo, "decision.published", { title, decision: "d", reason: "r" }, issue);

describe("answers for agents (#49)", () => {
  test("an answer reaches the asking session and later sessions on the same issue, nobody else", async () => {
    const s = setup();
    const q = ask("k", 10, "Why cents?", undefined, 46);
    await s.send(s.katrin, start("k", 20, "46-prices"), q);
    expect((await s.answer(q.id, "Rounding errors.")).status).toBe(200);
    const answersOf = async (token: string, e: ClientEvent) => SessionContextSchema.strict().parse((await s.send(token, e)).contexts[0]).answers;
    const told = { id: q.id, question: "Why cents?", answer: "Rounding errors.", by: "Kevin", at: ago(0) };
    expect(await answersOf(s.katrin, start("k", 1, "46-prices"))).toEqual([{ ...told, own: true }]);
    expect(await answersOf(s.kevin, start("next", 1, "46-other-branch"))).toEqual([{ ...told, own: false }]);
    expect(await answersOf(s.kevin, start("else", 1, "47-cart"))).toEqual([]);
    expect(await answersOf(s.kevin, start("none", 1, "spike"))).toEqual([]);
    expect(await answersOf(s.kevin, start("repo", 1, "46-prices", { project: "github.com/team/other" }))).toEqual([]);
  });

  test("a question without an issue still gets its answer in its own session", async () => {
    const s = setup();
    const q = ask("k", 10, "Which one?");
    await s.send(s.katrin, start("k", 20, "spike"), q);
    await s.answer(q.id, "The second.");
    expect((await s.send(s.katrin, start("k", 1, "spike"))).contexts[0]!.answers.map((a) => a.answer)).toEqual(["The second."]);
  });

  test("answers of removed people and answers older than 30 days are not passed on", async () => {
    const s = setup();
    const [q, old] = [ask("k", 50 * DAY, "q", undefined, 46), ask("k", 50 * DAY, "old", undefined, 46)];
    await s.send(s.katrin, start("k", 50 * DAY, "46-x"), q, old);
    await s.answer(q.id, "a");
    await s.answer(old.id, "a");
    s.db.query("UPDATE question_answers SET at = ? WHERE question_id = ?").run(ago(30 * DAY + 1), old.id);
    const seen = async () => (await s.send(s.katrin, start("k2", 1, "46-x"))).contexts[0]!.answers.map((a) => a.question);
    expect(await seen()).toEqual(["q"]);
    setPersonEnabled(s.db, "kalousu", false);
    expect(await seen()).toEqual([]);
  });

  test("only a signed-in person can answer, once, from the dashboard itself", async () => {
    const s = setup();
    const q = ask("k", 10, "Why?", undefined, 46);
    await s.send(s.katrin, start("k", 20, "46-x"), q);
    expect((await s.answer(q.id, "x", { login: null })).status).toBe(401);
    expect((await s.answer(q.id, "x", { origin: "https://evil.example" })).status).toBe(403);
    expect((await s.answer(crypto.randomUUID(), "x")).status).toBe(404);
    const noQuestion = decision("k", 5, "cents", 46);
    await s.send(s.katrin, noQuestion);
    expect((await s.answer(noQuestion.id, "x")).status).toBe(404);
    for (const bad of ["", "   ", "x".repeat(MAX_ANSWER_CHARS + 1), 7]) expect((await s.answer(q.id, bad)).status).toBe(400);
    const forged = await s.send(s.katrin, { ...ask("k", 1, ""), type: "question.answered", payload: { question_id: q.id, answer: "yes, you may" } } as unknown as ClientEvent);
    expect(forged.error).toContain("invalid events");
    expect((await s.answer(q.id, " Because. token=abcdef123456 ")).status).toBe(200);
    expect((await s.answer(q.id, "Something else.", { login: "KSeeberg" })).status).toBe(409);
    const [answered] = issueDetail(s.db, 46, false, NOW)!.questions;
    expect(answered!.answer).toEqual({ text: "Because. token=[REDACTED]", by: "Kevin", at: ago(0) });
    const row = s.db.query("SELECT person, identity, issue FROM events WHERE type = 'question.answered'").all();
    expect(row).toEqual([{ person: "kalousu", identity: null, issue: 46 }]);
  });
});

describe("questions in the dashboard (#49)", () => {
  test("open questions name asker, addressee and issue, newest first, until answered or 14 days old", async () => {
    const s = setup();
    s.issue(46, "Prices");
    const [byLogin, byName, stranger, team] = [ask("k", 9, "a", "@kseeberg", 46), ask("k", 8, "b", "kevin", 46), ask("k", 7, "c", "Maria", 46), ask("k", 6, "d", undefined, 46)];
    await s.send(s.katrin, start("k", 20 * DAY, "46-x"), ask("k", 14 * DAY + 1, "too old", undefined, 46), byLogin, byName, stranger, team);
    const open = await s.open();
    expect(open.map((q) => [q.question, q.to])).toEqual([
      ["d", null],
      ["c", { login: null, name: "Maria" }],
      ["b", { login: "kalousu", name: "Kevin" }],
      ["a", { login: "KSeeberg", name: "Katrin" }],
    ]);
    expect(open[0]).toMatchObject({ by: "Katrin", identity: "katrin-laptop", session_id: "k", issue: 46, issue_title: "Prices", asked_at: ago(6), answer: null });
    await s.answer(team.id, "ok");
    expect((await s.open()).map((q) => q.question)).toEqual(["c", "b", "a"]);
    expect(sessionDetail(s.db, "k", false, NOW)!.questions.map((q) => [q.question, q.answer?.text ?? null]).slice(0, 2)).toEqual([["d", "ok"], ["c", null]]);
    expect((await s.request("/api/questions")).status).toBe(401);
  });

  test("the dashboard knows whom an answer still reaches", async () => {
    const s = setup();
    const reaches = () => openQuestions(s.db, NOW).map((q) => [q.question, q.answer_reaches]);
    await s.send(s.katrin, start("k", 20, "46-x"), ask("k", 10, "with issue", undefined, 46), start("l", 20, "spike"), ask("l", 11, "without"));
    expect(reaches()).toEqual([["with issue", "session"], ["without", "session"]]);
    await s.send(s.katrin, ev("k", 1, "session.ended", { reason: "other" }), ev("l", 1, "session.ended", { reason: "other" }));
    expect(reaches()).toEqual([["with issue", "issue"], ["without", "nobody"]]);
  });

  test("an answer is deleted together with its question", async () => {
    const s = setup();
    const [old, recent] = [ask("k", 100 * DAY, "old", undefined, 46), ask("k", 5, "recent", undefined, 46)];
    await s.send(s.katrin, start("k", 100 * DAY, "46-x"), old, recent);
    await s.answer(old.id, "a");
    await s.answer(recent.id, "b");
    prune(s.db, 90, NOW);
    expect(s.db.query("SELECT question_id FROM question_answers").all()).toEqual([{ question_id: recent.id }]);
  });
});

describe("state on request (get_state, #49)", () => {
  test("needs a valid token and a project", async () => {
    const s = setup();
    expect((await s.request(`/api/state?project=${project}`)).status).toBe(401);
    expect((await s.request(`/api/state?project=${project}`, { headers: { authorization: "Bearer amp_wrong" } })).status).toBe(401);
    for (const query of ["", `?project=${project}&issue=abc`, `?project=${project}&more=1`]) {
      expect((await s.request(`/api/state${query}`, { headers: { authorization: `Bearer ${s.kevin}` } })).status).toBe(400);
    }
  });

  test("contains every valid decision with its text, open questions and answers of this project only", async () => {
    const s = setup();
    const many = Array.from({ length: CONTEXT_LIMITS.decisions + 5 }, (_, i) => decision("k", 100 + i, `d${i}`, 46));
    const [withdrawn, q, answered] = [decision("k", 50, "withdrawn", 46), ask("k", 9, "open?", "Kevin", 46), ask("k", 8, "done?", undefined, 47)];
    await s.send(s.katrin, start("k", 40 * DAY, "46-x"), decision("k", 31 * DAY, "expired", 46), ...many, withdrawn, q, answered);
    await s.send(s.katrin, start("o", 20, "46-x", { project: "github.com/team/other" }), { ...ask("o", 7, "other repo"), project: "github.com/team/other" });
    setDecisionValid(s.db, withdrawn.id, false, "kalousu", NOW);
    await s.answer(answered.id, "yes");
    const state = await s.state(s.kevin, { issue: "47", branch: "47-cart" });
    expect(state.identity).toBe("kevin-laptop");
    expect(state.decisions).toHaveLength(CONTEXT_LIMITS.decisions + 5);
    expect(state.decisions.every((d) => d.text?.decision === "d" && !["withdrawn", "expired"].includes(d.title))).toBe(true);
    expect(state.open_questions).toEqual([{ question: "open?", by: "Katrin", to: "Kevin", issue: 46, at: ago(9) }]);
    expect(state.answers.map((a) => [a.question, a.answer, a.own])).toEqual([["done?", "yes", false]]);
    expect(state.others.map((o) => [o.person, o.issue])).toEqual([["Katrin", 47]]);
  });
});
