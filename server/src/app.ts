import type { Database } from "bun:sqlite";
import type { Server, ServerWebSocket } from "bun";
import { EventsPageQuerySchema, LIMITS, PostEventsRequestSchema, type ClientEvent, type StoredEvent } from "@amp/shared";
import { bearer, identityByToken, type Identity } from "./auth.ts";
import { contextsFor, teamState } from "./context.ts";
import { HttpError, RateLimiter, error, json, readJson, securityHeaders } from "./http.ts";
import { applyIssueMapping } from "./rules/issue-mapping.ts";
import { editedFiles, recordChange } from "./rules/overlaps.ts";
import { evaluateThresholds } from "./rules/thresholds.ts";
import { advanceCursor, appendEvents, getCursor, markNeedsHelp, readEvents } from "./store.ts";
import { z } from "zod";

export type WsData = { person: string; personId: number };

type NotMine = undefined;
type UpgradedToWebSocket = null;
type RouteResult = Response | NotMine | UpgradedToWebSocket;
export type Route = (req: Request, url: URL, server: Server<WsData> | null) => Promise<RouteResult> | RouteResult;

export type AppContext = {
  db: Database;
  now: () => Date;
  publish: (events: StoredEvent[]) => void;
};

export type App = {
  ctx: AppContext;
  fetch: (req: Request, server?: Server<WsData> | null) => Promise<Response | undefined>;
  use: (route: Route) => void;
  ingest: typeof ingest;
};

function ingest(ctx: AppContext, identity: Identity | null, drafts: Parameters<typeof appendEvents>[2], person?: string | null) {
  const res = appendEvents(ctx.db, identity, drafts, person === undefined ? (identity?.person ?? null) : person);
  applyIssueMapping(ctx.db, res.fresh);
  const alerts = evaluateThresholds(ctx.db, res.fresh, ctx.now());
  const fresh = [...res.fresh];
  if (alerts.length) {
    const a = appendEvents(ctx.db, identity, alerts, identity?.person ?? null);
    for (const e of a.fresh) if (e.session_id) markNeedsHelp(ctx.db, e.session_id);
    fresh.push(...a.fresh);
  }
  const overlaps = editedFiles(ctx.db, res.fresh).flatMap(({ change, event }) => recordChange(ctx.db, change, ctx.now(), event.session_id));
  if (overlaps.length) fresh.push(...appendEvents(ctx.db, identity, overlaps, identity?.person ?? null).fresh);
  if (fresh.length) ctx.publish(fresh);
  return res;
}

const REQUESTS_PER_MINUTE = 1200;
const StateQuerySchema = z.strictObject({
  project: z.string().min(1).max(LIMITS.path),
  issue: z.coerce.number().int().positive().nullable().default(null),
  branch: z.string().max(LIMITS.shortText).nullable().default(null),
});
const CursorBodySchema = z.strictObject({ seq: z.number().int().nonnegative() });

export function createApp(opts: { db: Database; now?: () => Date; publish?: (e: StoredEvent[]) => void }): App {
  const ctx: AppContext = { db: opts.db, now: opts.now ?? (() => new Date()), publish: opts.publish ?? (() => {}) };
  const limiter = new RateLimiter(REQUESTS_PER_MINUTE, 60_000);
  const routes: Route[] = [];

  const requireIdentity = (req: Request): Identity => {
    const id = identityByToken(ctx.db, bearer(req));
    if (!id) throw new HttpError(401, "invalid or revoked token");
    if (!limiter.allow(`id:${id.id}`)) throw new HttpError(429, "rate limited");
    return id;
  };

  routes.push(async (req, url) => {
    if (url.pathname === "/healthz") return json({ ok: true });

    if (url.pathname === "/api/events" && req.method === "POST") {
      const identity = requireIdentity(req);
      const parsed = PostEventsRequestSchema.safeParse(await readJson(req));
      if (!parsed.success) return error(400, "invalid events: " + parsed.error.issues.slice(0, 3).map((i) => `${i.path.join(".")}: ${i.message}`).join("; "));
      const res = ingest(ctx, identity, parsed.data.events as ClientEvent[]);
      const connectorUnderstandsContext = url.searchParams.get("context") === "1";
      const contexts = connectorUnderstandsContext ? { contexts: contextsFor(ctx.db, identity, parsed.data.events.map((e) => e.session_id), ctx.now()) } : {};
      return json({ stored: res.stored, rejected: res.rejected, ...contexts });
    }

    if (url.pathname === "/api/events" && req.method === "GET") {
      requireIdentity(req);
      const q = EventsPageQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      if (!q.success) return error(400, "invalid query");
      return json(readEvents(ctx.db, q.data.after, q.data.limit));
    }

    if (url.pathname === "/api/state" && req.method === "GET") {
      const identity = requireIdentity(req);
      const q = StateQuerySchema.safeParse(Object.fromEntries(url.searchParams));
      if (!q.success) return error(400, "invalid query");
      return json(teamState(ctx.db, identity, q.data, ctx.now()));
    }

    if (url.pathname === "/api/cursor") {
      const identity = requireIdentity(req);
      if (req.method === "GET") return json({ last_seq: getCursor(ctx.db, identity.id) });
      if (req.method === "POST") {
        const b = CursorBodySchema.safeParse(await readJson(req));
        if (!b.success) return error(400, "invalid cursor");
        return json({ last_seq: advanceCursor(ctx.db, identity.id, b.data.seq) });
      }
    }

    const control = /^\/api\/sessions\/([\w-]{1,100})\/control$/.exec(url.pathname);
    if (control && req.method === "GET") {
      const identity = requireIdentity(req);
      const s = ctx.db.query("SELECT identity_id, paused FROM sessions WHERE session_id = ?").get(control[1]!) as
        | { identity_id: number; paused: number }
        | null;
      return json({ paused: !!s && s.identity_id === identity.id && s.paused === 1 });
    }
    return undefined;
  });

  const app: App = {
    ctx,
    use: (r) => routes.push(r),
    ingest,
    async fetch(req, server = null) {
      const url = new URL(req.url);
      const ip = clientIp(req, server);
      if (!url.pathname.startsWith("/ws") && !limiter.allow(`ip:${ip}`)) return withHeaders(error(429, "rate limited"));
      try {
        for (const r of routes) {
          const res = await r(req, url, server);
          const upgradedToWebSocket = res === null;
          if (upgradedToWebSocket) return undefined;
          if (res !== undefined) return withHeaders(res);
        }
        return withHeaders(error(404, "not found"));
      } catch (e) {
        if (e instanceof HttpError) return withHeaders(error(e.status, e.message));
        console.error("request failed", url.pathname, e);
        return withHeaders(error(500, "internal error"));
      }
    },
  };
  return app;
}

export function clientIp(req: Request, server: Server<WsData> | null): string {
  const direct = server?.requestIP(req)?.address ?? "local";
  const loopback = direct === "127.0.0.1" || direct === "::1" || direct === "::ffff:127.0.0.1" || direct === "local";
  if (!loopback) return direct;
  const fwd = req.headers.get("x-forwarded-for")?.split(",")[0]?.trim();
  return fwd && fwd.length <= 64 ? fwd : direct;
}

function withHeaders(res: Response): Response {
  for (const [k, v] of Object.entries(securityHeaders)) if (!res.headers.has(k)) res.headers.set(k, v);
  return res;
}

export type DashboardSocket = ServerWebSocket<WsData>;
