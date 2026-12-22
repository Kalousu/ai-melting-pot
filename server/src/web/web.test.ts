import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION, type ClientEvent, type StoredEvent } from "@amp/shared";
import { addPerson, createIdentity, identityByToken } from "../auth.ts";
import { createApp, type WsData } from "../app.ts";
import { loadConfig } from "../config.ts";
import { openDb } from "../db.ts";
import { appendEvents } from "../store.ts";
import { attention, feedStart, groupByIssue, identityAction, loadErrorText, loginNotice, logEntries, mergeEvents, myIssues, parseIssueInput, projectLabel } from "../../web/lib.ts";
import { FONT_FILES, buildAssets } from "./assets.ts";
import { dashboardRoutes, type Fetch } from "./routes.ts";

const ORIGIN = "http://localhost:8787";

function setup(fakeFetch?: Fetch, env: Record<string, string> = {}) {
  const db = openDb(":memory:");
  addPerson(db, "katrin", "Katrin");
  addPerson(db, "kevin", "Kevin");
  const cfg = loadConfig({ AMP_PUBLIC_URL: ORIGIN, GITHUB_CLIENT_ID: "cid", GITHUB_CLIENT_SECRET: "csecret", ...env });
  const app = createApp({ db, now: () => new Date() });
  app.use(dashboardRoutes(app, cfg, () => ({ html: "<html>", js: "js", css: "css" }), { fetch: fakeFetch }));
  return { db, app, cfg };
}

const req = (path: string, init: RequestInit & { cookie?: string; origin?: string | null } = {}) => {
  const headers = new Headers(init.headers);
  if (init.cookie) headers.set("cookie", init.cookie);
  if (init.origin !== null) headers.set("origin", init.origin ?? ORIGIN);
  return new Request(`${ORIGIN}${path}`, { ...init, headers });
};

function githubFake(login: string): Fetch {
  return async (url) => {
    if (url.includes("access_token")) return Response.json({ access_token: "gho_user" });
    if (url.includes("/user")) return Response.json({ login });
    return new Response("", { status: 404 });
  };
}

async function login(app: ReturnType<typeof setup>["app"]) {
  const start = (await app.fetch(req("/auth/github/login")))!;
  expect(start.status).toBe(302);
  const loc = new URL(start.headers.get("location")!);
  expect(loc.searchParams.get("scope")).toBe("");
  const state = loc.searchParams.get("state")!;
  const cb = (await app.fetch(req(`/auth/github/callback?code=abc&state=${state}`, { cookie: `amp_oauth_state=${state}` })))!;
  return cb;
}

const sessionCookie = (res: Response) => {
  const c = res.headers.getSetCookie().find((x) => x.startsWith("amp_session="))!;
  return c.split(";")[0]!;
};

describe("GitHub login (E11)", () => {
  test("enabled team member gets a session cookie; GitHub token is not stored", async () => {
    const { app, db } = setup(githubFake("katrin"));
    const res = await login(app);
    expect(res.status).toBe(302);
    const c = res.headers.getSetCookie().join("\n");
    expect(c).toContain("HttpOnly");
    expect(c).toContain("SameSite=Lax");
    const me = (await app.fetch(req("/api/me", { cookie: sessionCookie(res) })))!;
    expect(((await me.json()) as { person: string }).person).toBe("katrin");
    expect(JSON.stringify(db.query("SELECT * FROM web_sessions").all())).not.toContain("gho_user");
  });

  test("unknown accounts and forged state are refused", async () => {
    const { app } = setup(githubFake("stranger"));
    // not enabled: back to the login page with a notice, no session cookie (#15)
    const refused = await login(app);
    expect(refused.status).toBe(302);
    expect(refused.headers.get("location")).toBe("/?login=not-enabled");
    expect(refused.headers.getSetCookie().some((c) => c.startsWith("amp_session="))).toBe(false);
    const forged = (await app.fetch(req("/auth/github/callback?code=abc&state=x", { cookie: "amp_oauth_state=y" })))!;
    expect(forged.status).toBe(400);
  });

  test("a failed GitHub token exchange goes back to the login page (#15)", async () => {
    const { app } = setup(async () => Response.json({ error: "bad_verification_code" }));
    const res = await login(app);
    expect(res.status).toBe(302);
    expect(res.headers.get("location")).toBe("/?login=failed");
  });

  test("API needs a login", async () => {
    const { app } = setup();
    expect((await app.fetch(req("/api/presence")))!.status).toBe(401);
  });

  test("dev login only when enabled and only on localhost", async () => {
    expect((await setup().app.fetch(req("/auth/dev?login=katrin")))!.status).toBe(404);
    const dev = setup(undefined, { AMP_DEV_LOGIN: "1" });
    expect((await dev.app.fetch(req("/auth/dev?login=katrin")))!.status).toBe(302);
    expect(() => loadConfig({ AMP_DEV_LOGIN: "1", AMP_PUBLIC_URL: "https://dash.example.org" })).toThrow();
  });
});

