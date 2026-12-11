import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION, type ClientEvent } from "@amp/shared";
import { addPerson, createIdentity, revokeIdentity, setPersonEnabled } from "./auth.ts";
import { clientIp, createApp } from "./app.ts";
import { openDb } from "./db.ts";
import { headSeq } from "./store.ts";

let clock = Date.parse("2026-12-12T10:00:00.000Z");
const now = () => new Date(clock);

function setup() {
  const db = openDb(":memory:");
  addPerson(db, "katrin", "Katrin");
  addPerson(db, "kevin", "Kevin");
  const k = createIdentity(db, "katrin", "katrin-frontend");
  const v = createIdentity(db, "kevin", "kevin-backend");
  const published: string[] = [];
  const app = createApp({ db, now, publish: (es) => published.push(...es.map((e) => e.type)) });
  return { db, app, katrin: k.token, kevin: v.token, published };
}

let n = 0;
function ev(type: ClientEvent["type"], payload: object, over: Partial<ClientEvent> = {}): ClientEvent {
  n++;
  return {
    schema_version: SCHEMA_VERSION,
    id: crypto.randomUUID(),
    ts: new Date(clock + n).toISOString(),
    session_id: "sess-a",
    project: "github.com/team/repo",
    issue: null,
    provider: "claude-code",
    type,
    payload,
    ...over,
  } as ClientEvent;
}

const post = (app: ReturnType<typeof setup>["app"], token: string | null, body: unknown) =>
  app.fetch(
    new Request("http://relay/api/events", {
      method: "POST",
      headers: { "content-type": "application/json", ...(token ? { authorization: `Bearer ${token}` } : {}) },
      body: JSON.stringify(body),
    }),
  ) as Promise<Response>;

const get = (app: ReturnType<typeof setup>["app"], token: string, path: string) =>
  app.fetch(new Request(`http://relay${path}`, { headers: { authorization: `Bearer ${token}` } })) as Promise<Response>;

const failed = (sig: string, over: Partial<ClientEvent> = {}) =>
  ev("tool.failed", { tool: "Bash", tool_use_id: crypto.randomUUID(), error: "Exit code 1", error_signature: sig, detected_by: "hook" }, over);

describe("auth", () => {
  test("missing, wrong and revoked tokens are refused", async () => {
    const { app, db, katrin } = setup();
    const body = { events: [ev("session.started", { source: "startup" })] };
    expect((await post(app, null, body)).status).toBe(401);
    expect((await post(app, "amp_wrong", body)).status).toBe(401);
    expect((await post(app, katrin, body)).status).toBe(200);
    revokeIdentity(db, "katrin-frontend");
    expect((await post(app, katrin, body)).status).toBe(401);
  });

  test("disabled person's tokens stop working", async () => {
    const { app, db, kevin } = setup();
    setPersonEnabled(db, "kevin", false);
    expect((await post(app, kevin, { events: [ev("session.started", { source: "startup" })] })).status).toBe(401);
  });

  test("token is stored only as hash", () => {
    const { db, katrin } = setup();
    const rows = db.query("SELECT token_hash FROM identities").all() as { token_hash: string }[];
    expect(rows.some((r) => r.token_hash.includes(katrin))).toBe(false);
  });
});

