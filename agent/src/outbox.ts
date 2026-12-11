// Local outbox (V1): every event is written to disk first, then sent with a short timeout.
// One file per event → safe with many concurrent hook processes. The relay dedups by id.
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync, renameSync } from "node:fs";
import { join } from "node:path";
import { MAX_BATCH, PostEventsResponseSchema, type ClientEvent } from "@amp/shared";
import { paths } from "./paths.ts";

const MAX_OUTBOX_FILES = 20_000; // hard cap so a long outage cannot fill the disk

export function enqueue(events: ClientEvent[]): void {
  if (!events.length) return;
  const dir = paths.outbox();
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  if (readdirSync(dir).length > MAX_OUTBOX_FILES) return; // drop newest rather than grow without bound
  for (const [i, e] of events.entries()) {
    // sortable name: timestamp + position in this call keeps the original order on flush
    const name = `${Date.parse(e.ts).toString().padStart(14, "0")}-${String(i).padStart(4, "0")}-${e.id}.json`;
    const tmp = join(dir, `.${name}.tmp`);
    writeFileSync(tmp, JSON.stringify(e), { mode: 0o600 });
    renameSync(tmp, join(dir, name));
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

/** Sends pending events in batches until empty, a failure, or the time budget is used. */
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
        rmSync(join(dir, f), { force: true }); // unreadable or already flushed by a parallel hook
      }
    }
    if (!events.length) continue;

    let res: Response;
    try {
      res = await fetch(new URL("/api/events", relayUrl), {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
        body: JSON.stringify({ events }),
        signal: AbortSignal.timeout(Math.max(50, left)),
      });
    } catch (e) {
      return { sent, rejected, remaining: pending().length, error: (e as Error).name };
    }

    if (res.status === 400) {
      // The batch contains something the relay can never accept (e.g. schema drift).
      // Send one by one so a single bad event cannot block the whole outbox.
      for (const e of events) {
        const ok = await sendSingle(relayUrl, token, e, deadline);
        if (ok === null) return { sent, rejected, remaining: pending().length, error: "isolating bad event" };
        rmSync(join(dir, byId.get(e.id)!), { force: true });
        if (ok) sent++;
        else rejected++;
      }
      continue;
    }
    if (!res.ok) return { sent, rejected, remaining: pending().length, error: `http ${res.status}` };

    const body = PostEventsResponseSchema.safeParse(await res.json().catch(() => null));
    if (!body.success) return { sent, rejected, remaining: pending().length, error: "bad response" };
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

/** true = stored, false = permanently rejected, null = try again later. */
async function sendSingle(relayUrl: string, token: string, e: ClientEvent, deadline: number): Promise<boolean | null> {
  const left = deadline - Date.now();
  if (left <= 0) return null;
  try {
    const res = await fetch(new URL("/api/events", relayUrl), {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${token}` },
      body: JSON.stringify({ events: [e] }),
      signal: AbortSignal.timeout(Math.max(50, left)),
    });
    if (res.status === 400) return false;
    if (!res.ok) return null;
    const body = PostEventsResponseSchema.safeParse(await res.json());
    if (!body.success) return null;
    return body.data.stored.length > 0;
  } catch {
    return null;
  }
}
