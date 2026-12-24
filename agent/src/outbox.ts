import { mkdirSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync, renameSync } from "node:fs";
import { spawn } from "node:child_process";
import { join } from "node:path";
import { MAX_BATCH, PostEventsResponseSchema, type ClientEvent } from "@amp/shared";
import { storeContexts } from "./context.ts";
import { paths } from "./paths.ts";
import { selfEntry } from "./version.ts";

const MAX_OUTBOX_FILES = 20_000;
const LOCK_STALE_MS = 30_000;

export function enqueue(events: ClientEvent[]): void {
  if (!events.length) return;
  const dir = paths.outbox();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (readdirSync(dir).length > MAX_OUTBOX_FILES) return;
  for (const [i, e] of events.entries()) {
    const sortableName = `${Date.parse(e.ts).toString().padStart(14, "0")}-${String(i).padStart(4, "0")}-${e.id}.json`;
    const tmp = join(dir, `.${sortableName}.tmp`);
    writeFileSync(tmp, JSON.stringify(e), { mode: 0o600 });
    renameSync(tmp, join(dir, sortableName));
  }
}

export function pending(): string[] {
  try {
    return readdirSync(paths.outbox())
      .filter((f) => f.endsWith(".json") && !f.startsWith("."))
      .sort();
  } catch {
    return [];
  }
}

export type FlushResult = { sent: number; rejected: number; remaining: number; error?: string };

export async function flush(relayUrl: string, token: string, budgetMs = 300): Promise<FlushResult> {
  const deadline = Date.now() + budgetMs;
  const dir = paths.outbox();
  let sent = 0;
  let rejected = 0;
  for (;;) {
    const files = pending().slice(0, MAX_BATCH);
    if (!files.length) return { sent, rejected, remaining: 0 };
    const left = deadline - Date.now();
    if (left <= 0) return { sent, rejected, remaining: pending().length };

    const events: ClientEvent[] = [];
    const byId = new Map<string, string>();
    for (const f of files) {
      try {
        const e = JSON.parse(readFileSync(join(dir, f), "utf8")) as ClientEvent;
        events.push(e);
        byId.set(e.id, f);
      } catch {
        rmSync(join(dir, f), { force: true });
      }
    }
    if (!events.length) continue;

    let res: Response;
    try {
      res = await fetch(new URL("/api/events?context=1", relayUrl), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(Math.max(50, left)),
      });
    } catch (e) {
      return { sent, rejected, remaining: pending().length, error: (e as Error).name };
    }

    if (res.status === 400) {
      for (const e of events) {
        const outcome = await sendSingle(relayUrl, token, e, deadline);
        if (outcome === "retry later") return { sent, rejected, remaining: pending().length, error: "isolating bad event" };
        rmSync(join(dir, byId.get(e.id)!), { force: true });
        if (outcome === "stored") sent++;
        else rejected++;
      }
      continue;
    }
    if (!res.ok) return { sent, rejected, remaining: pending().length, error: `http ${res.status}` };

    const body = PostEventsResponseSchema.safeParse(await res.json().catch(() => null));
    if (!body.success) return { sent, rejected, remaining: pending().length, error: "bad response" };
    storeContexts(body.data.contexts ?? []);
    for (const s of body.data.stored) {
      const f = byId.get(s.id);
      if (f) rmSync(join(dir, f), { force: true });
      sent++;
    }
    for (const r of body.data.rejected) {
      const f = byId.get(r.id);
      if (f) rmSync(join(dir, f), { force: true });
      rejected++;
    }
  }
}

type SingleOutcome = "stored" | "rejected for good" | "retry later";

async function sendSingle(relayUrl: string, token: string, e: ClientEvent, deadline: number): Promise<SingleOutcome> {
  const left = deadline - Date.now();
  if (left <= 0) return "retry later";
  try {
    const res = await fetch(new URL("/api/events", relayUrl), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ events: [e] }),
      signal: AbortSignal.timeout(Math.max(50, left)),
    });
    if (res.status === 400) return "rejected for good";
    if (!res.ok) return "retry later";
    const body = PostEventsResponseSchema.safeParse(await res.json());
    if (!body.success) return "retry later";
    return body.data.stored.length > 0 ? "stored" : "rejected for good";
  } catch {
    return "retry later";
  }
}

const lockPath = () => join(paths.outbox(), ".flush.lock");

export function backgroundFlushRunning(now = Date.now()): boolean {
  try {
    return now - statSync(lockPath()).mtimeMs < LOCK_STALE_MS;
  } catch {
    return false;
  }
}

export function spawnBackgroundFlush(): boolean {
  if (process.env.AMP_NO_BACKGROUND_FLUSH === "1" || backgroundFlushRunning()) return false;
  try {
    const child = spawn(process.execPath, [selfEntry(), "flush", "--background"], {
      detached: true,
      stdio: "ignore",
      env: process.env,
    });
    child.on("error", () => {});
    child.unref();
    return true;
  } catch {
    return false;
  }
}

const removeStaleLock = () => rmSync(lockPath(), { force: true });

function takeLock(): boolean {
  mkdirSync(paths.outbox(), { recursive: true, mode: 0o700 });
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      writeFileSync(lockPath(), String(process.pid), { flag: "wx", mode: 0o600 });
      return true;
    } catch {
      if (backgroundFlushRunning()) return false;
      removeStaleLock();
    }
  }
  return false;
}

export async function backgroundFlush(relayUrl: string, token: string, maxMs = 60_000): Promise<FlushResult | null> {
  if (!takeLock()) return null;
  try {
    const end = Date.now() + maxMs;
    let delay = 500;
    for (;;) {
      const r = await flush(relayUrl, token, 10_000);
      try {
        const t = new Date();
        utimesSync(lockPath(), t, t);
      } catch {}
      if (r.remaining === 0 || Date.now() + delay > end) return r;
      await Bun.sleep(delay);
      delay = Math.min(delay * 2, 10_000);
    }
  } finally {
    rmSync(lockPath(), { force: true });
  }
}
