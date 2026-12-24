import { z } from "zod";

export const SCHEMA_VERSION = 1 as const;

export const LIMITS = {
  shortText: 200,
  error: 500,
  longText: 2000,
  path: 300,
  listItems: 20,
} as const;

const shortText = z.string().max(LIMITS.shortText);
const longText = z.string().max(LIMITS.longText);
const repoPath = z.string().min(1).max(LIMITS.path);
const repoPathOrShortCommand = z.string().max(LIMITS.path);
const sanitizedError = z.string().max(LIMITS.error);
const issueNumber = z.number().int().positive();
const githubLogin = z.string().regex(/^[A-Za-z0-9-]{1,39}$/);
const branchName = z.string().min(1).max(LIMITS.shortText);

export const payloadSchemas = {
  "session.started": z.strictObject({
    source: z.enum(["startup", "resume", "clear", "compact", "fork"]),
    branch: branchName.optional(),
  }),
  "session.idle": z.strictObject({
    summary_requested: z.boolean(),
    branch: branchName.optional(),
  }),
  "session.ended": z.strictObject({
    reason: shortText,
  }),

  "tool.started": z.strictObject({
    tool: shortText,
    tool_use_id: shortText,
    agent_id: shortText.optional(),
    target: repoPathOrShortCommand.optional(),
  }),
  "tool.succeeded": z.strictObject({
    tool: shortText,
    tool_use_id: shortText,
    agent_id: shortText.optional(),
    target: repoPathOrShortCommand.optional(),
    branch: branchName.optional(),
    duration_ms: z.number().int().nonnegative().optional(),
  }),
  "tool.failed": z.strictObject({
    tool: shortText,
    tool_use_id: shortText,
    agent_id: shortText.optional(),
    target: repoPathOrShortCommand.optional(),
    error: sanitizedError,
    error_signature: shortText,
    is_interrupt: z.boolean().optional(),
    duration_ms: z.number().int().nonnegative().optional(),
    detected_by: z.enum(["hook", "transcript"]),
  }),

  "decision.published": z.strictObject({
    title: shortText,
    decision: longText,
    reason: longText,
    alternatives: longText.optional(),
    files: z.array(repoPath).max(LIMITS.listItems).optional(),
  }),
  "decision.withdrawn": z.strictObject({ decision_id: z.uuid(), title: shortText }),
  "decision.restored": z.strictObject({ decision_id: z.uuid(), title: shortText }),
  "question.asked": z.strictObject({
    question_id: z.uuid(),
    question: longText,
    to: shortText.optional(),
  }),
  "question.answered": z.strictObject({
    question_id: z.uuid(),
    answer: longText,
  }),

  "summary.published": z.strictObject({
    done: longText,
    open: longText,
    next_step: longText,
    branch: branchName.optional(),
  }),

  "context.injected": z.strictObject({
    chars: z.number().int().positive(),
    entries: z.number().int().positive(),
  }),

  "overlap.detected": z.strictObject({ path: repoPath, branch: branchName, other_branch: branchName, other_issue: issueNumber.optional() }),

  "approval.requested": z.strictObject({ request_id: shortText, tool: shortText, preview: z.string().max(LIMITS.error) }),
  "approval.decided": z.strictObject({ request_id: shortText, behavior: z.enum(["allow", "deny"]), decided_by: githubLogin }),
  "message.sent": z.strictObject({ to_identity: shortText, text: longText }),
  "control.paused": z.strictObject({ target_session: shortText, reason: shortText.optional() }),
  "control.resumed": z.strictObject({ target_session: shortText }),

  "alert.threshold": z.strictObject({
    rule: z.enum(["same_error", "error_burst"]),
    count: z.number().int().positive(),
    window_s: z.number().int().positive(),
    target_session: shortText,
    error_signature: shortText.optional(),
    tool: shortText.optional(),
  }),

  "git.branch_created": z.strictObject({ branch: branchName, login: githubLogin.optional() }),
  "git.pushed": z.strictObject({
    branch: branchName,
    login: githubLogin.optional(),
    commits: z.number().int().nonnegative(),
    head_sha: z.string().regex(/^[0-9a-f]{7,40}$/),
  }),
  "pr.opened": z.strictObject({
    number: issueNumber,
    title: shortText,
    branch: branchName,
    login: githubLogin.optional(),
    url: z.url().max(LIMITS.path),
    linked_issues: z.array(issueNumber).max(LIMITS.listItems),
  }),
  "pr.merged": z.strictObject({
    number: issueNumber,
    branch: branchName,
    login: githubLogin.optional(),
    linked_issues: z.array(issueNumber).max(LIMITS.listItems),
  }),
  "issue.assigned": z.strictObject({
    number: issueNumber,
    title: shortText,
    assignees: z.array(githubLogin).max(LIMITS.listItems),
  }),
  "issue.closed": z.strictObject({ number: issueNumber }),
} as const;

export type EventType = keyof typeof payloadSchemas;
export const EVENT_TYPES = Object.keys(payloadSchemas) as EventType[];
export type Payload<T extends EventType> = z.infer<(typeof payloadSchemas)[T]>;

export const CRITICAL_TYPES: ReadonlySet<EventType> = new Set<EventType>([
  "overlap.detected",
  "question.asked",
  "approval.requested",
  "approval.decided",
  "control.paused",
  "alert.threshold",
]);

export const CONNECTOR_TYPES = [
  "session.started",
  "session.idle",
  "session.ended",
  "tool.started",
  "tool.succeeded",
  "tool.failed",
  "decision.published",
  "question.asked",
  "summary.published",
  "context.injected",
] as const satisfies readonly EventType[];
export type ConnectorEventType = (typeof CONNECTOR_TYPES)[number];

const envelopeBase = {
  schema_version: z.literal(SCHEMA_VERSION),
  id: z.uuid(),
  ts: z.iso.datetime(),
  session_id: shortText.nullable(),
  project: z.string().min(1).max(LIMITS.path),
  issue: issueNumber.nullable(),
  provider: z.literal("claude-code").nullable(),
};

function variant<T extends EventType>(type: T) {
  return z.strictObject({ ...envelopeBase, type: z.literal(type), payload: payloadSchemas[type] });
}

export const ClientEventSchema = z.discriminatedUnion(
  "type",
  CONNECTOR_TYPES.map((t) => variant(t)) as unknown as [
    ReturnType<typeof variant<ConnectorEventType>>,
    ...ReturnType<typeof variant<ConnectorEventType>>[],
  ],
);
export type ClientEvent = {
  [T in ConnectorEventType]: z.infer<ReturnType<typeof variant<T>>>;
}[ConnectorEventType];

export const DraftEventSchema = z.discriminatedUnion(
  "type",
  EVENT_TYPES.map((t) => variant(t)) as unknown as [
    ReturnType<typeof variant<EventType>>,
    ...ReturnType<typeof variant<EventType>>[],
  ],
);
export type DraftEvent = {
  [T in EventType]: z.infer<ReturnType<typeof variant<T>>>;
}[EventType];

export const RelayFieldsSchema = z.strictObject({
  seq: z.number().int().positive(),
  identity: shortText.nullable(),
  person: githubLogin.nullable(),
  critical: z.boolean(),
});
export type RelayFields = z.infer<typeof RelayFieldsSchema>;

export type StoredEvent = DraftEvent & RelayFields;

export function isCritical(type: EventType): boolean {
  return CRITICAL_TYPES.has(type);
}
