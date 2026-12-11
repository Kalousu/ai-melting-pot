// Spike 2 – throwaway. Verifies the Bun built-ins the architecture relies on (E10).
import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

test("Bun.serve: HTTP + WebSocket with pub/sub broadcast", async () => {
  const server = Bun.serve({
    port: 0,
    fetch(req, srv) {
      if (new URL(req.url).pathname === "/ws") return srv.upgrade(req) ? undefined : new Response("no", { status: 400 });
      return Response.json({ ok: true });
    },
    websocket: {
      open(ws) {
        ws.subscribe("events");
      },
      message(ws, msg) {
        ws.publish("events", `broadcast:${msg}`); // to all other subscribers
        ws.send(`echo:${msg}`);
      },
    },
  });
  try {
    expect(await (await fetch(`http://localhost:${server.port}/`)).json()).toEqual({ ok: true });

    const open = (ws: WebSocket) => new Promise((r) => (ws.onopen = r));
    const next = (ws: WebSocket) => new Promise<string>((r) => (ws.onmessage = (e) => r(String(e.data))));
    const a = new WebSocket(`ws://localhost:${server.port}/ws`);
    const b = new WebSocket(`ws://localhost:${server.port}/ws`);
    await Promise.all([open(a), open(b)]);
    const [echo, bcast] = [next(a), next(b)];
    a.send("hello");
    expect(await echo).toBe("echo:hello");
    expect(await bcast).toBe("broadcast:hello");
    a.close();
    b.close();
  } finally {
    server.stop(true);
  }
});

test("bun:sqlite: WAL, transaction, monotonic seq, dedup by id", () => {
  const dir = mkdtempSync(`${tmpdir()}/spike-sqlite-`);
  const db = new Database(`${dir}/relay.sqlite`, { create: true });
  expect(db.query("PRAGMA journal_mode = WAL").get()).toEqual({ journal_mode: "wal" });
  db.run("CREATE TABLE events (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT UNIQUE NOT NULL, type TEXT NOT NULL)");
  const ins = db.prepare("INSERT OR IGNORE INTO events (id, type) VALUES (?, ?)");
  const batch = db.transaction((rows: [string, string][]) => rows.forEach((r) => ins.run(...r)));
  batch([
    ["a", "session.started"],
    ["b", "tool.succeeded"],
    ["a", "session.started"], // duplicate → ignored
    ["c", "session.ended"],
  ]);
  const rows = db.query("SELECT seq, id FROM events ORDER BY seq").all() as { seq: number; id: string }[];
  // FINDING: an ignored duplicate still consumes an AUTOINCREMENT value → seq has gaps (1,2,4).
  // Relay cursors must treat seq as monotonic, not dense. Check dedup before insert if gaps matter.
  expect(rows).toEqual([
    { seq: 1, id: "a" },
    { seq: 2, id: "b" },
    { seq: 4, id: "c" },
  ]);
  // cursor read works with gaps
  expect(db.query("SELECT id FROM events WHERE seq > ? ORDER BY seq").all(1)).toEqual([{ id: "b" }, { id: "c" }]);

  // without AUTOINCREMENT (plain INTEGER PRIMARY KEY = rowid): no gap after ignored duplicate
  db.run("CREATE TABLE events2 (seq INTEGER PRIMARY KEY, id TEXT UNIQUE NOT NULL)");
  const ins2 = db.prepare("INSERT OR IGNORE INTO events2 (id) VALUES (?)");
  ["a", "b", "a", "c"].forEach((id) => ins2.run(id));
  expect(db.query("SELECT seq FROM events2 ORDER BY seq").all()).toEqual([{ seq: 1 }, { seq: 2 }, { seq: 3 }]);
  db.close();
});

test("Bun.build: bundles a React app without Vite", async () => {
  const result = await Bun.build({
    entrypoints: [resolve(import.meta.dir, "app/main.tsx")],
    outdir: mkdtempSync(`${tmpdir()}/spike-build-`),
    minify: true,
    define: { "process.env.NODE_ENV": '"production"' },
  });
  expect(result.success).toBe(true);
  expect(result.outputs.length).toBe(1);
  const js = await result.outputs[0]!.text();
  expect(js).toContain("spike dashboard");
  console.log(`bundle size: ${(js.length / 1024).toFixed(1)} KiB`);
});
