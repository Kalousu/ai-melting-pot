// Relay entry point: one Bun process, one SQLite file (E10). Caddy terminates HTTPS in front (E11).
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { createApp, type WsData } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { startPolling } from "./github/poll.ts";
import { startMaintenance } from "./maintenance.ts";
import { githubWebhookRoute } from "./github/webhook.ts";
import { buildAssets } from "./web/assets.ts";
import { dashboardRoutes } from "./web/routes.ts";

const cfg = loadConfig();
mkdirSync(dirname(cfg.dbPath), { recursive: true });
const db = openDb(cfg.dbPath);
startMaintenance(db, cfg.retentionDays);

let server: ReturnType<typeof Bun.serve<WsData>> | null = null;
const app = createApp({
  db,
  publish: (events) => {
    for (const e of events) server?.publish("events", JSON.stringify({ kind: "event", event: e }));
  },
});

app.use(githubWebhookRoute(app, { secret: cfg.github.webhookSecret, repo: cfg.github.repo }));
const assets = await buildAssets();
app.use(dashboardRoutes(app, cfg, () => assets));
if (cfg.devLogin) console.log("DEV LOGIN enabled: /auth/dev?login=<github-login> (localhost only)");
if (cfg.github.token && cfg.github.repo) {
  startPolling(app, { token: cfg.github.token, repo: cfg.github.repo, minutes: cfg.github.pollMinutes });
} else {
  console.log("github polling off (GITHUB_TOKEN / GITHUB_REPO not set)");
}

const REVERSE_PROXY_ONLY = "127.0.0.1";
const ignoreBrowserMessages = () => {};
server = Bun.serve<WsData>({
  port: cfg.port,
  hostname: REVERSE_PROXY_ONLY,
  fetch: (req, srv) => app.fetch(req, srv),
  websocket: {
    open(ws) {
      ws.subscribe("events");
    },
    message: ignoreBrowserMessages,
  },
});

console.log(`relay listening on http://${REVERSE_PROXY_ONLY}:${server.port} (public ${cfg.publicUrl})`);