describe("events: seq, dedup, cursor (K3)", () => {
  test("identity and person come from the token, seq is assigned in order", async () => {
    const { app, katrin } = setup();
    const res = await post(app, katrin, { events: [ev("session.started", { source: "startup", branch: "42-login" }), ev("session.idle", { summary_requested: false })] });
    const body = (await res.json()) as { stored: { seq: number; duplicate: boolean }[] };
    expect(body.stored.map((s) => s.seq)).toEqual([1, 2]);
    const page = (await (await get(app, katrin, "/api/events?after=0")).json()) as { events: { identity: string; person: string }[] };
    expect(page.events[0]!.identity).toBe("katrin-frontend");
    expect(page.events[0]!.person).toBe("katrin");
  });

  test("client cannot spoof identity or seq (schema rejects extra fields)", async () => {
    const { app, katrin } = setup();
    const bad = { ...ev("session.ended", { reason: "other" }), identity: "kevin-backend", seq: 99 };
    expect((await post(app, katrin, { events: [bad] })).status).toBe(400);
  });

  test("resending the same events (outbox replay) creates no duplicates", async () => {
    const { app, db, katrin, published } = setup();
    const batch = [ev("session.started", { source: "startup" }), failed("bash:x")];
    await post(app, katrin, { events: batch });
    const res = (await (await post(app, katrin, { events: batch })).json()) as { stored: { seq: number; duplicate: boolean }[] };
    expect(res.stored.map((s) => s.duplicate)).toEqual([true, true]);
    expect(res.stored.map((s) => s.seq)).toEqual([1, 2]);
    expect(headSeq(db)).toBe(2);
    expect(published).toEqual(["session.started", "tool.failed"]);
  });

  test("partial replay after relay outage: all arrive once, in a stable order", async () => {
    const { app, db, katrin } = setup();
    const all = Array.from({ length: 10 }, () => ev("tool.succeeded", { tool: "Read", tool_use_id: crypto.randomUUID() }));
    await post(app, katrin, { events: all.slice(0, 4) }); // relay acked 4, then went down
    await post(app, katrin, { events: all }); // outbox resends everything it is not sure about
    const ids = (db.query("SELECT id FROM events ORDER BY seq").all() as { id: string }[]).map((r) => r.id);
    expect(ids).toEqual(all.map((e) => e.id));
  });

  test("same event id from another identity is rejected", async () => {
    const { app, katrin, kevin } = setup();
    const e = ev("session.started", { source: "startup" });
    await post(app, katrin, { events: [e] });
    const res = (await (await post(app, kevin, { events: [{ ...e, session_id: "sess-b" }] })).json()) as { rejected: { reason: string }[] };
    expect(res.rejected[0]!.reason).toBe("id_conflict");
  });

  test("an identity cannot write into another identity's session", async () => {
    const { app, katrin, kevin } = setup();
    await post(app, katrin, { events: [ev("session.started", { source: "startup" })] });
    const res = (await (await post(app, kevin, { events: [ev("session.ended", { reason: "other" })] })).json()) as { rejected: { reason: string }[] };
    expect(res.rejected[0]!.reason).toBe("foreign_session");
  });

  test("cursor read pages with after/limit and cursors only move forward", async () => {
    const { app, katrin } = setup();
    await post(app, katrin, { events: Array.from({ length: 5 }, () => ev("tool.succeeded", { tool: "Read", tool_use_id: crypto.randomUUID() })) });
    const p1 = (await (await get(app, katrin, "/api/events?after=0&limit=2")).json()) as { events: { seq: number }[]; next_after: number; has_more: boolean };
    expect(p1.events.map((e) => e.seq)).toEqual([1, 2]);
    expect(p1.has_more).toBe(true);
    const p2 = (await (await get(app, katrin, `/api/events?after=${p1.next_after}&limit=10`)).json()) as { events: { seq: number }[]; has_more: boolean };
    expect(p2.events.map((e) => e.seq)).toEqual([3, 4, 5]);
    expect(p2.has_more).toBe(false);

    const setCursor = (seq: number) =>
      app.fetch(new Request("http://relay/api/cursor", { method: "POST", headers: { authorization: `Bearer ${katrin}` }, body: JSON.stringify({ seq }) })) as Promise<Response>;
    expect(((await (await setCursor(4)).json()) as { last_seq: number }).last_seq).toBe(4);
    expect(((await (await setCursor(2)).json()) as { last_seq: number }).last_seq).toBe(4);
  });

  test("oversized body is refused", async () => {
    const { app, katrin } = setup();
    const res = await app.fetch(
      new Request("http://relay/api/events", { method: "POST", headers: { authorization: `Bearer ${katrin}` }, body: "x".repeat(600 * 1024) }),
    );
    expect(res!.status).toBe(413);
  });
});

