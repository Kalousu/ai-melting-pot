import { z } from "zod";
import { SessionContextSchema } from "./context.ts";
import { ClientEventSchema, type StoredEvent } from "./events.ts";

export type IsoTime = string;
export type GithubLogin = string;

export const MAX_BATCH = 100;

export const PostEventsRequestSchema = z.strictObject({
  events: z.array(ClientEventSchema).min(1).max(MAX_BATCH),
});
export type PostEventsRequest = z.infer<typeof PostEventsRequestSchema>;

export const PostEventsResponseSchema = z.object({
  stored: z.array(z.object({ id: z.uuid(), seq: z.number().int().positive(), duplicate: z.boolean() })),
  rejected: z.array(z.object({ id: z.uuid(), reason: z.string() })),
  contexts: z.array(SessionContextSchema).optional().catch(undefined),
});
export type PostEventsResponse = z.infer<typeof PostEventsResponseSchema>;

export const EventsPageQuerySchema = z.object({
  after: z.coerce.number().int().nonnegative().default(0),
  limit: z.coerce.number().int().positive().max(500).default(200),
});

export type EventsPage = { events: StoredEvent[]; next_after: number; has_more: boolean };

export const HookControlSchema = z.strictObject({
  paused: z.boolean(),
  summary_published_after_prompt: z.boolean().optional(),
});
export type HookControl = z.infer<typeof HookControlSchema>;

export type DashboardServerMessage =
  | { kind: "hello"; person: string; last_visit_seq: number; head_seq: number }
  | { kind: "event"; event: StoredEvent }
  | { kind: "presence"; presence: PresenceRow[] }
  | { kind: "error"; message: string };

export type AgentStatus = "running" | "idle" | "needs_help";

export type PresenceRow = {
  person: GithubLogin;
  name: string;
  agents: {
    identity: string;
    session_id: string;
    issue: number | null;
    issue_source: IssueSource | null;
    branch: string | null;
    status: AgentStatus;
    since: IsoTime;
    last_seen: IsoTime;
  }[];
  human_activity: { issue: number | null; kind: string; ts: IsoTime } | null;
};

export type IssueSource = "prompt" | "branch" | "pr" | "manual";

export const STALE_AFTER_MS = 3 * 86400_000;

export type SessionInfo = {
  session_id: string;
  identity: string;
  person: GithubLogin;
  name: string;
  project: string;
  issue: number | null;
  issue_source: IssueSource | null;
  branch: string | null;
  status: AgentStatus | "inactive";
  since: IsoTime;
  last_seen: IsoTime;
};

export type PullInfo = { number: number; title: string; branch: string; state: "open" | "closed" | "merged"; draft: boolean; updated_at: IsoTime };

export type IssueRow = {
  project: string;
  number: number;
  title: string;
  assignees: GithubLogin[];
  last_activity: IsoTime;
  pushed_at: IsoTime | null;
  agents: Pick<SessionInfo, "session_id" | "identity" | "person" | "name" | "status">[];
  pull: PullInfo | null;
};

export const CLOSED_WINDOW_MS = 14 * 86400_000;

export type ClosedIssueRow = Pick<IssueRow, "project" | "number" | "title" | "assignees"> & {
  closed_at: IsoTime;
  pull: PullInfo | null;
};

export const DECISION_LIFETIME_MS = 30 * 86400_000;

export const MAX_ANSWER_CHARS = 1000;
export const QUESTION_LIFETIME_MS = 14 * 86400_000;

export type QuestionInfo = {
  id: string;
  asked_at: IsoTime;
  question: string;
  by: string;
  identity: string;
  session_id: string;
  project: string;
  issue: number | null;
  issue_title: string | null;
  to: { login: GithubLogin | null; name: string } | null;
  answer: { text: string; by: string; at: IsoTime } | null;
  answer_reaches: "session" | "issue" | "nobody";
};

export type Decision = Extract<StoredEvent, { type: "decision.published" }>;
export type Withdrawn = { by: string; at: IsoTime };
export type DecisionWithStatus = Decision & { withdrawn: Withdrawn | null };
export type CurrentDecision = DecisionWithStatus & { by: string; effective_issue: number | null; issue_title: string | null };

export type ToolStats = { calls: number; failures: number; files: { path: string; edits: number }[] };
export type Timeline = { events: StoredEvent[]; truncated: boolean };

export type Overlap = { path: string; others: { branch: string; issue: number | null; name: string | null; last_at: IsoTime }[] };

export type IssueDetail = ToolStats &
  Timeline & {
    number: number;
    issue: { project: string; title: string; state: "open" | "closed"; assignees: GithubLogin[] } | null;
    last_activity: IsoTime | null;
    sessions: SessionInfo[];
    pulls: PullInfo[];
    decisions: DecisionWithStatus[];
    questions: QuestionInfo[];
    overlaps: Overlap[];
  };

export type SessionDetail = ToolStats &
  Timeline & {
    session: SessionInfo;
    issue_title: string | null;
    summaries: Extract<StoredEvent, { type: "summary.published" }>[];
    decisions: DecisionWithStatus[];
    questions: QuestionInfo[];
    alert: { event: Extract<StoredEvent, { type: "alert.threshold" }>; failures: Extract<StoredEvent, { type: "tool.failed" }>[] } | null;
  };
