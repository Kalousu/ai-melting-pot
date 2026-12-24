// Polling every few minutes as a safety net for missed webhooks (E15). Read-only token, one repo.
import type { App } from "../app.ts";
import { issueEvents, projectOf, pullEvents, type GhContext, type GhIssue, type GhPull } from "./map.ts";

export type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

const KV_SINCE = "github.poll.since";
const WATERMARK_OVERLAP_MS = 60_000;

export async function pollOnce(app: App, opts: { token: string; repo: string; fetch?: Fetch; api?: string; maxPages?: number }): Promise<{ issues: number; pulls: number; stored: number }> {
  const f = opts.fetch ?? ((u, i) => fetch(u, i));
  const api = opts.api ?? "https://api.github.com";
  const project = projectOf(`https://github.com/${opts.repo}`);
  if (!project) throw new Error("invalid GITHUB_REPO");
  const db = app.ctx.db;
  const since = (db.query("SELECT value FROM kv WHERE key = ?").get(KV_SINCE) as { value: string } | null)?.value;
  const started = app.ctx.now();
  const ctx: GhContext = { db, project, now: started };
  const headers = {
    authorization: `Bearer ${opts.token}`,
    accept: "application/vnd.github+json",
    "x-github-api-version": "2022-11-28",
    "user-agent": "amp-relay",
  };
  const get = async <T>(path: string): Promise<T> => {
    const res = await f(`${api}${path}`, { headers, signal: AbortSignal.timeout(15_000) });
    if (!res.ok) throw new Error(`github ${res.status} for ${path.split("?")[0]}`);
    return (await res.json()) as T;
  };

  let stored = 0;
  const ingest = (mapped: ReturnType<typeof issueEvents>) => {
    for (const m of mapped) stored += app.ingest(app.ctx, null, [m.event], m.person).stored.filter((s) => !s.duplicate).length;
  };

  // issues endpoint also returns PRs; those are skipped in issueEvents
  let issues = 0;
  for (let page = 1; page <= (opts.maxPages ?? 5); page++) {
    const q = new URLSearchParams({ state: "all", per_page: "100", page: String(page), sort: "updated", direction: "asc" });
    if (since) q.set("since", since);
    const list = await get<GhIssue[]>(`/repos/${opts.repo}/issues?${q}`);
    for (const i of list) ingest(issueEvents(ctx, i));
    issues += list.length;
    if (list.length < 100) break;
  }

  // PRs: newest updated first, stop when older than watermark
  let pulls = 0;
  outer: for (let page = 1; page <= (opts.maxPages ?? 5); page++) {
    const q = new URLSearchParams({ state: "all", per_page: "50", page: String(page), sort: "updated", direction: "desc" });
    const list = await get<GhPull[]>(`/repos/${opts.repo}/pulls?${q}`);
    for (const pr of list) {
      if (since && pr.updated_at < since) break outer;
      ingest(pullEvents(ctx, pr));
      pulls++;
    }
    if (list.length < 50) break;
  }

  // watermark with overlap so nothing between "list" and "now" is lost
  const next = new Date(started.getTime() - WATERMARK_OVERLAP_MS).toISOString();
  db.query("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value").run(KV_SINCE, next);
  return { issues, pulls, stored };
}

export function startPolling(app: App, opts: { token: string; repo: string; minutes: number }): () => void {
  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      await pollOnce(app, opts);
    } catch (e) {
      console.error("github poll failed:", (e as Error).message);
    } finally {
      running = false;
    }
  };
  void tick();
  const t = setInterval(tick, Math.max(1, opts.minutes) * 60_000);
  return () => clearInterval(t);
}
