// Dashboard routes: GitHub OAuth login (E11), cookie-authenticated API, WebSocket, static app.
import type { Server } from "bun";
import { z } from "zod";
import { readEvents, headSeq, getLastVisit, setLastVisit } from "../store.ts";
import type { App, WsData } from "../app.ts";
import {
  WEB_COOKIE,
  cookieValue,
  createIdentity,
  createWebSession,
  deleteWebSession,
  getPersonByLogin,
  personByWebSession,
  rotateIdentityToken,
  type Person,
} from "../auth.ts";
import type { Config } from "../config.ts";
import { HttpError, error, json, readJson } from "../http.ts";
import { issueMappingRate } from "../maintenance.ts";
import { presence } from "../presence.ts";
import { closedIssues, issueDetail, openIssues, sessionDetail } from "../views.ts";
import { assignIssueManually } from "../rules/issue-mapping.ts";
import type { DashboardServerMessage } from "@amp/shared";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;
export type StaticAssets = { html: string; js: string; css: string; fonts?: Record<string, Uint8Array<ArrayBuffer>> };

const OAUTH_STATE_COOKIE = "amp_oauth_state";

const IDENTITY_ONLY = "";

export function dashboardRoutes(app: App, cfg: Config, assets: () => StaticAssets, opts: { fetch?: Fetch } = {}) {
  const db = app.ctx.db;
  const f = opts.fetch ?? ((u, i) => fetch(u, i));
  const secure = cfg.publicUrl.startsWith("https://");
  const origin = new URL(cfg.publicUrl).origin;

  const cookie = (name: string, value: string, maxAge: number) =>
    `${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAge}${secure ? "; Secure" : ""}`;

  const me = (req: Request): Person => {
    const p = personByWebSession(db, cookieValue(req, WEB_COOKIE), app.ctx.now());
    if (!p) throw new HttpError(401, "login required");
    return p;
  };
  /** CSRF protection for cookie-authenticated writes and the WebSocket. */
  const sameOrigin = (req: Request) => {
    const o = req.headers.get("origin");
    if (o !== origin) throw new HttpError(403, "bad origin");
  };

  return async (req: Request, url: URL, server: Server<WsData> | null) => {
    const p = url.pathname;

    // ---- static app ----
    if (req.method === "GET" && (p === "/" || p === "/index.html")) {
      return new Response(assets().html, {
        headers: {
          "content-type": "text/html; charset=utf-8",
          "content-security-policy": "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'",
        },
      });
    }
    if (req.method === "GET" && p === "/app.js") return new Response(assets().js, { headers: { "content-type": "text/javascript; charset=utf-8" } });
    if (req.method === "GET" && p === "/app.css") return new Response(assets().css, { headers: { "content-type": "text/css; charset=utf-8" } });
    const font = req.method === "GET" ? /^\/fonts\/([a-z-]+\.woff2)$/.exec(p) : null;
    const fontData = font ? assets().fonts?.[font[1]!] : undefined;
    if (fontData) return new Response(fontData, { headers: { "content-type": "font/woff2", "cache-control": "public, max-age=604800" } });

    // ---- login ----
    if (p === "/auth/github/login") {
      if (!cfg.github.clientId) return error(503, "GitHub login not configured");
      const state = crypto.randomUUID();
      const u = new URL("https://github.com/login/oauth/authorize");
      u.searchParams.set("client_id", cfg.github.clientId);
      u.searchParams.set("redirect_uri", `${cfg.publicUrl}/auth/github/callback`);
      u.searchParams.set("state", state);
      u.searchParams.set("scope", IDENTITY_ONLY);
      u.searchParams.set("allow_signup", "false");
      return new Response(null, { status: 302, headers: { location: u.toString(), "set-cookie": cookie(OAUTH_STATE_COOKIE, state, 600) } });
    }
    if (p === "/auth/github/callback") {
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      if (!code || !state || state !== cookieValue(req, OAUTH_STATE_COOKIE)) return error(400, "invalid login state");
      if (!cfg.github.clientId || !cfg.github.clientSecret) return error(503, "GitHub login not configured");
      const tok = await f("https://github.com/login/oauth/access_token", {
        method: "POST",
        headers: { accept: "application/json", "content-type": "application/json" },
        body: JSON.stringify({ client_id: cfg.github.clientId, client_secret: cfg.github.clientSecret, code, redirect_uri: `${cfg.publicUrl}/auth/github/callback` }),
        signal: AbortSignal.timeout(10_000),
      });
      const t = (await tok.json().catch(() => ({}))) as { access_token?: string };
      if (!t.access_token) return loginRedirect("failed");
      const userRes = await f("https://api.github.com/user", {
        headers: { authorization: `Bearer ${t.access_token}`, accept: "application/vnd.github+json", "user-agent": "amp-relay" },
        signal: AbortSignal.timeout(10_000),
      });
      const user = (await userRes.json().catch(() => ({}))) as { login?: string };
      // the GitHub user token is not stored
      return finishLogin(user.login);
    }
    if (p === "/auth/dev" && cfg.devLogin) return finishLogin(url.searchParams.get("login") ?? undefined);
    if (p === "/auth/logout" && req.method === "POST") {
      sameOrigin(req);
      const t = cookieValue(req, WEB_COOKIE);
      if (t) deleteWebSession(db, t);
      return json({ ok: true }, 200, { "set-cookie": cookie(WEB_COOKIE, "", 0) });
    }

    // ---- WebSocket (read-only live feed) ----
    if (p === "/ws") {
      sameOrigin(req);
      const person = me(req);
      if (server?.upgrade(req, { data: { person: person.github_login, personId: person.id } })) return null;
      return error(400, "websocket upgrade failed");
    }

    // ---- dashboard API ----
    if (p === "/api/me" && req.method === "GET") {
      const person = me(req);
      const msg: DashboardServerMessage = { kind: "hello", person: person.github_login, last_visit_seq: getLastVisit(db, person.id), head_seq: headSeq(db) };
      return json({ ...msg, name: person.name });
    }
    if (p === "/api/presence" && req.method === "GET") {
      me(req);
      return json(presence(db, app.ctx.now()));
    }
    if (p === "/api/feed" && req.method === "GET") {
      me(req);
      const after = Math.max(0, Number(url.searchParams.get("after") ?? 0) || 0);
      const limit = Math.min(1000, Math.max(1, Number(url.searchParams.get("limit") ?? 500) || 500));
      return json(readEvents(db, after, limit));
    }
    if (p === "/api/stats" && req.method === "GET") {
      me(req);
      // team level only, no per-person numbers (10_Arbeitsregeln: no ranking of individuals)
      return json({ issue_mapping_7d: issueMappingRate(db, 7, app.ctx.now()) });
    }
    if (p === "/api/issues" && req.method === "GET") {
      me(req);
      const rows = db.query("SELECT project, number, title, state, assignees, updated_at FROM issues ORDER BY updated_at DESC LIMIT 500").all() as {
        assignees: string;
      }[];
      return json(rows.map((r) => ({ ...r, assignees: JSON.parse(r.assignees) as string[] })));
    }
    // ---- issue view and agent detail (#33): history from the database, the browser only holds recent events ----
    if (p === "/api/issues/open" && req.method === "GET") {
      me(req);
      return json(openIssues(db, app.ctx.now()));
    }
    if (p === "/api/issues/closed" && req.method === "GET") {
      me(req);
      return json(closedIssues(db, app.ctx.now()));
    }
    const withTools = url.searchParams.get("tools") === "1";
    const oneIssue = /^\/api\/issues\/([1-9]\d{0,8})$/.exec(p);
    if (oneIssue && req.method === "GET") {
      me(req);
      const d = issueDetail(db, Number(oneIssue[1]), withTools, app.ctx.now());
      return d ? json(d) : error(404, "unknown issue");
    }
    const oneSession = /^\/api\/sessions\/([\w-]{1,100})$/.exec(p);
    if (oneSession && req.method === "GET") {
      me(req);
      const d = sessionDetail(db, oneSession[1]!, withTools, app.ctx.now());
      return d ? json(d) : error(404, "unknown session");
    }
    if (p === "/api/visit" && req.method === "POST") {
      sameOrigin(req);
      const person = me(req);
      const b = z.strictObject({ seq: z.number().int().nonnegative() }).safeParse(await readJson(req, 1024));
      if (!b.success) return error(400, "invalid");
      setLastVisit(db, person.id, Math.min(b.data.seq, headSeq(db)), app.ctx.now());
      return json({ last_visit_seq: getLastVisit(db, person.id) });
    }
    const assign = /^\/api\/sessions\/([\w-]{1,100})\/issue$/.exec(p);
    if (assign && req.method === "POST") {
      sameOrigin(req);
      const person = me(req);
      const b = z.strictObject({ issue: z.number().int().positive().nullable() }).safeParse(await readJson(req, 1024));
      if (!b.success) return error(400, "invalid");
      // only the owner of the session may correct its issue (one click, E13)
      const owner = db
        .query("SELECT i.person_id FROM sessions s JOIN identities i ON i.id = s.identity_id WHERE s.session_id = ?")
        .get(assign[1]!) as { person_id: number } | null;
      if (!owner || owner.person_id !== person.id) return error(403, "not your session");
      assignIssueManually(db, assign[1]!, b.data.issue);
      return json({ ok: true });
    }

    // ---- own identities + install command (A4) ----
    if (p === "/api/my/identities" && req.method === "GET") {
      const person = me(req);
      return json(db.query("SELECT name, revoked, created_at FROM identities WHERE person_id = ? ORDER BY name").all(person.id));
    }
    if (p === "/api/my/identities" && req.method === "POST") {
      sameOrigin(req);
      const person = me(req);
      const b = z.strictObject({ suffix: z.string().regex(/^[a-z0-9-]{1,20}$/), replace: z.boolean().optional() }).safeParse(await readJson(req, 1024));
      if (!b.success) return error(400, "suffix: lowercase letters, digits, dashes");
      const name = `${person.github_login.toLowerCase()}-${b.data.suffix}`;
      const exists = db.query("SELECT person_id FROM identities WHERE name = ?").get(name) as { person_id: number } | null;
      if (exists && exists.person_id !== person.id) return error(409, "name taken");
      // replacing cuts off a running connector, so it has to be asked for explicitly (#14)
      if (exists && b.data.replace !== true) return error(409, "identity exists: send replace=true to replace its token");
      const token = exists ? rotateIdentityToken(db, name) : createIdentity(db, person.github_login, name).token;
      return json({ identity: name, token, relay: cfg.publicUrl });
    }
    return undefined;
  };

  function loginRedirect(reason: "not-enabled" | "failed"): Response {
    return new Response(null, { status: 302, headers: [["location", `/?login=${reason}`], ["set-cookie", cookie(OAUTH_STATE_COOKIE, "", 0)]] });
  }

  function finishLogin(login: string | undefined): Response {
    const person = login ? getPersonByLogin(db, login) : null;
    // a page the person understands instead of a JSON error (#15); nothing about the account is put in the URL
    if (!person || !person.enabled) return loginRedirect("not-enabled");
    const token = createWebSession(db, person.id, app.ctx.now());
    return new Response(null, {
      status: 302,
      headers: [
        ["location", "/"],
        ["set-cookie", cookie(WEB_COOKIE, token, 14 * 86400)],
        ["set-cookie", cookie(OAUTH_STATE_COOKIE, "", 0)],
      ],
    });
  }
}