describe("dashboard API", () => {
  async function loggedIn(login = "katrin") {
    const s = setup(githubFake(login));
    const cookie = sessionCookie(await login_(s.app));
    return { ...s, cookie };
  }
  const login_ = login;

  test("writes need same origin (CSRF)", async () => {
    const { app, cookie } = await loggedIn();
    const body = JSON.stringify({ seq: 0 });
    expect((await app.fetch(req("/api/visit", { method: "POST", body, cookie, origin: "https://evil.example" })))!.status).toBe(403);
    expect((await app.fetch(req("/api/visit", { method: "POST", body, cookie, origin: null })))!.status).toBe(403);
    expect((await app.fetch(req("/api/visit", { method: "POST", body, cookie })))!.status).toBe(200);
  });

  test("last visit only moves forward and never past head", async () => {
    const { app, db, cookie } = await loggedIn();
    const id = createIdentity(db, "katrin", "katrin-x").identity;
    appendEvents(db, id, [ev("s1", "session.started", { source: "startup" })]);
    const visit = async (seq: number) =>
      ((await (await app.fetch(req("/api/visit", { method: "POST", body: JSON.stringify({ seq }), cookie })))!.json()) as { last_visit_seq: number }).last_visit_seq;
    expect(await visit(99)).toBe(1);
    expect(await visit(0)).toBe(1);
  });

  test("only the owner can correct a session's issue", async () => {
    const { app, db, cookie } = await loggedIn("katrin");
    const kevin = createIdentity(db, "kevin", "kevin-y").identity;
    const katrin = createIdentity(db, "katrin", "katrin-y").identity;
    appendEvents(db, kevin, [ev("sk", "session.started", { source: "startup" })]);
    appendEvents(db, katrin, [ev("sa", "session.started", { source: "startup" })]);
    const assign = (sid: string) => app.fetch(req(`/api/sessions/${sid}/issue`, { method: "POST", body: JSON.stringify({ issue: 5 }), cookie }));
    expect((await assign("sk"))!.status).toBe(403);
    expect((await assign("sa"))!.status).toBe(200);
    expect(db.query("SELECT issue, issue_source FROM sessions WHERE session_id = 'sa'").get()).toEqual({ issue: 5, issue_source: "manual" });
  });

  test("own identity: token shown once, works for the connector, names are namespaced", async () => {
    const { app, db, cookie } = await loggedIn("katrin");
    const res = (await app.fetch(req("/api/my/identities", { method: "POST", body: JSON.stringify({ suffix: "laptop" }), cookie })))!;
    const body = (await res.json()) as { identity: string; token: string };
    expect(body.identity).toBe("katrin-laptop");
    expect(identityByToken(db, body.token)?.name).toBe("katrin-laptop");
    // the same name again is refused unless replacing is asked for explicitly (#14)
    const plain = (await app.fetch(req("/api/my/identities", { method: "POST", body: JSON.stringify({ suffix: "laptop" }), cookie })))!;
    expect(plain.status).toBe(409);
    expect(identityByToken(db, body.token)?.name).toBe("katrin-laptop");
    // replace: old token stops working
    const again = (await (await app.fetch(req("/api/my/identities", { method: "POST", body: JSON.stringify({ suffix: "laptop", replace: true }), cookie })))!.json()) as { token: string };
    expect(identityByToken(db, body.token)).toBeNull();
    expect(identityByToken(db, again.token)?.name).toBe("katrin-laptop");
    const bad = (await app.fetch(req("/api/my/identities", { method: "POST", body: JSON.stringify({ suffix: "../x" }), cookie })))!;
    expect(bad.status).toBe(400);
  });

  test("presence: one row per person with agent status and human activity", async () => {
    const { app, db, cookie } = await loggedIn();
    const id = createIdentity(db, "katrin", "katrin-z").identity;
    const now = new Date().toISOString();
    appendEvents(db, id, [{ ...ev("p1", "session.started", { source: "startup", branch: "42-x" }), ts: now }]);
    const rows = (await (await app.fetch(req("/api/presence", { cookie })))!.json()) as { person: string; agents: { issue: number; status: string }[] }[];
    expect(rows.map((r) => r.person)).toEqual(["katrin", "kevin"]);
    expect(rows[0]!.agents).toHaveLength(1);
    expect(rows[0]!.agents[0]).toMatchObject({ issue: 42, status: "running" });
    expect(rows[1]!.agents).toEqual([]);
  });

  test("issue view and agent detail need a login; unknown ones are 404 (#33)", async () => {
    const { app, db, cookie } = await loggedIn();
    const id = createIdentity(db, "kevin", "kevin-v").identity;
    appendEvents(db, id, [{ ...ev("v1", "session.started", { source: "startup", branch: "42-x" }), ts: new Date().toISOString() }]);
    for (const path of ["/api/issues/open", "/api/issues/42", "/api/sessions/v1"]) {
      expect((await app.fetch(req(path)))!.status, path).toBe(401);
      expect((await app.fetch(req(path, { cookie })))!.status, path).toBe(200);
    }
    for (const path of ["/api/issues/7", "/api/issues/0", "/api/issues/x", "/api/sessions/v2"]) expect((await app.fetch(req(path, { cookie })))!.status, path).toBe(404);
  });

  test("websocket needs login and same origin", async () => {
    const { app, cookie } = await loggedIn();
    const server = Bun.serve<WsData>({ port: 0, fetch: (r, s) => app.fetch(r, s), websocket: { open(ws) { ws.subscribe("events"); }, message() {} } });
    try {
      const url = `http://localhost:${server.port}/ws`;
      expect((await fetch(url, { headers: { upgrade: "websocket", origin: ORIGIN } })).status).toBe(401);
      expect((await fetch(url, { headers: { upgrade: "websocket", origin: "https://evil.example", cookie } })).status).toBe(403);
      const ws = new WebSocket(`ws://localhost:${server.port}/ws`, { headers: { cookie, origin: ORIGIN } } as never);
      await new Promise((r, j) => {
        ws.onopen = r;
        ws.onerror = j;
      });
      const got = new Promise<string>((r) => (ws.onmessage = (m) => r(String(m.data))));
      server.publish("events", JSON.stringify({ kind: "event" }));
      expect(await got).toContain("event");
      ws.close();
    } finally {
      server.stop(true);
    }
  });

  test("security headers and CSP on the app", async () => {
    const { app } = setup();
    const res = (await app.fetch(req("/")))!;
    expect(res.headers.get("content-security-policy")).toContain("default-src 'self'");
    expect(res.headers.get("x-frame-options")).toBe("DENY");
  });
});

