import { z } from "zod";
import { LIMITS } from "./events.ts";

export const CONTEXT_LIMITS = { decisions: 20, others: 15, decisionText: 500, reasonText: 300, summaryText: 400 } as const;

const shortText = z.string().max(LIMITS.shortText);
const issueNumber = z.number().int().positive();
const time = z.iso.datetime();

export const SessionContextSchema = z.object({
  session_id: shortText,
  issue: z
    .object({
      number: issueNumber,
      opened_by: z.enum(["team", "outsider", "unknown"]),
      title: shortText.nullable(),
      assignees: z.array(shortText).max(LIMITS.listItems),
      pull: z.object({ number: issueNumber, branch: shortText, draft: z.boolean() }).nullable(),
    })
    .nullable(),
  last_summary: z
    .object({
      id: z.uuid(),
      by: shortText,
      at: time,
      done: z.string().max(CONTEXT_LIMITS.summaryText),
      open: z.string().max(CONTEXT_LIMITS.summaryText),
      next_step: z.string().max(CONTEXT_LIMITS.summaryText),
    })
    .nullable(),
  others: z
    .array(z.object({ person: shortText, identity: shortText, issue: issueNumber, issue_title: shortText.nullable(), branch: shortText.nullable(), last_seen: time }))
    .max(CONTEXT_LIMITS.others),
  decisions: z
    .array(
      z.object({
        id: z.uuid(),
        by: shortText,
        at: time,
        issue: issueNumber.nullable(),
        title: shortText,
        files: z.array(z.string().max(LIMITS.path)).max(LIMITS.listItems),
        text: z.object({ decision: z.string().max(CONTEXT_LIMITS.decisionText), reason: z.string().max(CONTEXT_LIMITS.reasonText) }).nullable(),
      }),
    )
    .max(CONTEXT_LIMITS.decisions),
  withdrawn_decisions: z.array(z.object({ id: z.uuid(), title: shortText, by: shortText, at: z.iso.datetime(), own: z.boolean() })).default([]),
  changed_elsewhere: z
    .array(
      z.object({
        branch: shortText,
        issue: issueNumber.nullable(),
        by: shortText,
        files: z.array(z.object({ path: z.string().max(LIMITS.path), edits: z.number().int().nonnegative(), pushed: z.boolean() })),
      }),
    )
    .default([]),
});
export type SessionContext = z.infer<typeof SessionContextSchema>;
