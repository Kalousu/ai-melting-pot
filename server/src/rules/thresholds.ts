// Error thresholds (requirement 6): fixed rules over stored tool.failed events.
// Stateless: counts from the event table, so it survives restarts and late outbox replays.
import type { Database } from "bun:sqlite";
import { SCHEMA_VERSION, type DraftEvent, type StoredEvent } from "@amp/shared";

export const THRESHOLDS = {
  sameError: { count: 3, windowS: 15 * 60 },
  errorBurst: { count: 5, windowS: 5 * 60 },
} as const;

const NOT_INTERRUPT = "coalesce(json_extract(body, '$.payload.is_interrupt'), 0) = 0";
const iso = (ms: number) => new Date(ms).toISOString();

export function evaluateThresholds(db: Database, fresh: StoredEvent[], now = new Date()): DraftEvent[] {
  const out: DraftEvent[] = [];
  const countSame = db.query(
    `SELECT count(*) AS n FROM events
     WHERE session_id = ? AND type = 'tool.failed' AND ts >= ? AND ts <= ? AND ${NOT_INTERRUPT}
       AND json_extract(body, '$.payload.error_signature') = ?`,
  );
  const countAll = db.query(
    `SELECT count(*) AS n FROM events WHERE session_id = ? AND type = 'tool.failed' AND ts >= ? AND ts <= ? AND ${NOT_INTERRUPT}`,
  );
  const recentAlert = db.query(
    `SELECT 1 FROM events WHERE session_id = ? AND type = 'alert.threshold' AND ts >= ?
       AND json_extract(body, '$.payload.rule') = ?
       AND coalesce(json_extract(body, '$.payload.error_signature'), '') = ? LIMIT 1`,
  );

  const seen = new Set<string>();
  for (const e of fresh) {
    if (e.type !== "tool.failed" || !e.session_id || e.payload.is_interrupt) continue;
    const t = Date.parse(e.ts);
    const sig = e.payload.error_signature;
    const key = `${e.session_id}|${sig}`;
    if (seen.has(key)) continue;
    seen.add(key);

    const same = THRESHOLDS.sameError;
    const nSame = (countSame.get(e.session_id, iso(t - same.windowS * 1000), e.ts, sig) as { n: number }).n;
    const alertSince = iso(now.getTime() - same.windowS * 1000);
    if (nSame >= same.count && !recentAlert.get(e.session_id, alertSince, "same_error", sig)) {
      out.push(alert(e, now, { rule: "same_error", count: nSame, window_s: same.windowS, error_signature: sig, tool: e.payload.tool }));
      continue; // one alert per failure is enough
    }

    const burst = THRESHOLDS.errorBurst;
    const nAll = (countAll.get(e.session_id, iso(t - burst.windowS * 1000), e.ts) as { n: number }).n;
    if (nAll >= burst.count && !recentAlert.get(e.session_id, iso(now.getTime() - burst.windowS * 1000), "error_burst", "")) {
      out.push(alert(e, now, { rule: "error_burst", count: nAll, window_s: burst.windowS }));
    }
  }
  return out;
}

function alert(
  e: StoredEvent,
  now: Date,
  p: { rule: "same_error" | "error_burst"; count: number; window_s: number; error_signature?: string; tool?: string },
): DraftEvent {
  return {
    schema_version: SCHEMA_VERSION,
    id: crypto.randomUUID(),
    ts: now.toISOString(),
    session_id: e.session_id,
    project: e.project,
    issue: e.issue,
    provider: "claude-code",
    type: "alert.threshold",
    payload: { ...p, target_session: e.session_id! },
  };
}
