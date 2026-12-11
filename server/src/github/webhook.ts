// POST /webhooks/github – signature-checked GitHub webhooks (E15).
import { timingSafeEqual } from "node:crypto";
import type { App } from "../app.ts";
import { error, json, readBody } from "../http.ts";
import { branchCreatedEvent, issueEvents, projectOf, pullEvents, pushEvent, type GhContext, type Mapped } from "./map.ts";

export function verifySignature(secret: string, body: string, header: string | null): boolean {
  if (!header?.startsWith("sha256=")) return false;
  const expected = new Bun.CryptoHasher("sha256", secret).update(body).digest("hex");
  const got = header.slice("sha256=".length);
  if (got.length !== expected.length) return false;
  return timingSafeEqual(Buffer.from(got), Buffer.from(expected));
}

export function githubWebhookRoute(app: App, opts: { secret: string | null; repo: string | null }) {
  return async (req: Request, url: URL) => {
    if (url.pathname !== "/webhooks/github") return undefined;
    if (req.method !== "POST") return error(405, "method not allowed");
    if (!opts.secret) return error(503, "webhooks not configured");
    const body = await readBody(req, 5 * 1024 * 1024);
    if (!verifySignature(opts.secret, body, req.headers.get("x-hub-signature-256"))) return error(401, "bad signature");

    const kind = req.headers.get("x-github-event") ?? "";
    const delivery = req.headers.get("x-github-delivery") ?? crypto.randomUUID();
    if (kind === "ping") return json({ ok: true });

    let p: Record<string, any>;
    try {
      p = JSON.parse(body);
    } catch {
      return error(400, "invalid json");
    }
    const project = projectOf(p.repository?.html_url);
    const allowed = opts.repo ? projectOf(`https://github.com/${opts.repo}`) : null;
    if (!project || !allowed || project !== allowed) return json({ ignored: "repository not configured" }, 202);

    const ctx: GhContext = { db: app.ctx.db, project, now: app.ctx.now() };
    let mapped: Mapped[] = [];
    switch (kind) {
      case "issues":
        if (p.issue) mapped = issueEvents(ctx, p.issue);
        break;
      case "pull_request":
        if (p.pull_request) mapped = pullEvents(ctx, p.pull_request);
        break;
      case "push":
        mapped = pushEvent(ctx, p);
        break;
      case "create":
        mapped = branchCreatedEvent(ctx, p, delivery);
        break;
      default:
        return json({ ignored: kind }, 202);
    }
    let stored = 0;
    for (const m of mapped) stored += app.ingest(app.ctx, null, [m.event], m.person).stored.filter((s) => !s.duplicate).length;
    return json({ ok: true, stored });
  };
}
