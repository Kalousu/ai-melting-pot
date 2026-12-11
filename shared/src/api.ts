// Wire contracts between connector, relay and dashboard. Validated on both ends.
import { z } from "zod";
import { ClientEventSchema, type StoredEvent } from "./events.ts";

export const MAX_BATCH = 100;

/** POST /api/events – connector → relay (bearer token = identity). */
export const PostEventsRequestSchema = z.strictObject({
  events: z.array(ClientEventSchema).min(1).max(MAX_BATCH),
});
export type PostEventsRequest = z.infer<typeof PostEventsRequestSchema>;

export const PostEventsResponseSchema = z.strictObject({
  /** Every event id the relay now holds (new or duplicate) – the connector may drop these from its outbox. */
  stored: z.array(z.strictObject({ id: z.uuid(), seq: z.number().int().positive(), duplicate: z.boolean() })),
  /** Event ids refused for good (e.g. session belongs to another identity). Drop them, do not retry. */
  rejected: z.array(z.strictObject({ id: z.uuid(), reason: z.string() })),
});
export type PostEventsResponse = z.infer<typeof PostEventsResponseSchema>;

/** GET /api/events?after=<seq>&limit=<n> – cursor read. seq is monotonic, not dense (ADR 0001, V5). */
export const EventsPageQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(500).default(200),
});

export type EventsPage = { events: StoredEvent[]; next_after: number; has_more: boolean };

/** Hook control answer (GET /api/sessions/:id/control). Restrictions only – the relay never grants anything. */
export const HookControlSchema = z.strictObject({
  paused: z.boolean(),
  summary_published_after_prompt: z.boolean().optional(),
});
export type HookControl = z.infer<typeof HookControlSchema>;

// ---- dashboard WebSocket (server → browser) ----
export type DashboardServerMessage =
  | { kind: "hello"; person: string; last_visit_seq: number; head_seq: number }
  | { kind: "event"; event: StoredEvent }
  | { kind: "presence"; presence: PresenceRow[] }
  | { kind: "error"; message: string };

export type PresenceRow = {
  person: string; // github login
  name: string;
  agents: {
    identity: string;
    session_id: string;
    issue: number | null;
    issue_source: IssueSource | null;
    branch: string | null;
    status: "running" | "idle" | "needs_help";
    since: string; // ISO
    last_seen: string; // ISO
  }[];
  human_activity: { issue: number | null; kind: string; ts: string } | null;
};

export type IssueSource = "prompt" | "branch" | "pr" | "manual";
