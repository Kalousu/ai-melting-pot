// Relay entry point: one Bun process, one SQLite file (E10). Caddy terminates HTTPS in front (E11).
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createApp, type WsData } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";

const cfg = loadConfig();
mkdirSync(dirname(cfg.dbPath), { recursive: true });
const db = openDb(cfg.dbPath);

let server: ReturnType<typeof Bun.serve<WsData>> | null = null;
const app = createApp({
  db,
  publish: (events) => {
    for (const e of events) server?.publish("events", JSON.stringify({ kind: "event", event: e }));
  },
});

server = Bun.serve<WsData>({
  port: cfg.port,
  hostname: "127.0.0.1", // only reachable through the reverse proxy
  fetch: (req, srv) => app.fetch(req, srv),
  websocket: {
    open(ws) {
      ws.subscribe("events");
    },
    message() {
      // dashboard is read-only over WebSocket in Phase 1
    },
  },
});

console.log(`relay listening on http://127.0.0.1:${server.port} (public ${cfg.publicUrl})`);