describe("sessions and issue mapping (E13)", () => {
  test("issue from branch, then prompt overrides, manual is never overridden", async () => {
    const { app, db, katrin } = setup();
    await post(app, katrin, { events: [ev("session.started", { source: "startup", branch: "42-login-page" })] });
    let s = db.query("SELECT issue, issue_source, status FROM sessions").get() as { issue: number; issue_source: string; status: string };
    expect(s).toEqual({ issue: 42, issue_source: "branch", status: "running" });

    await post(app, katrin, { events: [ev("tool.started", { tool: "Read", tool_use_id: "t" }, { issue: 7 })] });
    s = db.query("SELECT issue, issue_source, status FROM sessions").get() as typeof s;
    expect(s.issue).toBe(7);
    expect(s.issue_source).toBe("prompt");

    db.run("UPDATE sessions SET issue = 9, issue_source = 'manual'");
    await post(app, katrin, { events: [ev("tool.started", { tool: "Read", tool_use_id: "t2" }, { issue: 7 })] });
    s = db.query("SELECT issue, issue_source, status FROM sessions").get() as typeof s;
    expect(s.issue).toBe(9);

    await post(app, katrin, { events: [ev("session.ended", { reason: "other" })] });
    expect((db.query("SELECT status FROM sessions").get() as { status: string }).status).toBe("ended");
  });

  test("control endpoint only ever restricts, and only for own session", async () => {
    const { app, db, katrin, kevin } = setup();
    await post(app, katrin, { events: [ev("session.started", { source: "startup" })] });
    db.run("UPDATE sessions SET paused = 1");
    expect(await (await get(app, katrin, "/api/sessions/sess-a/control")).json()).toEqual({ paused: true });
    expect(await (await get(app, kevin, "/api/sessions/sess-a/control")).json()).toEqual({ paused: false });
  });
});

describe("error thresholds (requirement 6)", () => {
  test("3× the same error raises exactly one alert and marks the session", async () => {
    const { app, db, katrin, published } = setup();
    await post(app, katrin, { events: [ev("session.started", { source: "startup" })] });
    await post(app, katrin, { events: [failed("bash:exit code <n>"), failed("bash:exit code <n>")] });
    expect(published).not.toContain("alert.threshold");
    await post(app, katrin, { events: [failed("bash:exit code <n>")] });
    expect(published.filter((t) => t === "alert.threshold")).toHaveLength(1);
    await post(app, katrin, { events: [failed("bash:exit code <n>")] }); // 4th: no second alert in window
    expect(published.filter((t) => t === "alert.threshold")).toHaveLength(1);
    expect((db.query("SELECT needs_help FROM sessions").get() as { needs_help: number }).needs_help).toBe(1);
    const alert = db.query("SELECT identity, critical, body FROM events WHERE type = 'alert.threshold'").get() as { identity: string; critical: number; body: string };
    expect(alert.identity).toBe("katrin-frontend");
    expect(alert.critical).toBe(1);
    expect(JSON.parse(alert.body).payload.rule).toBe("same_error");
  });

  test("3 failures arriving in one batch (outbox replay) still raise the alert", async () => {
    const s = setup();
    await post(s.app, s.katrin, { events: [failed("sig-batch"), failed("sig-batch"), failed("sig-batch")] });
    expect(s.published.filter((t) => t === "alert.threshold")).toHaveLength(1);
  });

  test("errors outside the window do not count", async () => {
    const { app, katrin, published } = setup();
    const old = (m: number) => new Date(clock - m * 60_000).toISOString();
    await post(app, katrin, { events: [failed("s", { ts: old(40) }), failed("s", { ts: old(20) }), failed("s")] });
    expect(published).not.toContain("alert.threshold");
  });

  test("5 different errors in 5 minutes raise an error_burst alert", async () => {
    const s = setup();
    await post(s.app, s.katrin, { events: ["a", "b", "c", "d", "e"].map((x) => failed(`bash:${x}`)) });
    expect(s.published.filter((t) => t === "alert.threshold")).toHaveLength(1);
  });

  test("interrupts are not counted", async () => {
    const s = setup();
    const intr = () => ev("tool.failed", { tool: "Bash", tool_use_id: crypto.randomUUID(), error: "x", error_signature: "s", is_interrupt: true, detected_by: "hook" });
    await post(s.app, s.katrin, { events: [intr(), intr(), intr()] });
    expect(s.published).not.toContain("alert.threshold");
  });
});

describe("client ip behind the reverse proxy", () => {
  const srv = (address: string) => ({ requestIP: () => ({ address }) }) as never;
  test("uses X-Forwarded-For only from loopback", () => {
    const r = new Request("http://x/", { headers: { "x-forwarded-for": "203.0.113.5, 10.0.0.1" } });
    expect(clientIp(r, srv("127.0.0.1"))).toBe("203.0.113.5");
    expect(clientIp(r, srv("198.51.100.7"))).toBe("198.51.100.7");
  });
});