describe("dashboard bundle", () => {
  test("builds without Vite and contains no inline styles", async () => {
    const a = await buildAssets();
    expect(a.js.length).toBeGreaterThan(10_000);
    expect(a.js).not.toContain("style:{");
    expect(a.html).toContain("/app.js");
  });

  test("fonts are served by the relay itself, nothing is loaded from other hosts (#5)", async () => {
    const a = await buildAssets();
    for (const f of FONT_FILES) expect(a.fonts?.[f]?.byteLength).toBeGreaterThan(10_000);
    expect(a.css).toContain("/fonts/hanken-grotesk.woff2");
    expect(`${a.css}\n${a.html}`).not.toMatch(/https?:\/\//);
    expect(a.css).not.toContain("@import");
    const db = openDb(":memory:");
    const app = createApp({ db });
    app.use(dashboardRoutes(app, loadConfig({ AMP_DB_PATH: ":memory:" }), () => a));
    const res = (await app.fetch(new Request("http://localhost/fonts/hanken-grotesk.woff2")))!;
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("font/woff2");
    expect((await res.arrayBuffer()).byteLength).toBe(a.fonts!["hanken-grotesk.woff2"]!.byteLength);
    const missing = await app.fetch(new Request("http://localhost/fonts/other.woff2"));
    expect(missing?.status ?? 404).toBe(404);
  });
});

// ---- view logic ----
describe("sidebar project", () => {
  test("shows the most frequent repo of recent events", () => {
    const ev = (project: string) => ({ project }) as StoredEvent;
    expect(projectLabel([])).toBeNull();
    expect(projectLabel([ev("github.com/team/shop"), ev("github.com/team/shop"), ev("github.com/team/docs")])).toEqual({ name: "shop", path: "team/shop" });
  });
});

let seq = 0;
function ev(sid: string, type: ClientEvent["type"], payload: object, over: Partial<ClientEvent> = {}): ClientEvent {
  return { schema_version: SCHEMA_VERSION, id: crypto.randomUUID(), ts: "2026-12-12T10:00:00.000Z", session_id: sid, project: "github.com/t/r", issue: null, provider: "claude-code", type, payload, ...over } as ClientEvent;
}
const stored = (e: ClientEvent | object, over: Partial<StoredEvent> = {}): StoredEvent => ({ ...(e as StoredEvent), seq: ++seq, identity: "katrin-x", person: "katrin", critical: false, ...over }) as StoredEvent;

describe("view logic (A6)", () => {
  const evs = [
    stored(ev("s", "tool.succeeded", { tool: "Edit", tool_use_id: "1", target: "a.ts" }, { issue: 42 })),
    stored(ev("s", "tool.succeeded", { tool: "Edit", tool_use_id: "2", target: "a.ts" }, { issue: 42 })),
    stored(ev("s", "tool.failed", { tool: "Bash", tool_use_id: "3", error: "x", error_signature: "s", detected_by: "hook" }, { issue: 42 })),
    stored(ev("s", "summary.published", { done: "d", open: "o", next_step: "n" }, { issue: 42 })),
    stored(ev("t", "tool.succeeded", { tool: "Read", tool_use_id: "4" }, { issue: 7 }), { person: "kevin" }),
    stored({ ...ev("t", "alert.threshold" as never, { rule: "same_error", count: 3, window_s: 900, target_session: "t", tool: "Bash" }), issue: 7 }, { person: "kevin" }),
  ];

  test("ten edits to one file are one line; alerts first", () => {
    const g = groupByIssue(evs, new Map([[42, { number: 42, title: "Login", state: "open", assignees: [] }]]));
    expect(g.map((x) => x.issue)).toEqual([7, 42]);
    const g42 = g[1]!;
    expect(g42).toMatchObject({ title: "Login", toolCalls: 3, failures: 1, files: ["a.ts"] });
    expect(g42.summaries).toHaveLength(1);
  });

  test("my issues: assigned, own events, own agents", () => {
    const mine = myIssues("katrin", evs, [{ number: 9, title: "", state: "open", assignees: ["katrin"] }], []);
    expect([...mine].sort((a, b) => a - b)).toEqual([9, 42]);
  });

  test("attention lists agents that need help with the reason", () => {
    const a = attention(
      [{ person: "kevin", name: "Kevin", human_activity: null, agents: [{ identity: "kevin-x", session_id: "t", issue: 7, issue_source: "branch", branch: null, status: "needs_help", since: "", last_seen: "" }] }],
      evs,
    );
    expect(a).toEqual([{ person: "kevin", name: "Kevin", session_id: "t", identity: "kevin-x", issue: 7, text: "3× derselbe Fehler (Bash)" }]);
  });

  test("log hides single tool calls unless details are on", () => {
    expect(logEntries(evs, false).map((e) => e.type)).toEqual(["alert.threshold", "summary.published", "tool.failed"]);
    expect(logEntries(evs, true)).toHaveLength(6);
  });

  test("long absence: load at most the newest window, say when events are left out (#11)", () => {
    // recent visit: from the visit on, nothing skipped
    expect(feedStart(98_500, 100_000)).toEqual({ after: 98_500, skipped: false });
    // weeks away: jump to the newest 20 000 instead of stopping in the old gap
    expect(feedStart(10, 100_000)).toEqual({ after: 80_000, skipped: true });
    expect(feedStart(10, 100_000, 500)).toEqual({ after: 99_500, skipped: true });
    // small relay: everything fits
    expect(feedStart(0, 900)).toEqual({ after: 0, skipped: false });
  });

  test("issue input: typos never remove a mapping (#13)", () => {
    expect(parseIssueInput("42")).toEqual({ ok: true, issue: 42 });
    expect(parseIssueInput(" #42 ")).toEqual({ ok: true, issue: 42 });
    expect(parseIssueInput("")).toEqual({ ok: true, issue: null });
    expect(parseIssueInput("   ")).toEqual({ ok: true, issue: null });
    for (const bad of ["42a", "abc", "4 2", "#", "0", "-3", "1.5", "1e3", "12345678901"]) expect(parseIssueInput(bad), bad).toEqual({ ok: false });
  });

  test("setup: an existing name means replacing its token (#14)", () => {
    expect(identityAction("Katrin", "main", ["katrin-main"])).toBe("replace");
    expect(identityAction("katrin", "laptop", ["katrin-main"])).toBe("create");
    expect(identityAction("katrin", "Main", [])).toBe("invalid");
    expect(identityAction("katrin", "", [])).toBe("invalid");
  });

  test("load errors and login notices are readable (#12, #15)", () => {
    expect(loadErrorText(new TypeError("Failed to fetch"))).toContain("nicht erreichbar");
    expect(loadErrorText(new Error("HTTP 500"))).toContain("HTTP 500");
    expect(loginNotice("?login=not-enabled")).toContain("nicht freigeschaltet");
    expect(loginNotice("?login=failed")).toContain("nicht geklappt");
    expect(loginNotice("?login=<script>")).toBeNull();
    expect(loginNotice("")).toBeNull();
  });

  test("merge after reconnect: no duplicates, seq order, newest kept (#10)", () => {
    const [a, b, c, d, e] = evs;
    // live event arrived before the catch-up page that overlaps it
    expect(mergeEvents([a!, b!, e!], [c!, d!, e!]).map((x) => x.seq)).toEqual([a!.seq, b!.seq, c!.seq, d!.seq, e!.seq]);
    // plain live append, then the same event again
    const once = mergeEvents([a!], [b!]);
    expect(mergeEvents(once, [b!])).toEqual([a!, b!]);
    // nothing new keeps the same array (no re-render)
    expect(mergeEvents(once, [])).toBe(once);
    // cap keeps the newest
    expect(mergeEvents([a!, b!], [c!, d!], 3).map((x) => x.seq)).toEqual([b!.seq, c!.seq, d!.seq]);
  });
});
