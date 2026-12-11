import { expect, test } from "bun:test";
import { SCHEMA_VERSION, type ClientEvent } from "@amp/shared";
import { addPerson, createIdentity, createWebSession } from "./auth.ts";
import { openDb } from "./db.ts";
import { issueMappingRate, prune } from "./maintenance.ts";
import { appendEvents, headSeq } from "./store.ts";

const now = new Date("2026-12-12T10:00:00Z");
const daysAgo = (d: number) => new Date(now.getTime() - d * 86400_000).toISOString();

function setup() {
  const db = openDb(":memory:");
  addPerson(db, "katrin", "Katrin");
  const { identity } = createIdentity(db, "katrin", "katrin-a");
  const ev = (sid: string, ts: string, type: ClientEvent["type"], payload: object, issue: number | null = null): ClientEvent =>
    ({ schema_version: SCHEMA_VERSION, id: crypto.randomUUID(), ts, session_id: sid, project: "github.com/t/r", issue, provider: "claude-code", type, payload }) as ClientEvent;
  return { db, identity, ev };
}

test("retention removes old events and sessions but never resets seq", () => {
  const { db, identity, ev } = setup();
  appendEvents(db, identity, [ev("old", daysAgo(100), "session.started", { source: "startup" }), ev("old", daysAgo(100), "session.ended", { reason: "other" })]);
  const head = headSeq(db);
  const r = prune(db, 90, now);
  expect(r.events).toBe(1); // newest kept so seq continues above every cursor
  expect(r.sessions).toBe(1);
  appendEvents(db, identity, [ev("new", daysAgo(0), "session.started", { source: "startup" })]);
  expect(headSeq(db)).toBe(head + 1);
});

test("retention 0 keeps events; expired web sessions are always removed", () => {
  const { db, identity, ev } = setup();
  appendEvents(db, identity, [ev("old", daysAgo(500), "session.started", { source: "startup" })]);
  createWebSession(db, 1, new Date(now.getTime() - 30 * 86400_000));
  expect(prune(db, 0, now)).toEqual({ events: 0, sessions: 0, webSessions: 1 });
});

test("issue mapping rate counts later PR/manual mappings, team level only", () => {
  const { db, identity, ev } = setup();
  appendEvents(db, identity, [
    ev("a", daysAgo(1), "tool.succeeded", { tool: "Edit", tool_use_id: "1" }, 42),
    ev("b", daysAgo(1), "tool.succeeded", { tool: "Edit", tool_use_id: "2" }),
    ev("c", daysAgo(1), "tool.succeeded", { tool: "Edit", tool_use_id: "3" }),
    ev("c", daysAgo(10), "tool.succeeded", { tool: "Edit", tool_use_id: "4" }),
  ]);
  expect(issueMappingRate(db, 7, now)).toEqual({ mapped: 1, total: 3, rate: 1 / 3 });
  db.run("UPDATE sessions SET issue = 9, issue_source = 'manual' WHERE session_id = 'b'");
  expect(issueMappingRate(db, 7, now).mapped).toBe(2);
});
