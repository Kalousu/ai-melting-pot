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

export type AgentStatus = "running" | "idle" | "needs_help";

export type PresenceRow = {
  person: string; // github login
  name: string;
  agents: {
    identity: string;
    session_id: string;
    issue: number | null;
    issue_source: IssueSource | null;
    branch: string | null;
    status: AgentStatus;
    since: string; // ISO
    last_seen: string; // ISO
  }[];
  human_activity: { issue: number | null; kind: string; ts: string } | null;
};

export type IssueSource = "prompt" | "branch" | "pr" | "manual";

// ---- issue view and agent detail (server → browser, read-only, #33) ----

/** An open issue without any activity for this long counts as left behind ("liegt"). */
export const STALE_AFTER_MS = 3 * 86400_000;

export type SessionInfo = {
  session_id: string;
  identity: string;
  person: string; // github login
  name: string;
  project: string;
  issue: number | null;
  issue_source: IssueSource | null;
  branch: string | null;
  /** inactive: ended, or not seen for so long that presence no longer shows it */
  status: AgentStatus | "inactive";
  since: string; // ISO
  last_seen: string; // ISO
};

export type PullInfo = { number: number; title: string; branch: string; state: "open" | "closed" | "merged"; draft: boolean; updated_at: string };

/** GET /api/issues/open */
export type IssueRow = {
  project: string;
  number: number;
  title: string;
  assignees: string[]; // github logins
  last_activity: string; // ISO; GitHub or agents, whichever is newer
  pushed_at: string | null; // last push within STALE_AFTER_MS
  agents: Pick<SessionInfo, "session_id" | "identity" | "person" | "name" | "status">[]; // active only
  pull: PullInfo | null; // newest open PR
};

/** Closed issues stay in the issue list for this long. */
export const CLOSED_WINDOW_MS = 14 * 86400_000;

/** GET /api/issues/closed – closed within CLOSED_WINDOW_MS, newest first */
export type ClosedIssueRow = Pick<IssueRow, "project" | "number" | "title" | "assignees"> & {
  closed_at: string; // ISO
  pull: PullInfo | null; // newest merged PR
};

export type Decision = Extract<StoredEvent, { type: "decision.published" }>;

export type ToolStats = { calls: number; failures: number; files: { path: string; edits: number }[] };
/** Newest first. truncated: older events are left out. */
export type Timeline = { events: StoredEvent[]; truncated: boolean };

/** GET /api/issues/:number (?tools=1 includes single tool calls) */
export type IssueDetail = ToolStats &
  Timeline & {
    number: number;
    /** null: agents work on this number, but GitHub has no such issue (e.g. it is a PR number) */
    issue: { project: string; title: string; state: "open" | "closed"; assignees: string[] } | null;
    last_activity: string | null;
    sessions: SessionInfo[]; // newest first
    pulls: PullInfo[]; // newest first
    decisions: Decision[]; // newest first
  };

/** GET /api/sessions/:id (?tools=1 includes single tool calls) */
export type SessionDetail = ToolStats &
  Timeline & {
    session: SessionInfo;
    issue_title: string | null;
    summaries: Extract<StoredEvent, { type: "summary.published" }>[]; // newest first
    decisions: Decision[]; // newest first
    /** Set while the agent needs help: the threshold alert and the failures behind it, oldest first. */
    alert: { event: Extract<StoredEvent, { type: "alert.threshold" }>; failures: Extract<StoredEvent, { type: "tool.failed" }>[] } | null;
  };
