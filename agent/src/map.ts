// Pure mapping: Claude Code hook input → events (allowlist, V4) + hook output + new local state.
// Never forwards prompt, tool_response, last_assistant_message or file contents.
import { posix, win32 } from "node:path";
import {
  LIMITS,
  SCHEMA_VERSION,
  errorSignature,
  issueFromBranch,
  issueRefsFromText,
  sanitizeText,
  type ClientEvent,
  type ConnectorEventType,
  type Payload,
} from "@amp/shared";
import type { SessionState } from "./state.ts";
import type { TranscriptFailure } from "./transcript.ts";

export type HookInput = Record<string, unknown> & { hook_event_name?: string; session_id?: string };
export type MapContext = { now: Date; newId: () => string; home: string; requireSummary: boolean };
export type MapResult = { events: ClientEvent[]; output?: Record<string, unknown>; state: SessionState };

export const SUMMARY_TOOL = "mcp__amp__publish_summary";
export const DECISION_TOOL = "mcp__amp__publish_decision";
const WORK_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "PowerShell"]);
const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);

export const SUMMARY_REASON =
  "Before stopping: call the MCP tool publish_summary (mcp__amp__publish_summary, load it with ToolSearch if needed) " +
  "once with done, open and next_step (short, plain language, no secrets or file contents). It is shown on the team dashboard. " +
  "Only if this run settled something other people must know (interface, data format, library, architecture, rejected approach) " +
  "and you have not reported it yet: call publish_decision (mcp__amp__publish_decision) with title, decision and reason first. Routine work has none. " +
  "Skip a tool this session does not have. Then stop.";

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

// The path style is taken from the path itself, not from the platform, so Linux CI covers Windows too (#6).
const isWindowsPath = (p: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(p);

const OUTSIDE_REPO = "(outside repo)";

/** Repo-relative path with "/", or a neutral marker for files outside the repo (no home paths leave the machine). */
export function safePath(p: string, root: string | null): string {
  const windows = isWindowsPath(p) || (root !== null && isWindowsPath(root));
  const { isAbsolute, relative } = windows ? win32 : posix;
  const file = windows ? p.replace(/^\/([a-z])(?=\/)/i, "$1:") : p; // Git Bash: /c/x → c:/x
  const clean = (s: string) => sanitizeText(windows ? s.replace(/\\/g, "/") : s, LIMITS.path);
  if (!isAbsolute(file)) return clean(file);
  if (!root) return OUTSIDE_REPO;
  const rel = relative(root, file);
  return rel.startsWith("..") || isAbsolute(rel) ? OUTSIDE_REPO : clean(rel || ".");
}

const escapeRegExp = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/**
 * Matches every spelling of a Windows path: C:\x, C:/x, C:\\x (escaped), /c/x (Git Bash), /mnt/c/x (WSL), any case.
 * For the home directory also without drive, with its 8.3 short name (LONGNA~1) and as Claude's project
 * folder name (C--Users-name), because each of them contains the user name.
 */
function windowsPathPattern(path: string, isHome: boolean): RegExp {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const drive = /^[a-z]:$/i.test(parts[0] ?? "") ? parts.shift()![0]! : null;
  const names = parts.map((s) => escapeRegExp(s).replace(/ /g, "\\\\? ")); // "\ " in shell commands
  if (isHome && names.length) names.push(`(?:${names.pop()}|[^\\\\/\\s'"]{1,6}~\\d)`);
  const prefix = drive ? `(?:${drive}:|/(?:mnt/|cygdrive/)?${drive})${isHome ? "?" : ""}` : "";
  const spelled = prefix + names.map((n) => "[\\\\/]+" + n).join("");
  const folder = path.replace(/[\\/]+$/, "").replace(/[^a-z0-9]/gi, "-");
  return new RegExp(isHome ? `${spelled}|${folder}` : spelled, "giu");
}

/** Removes repo root and home directory from free text (commands, errors). */
export function scrubPaths(text: string, root: string | null, home: string): string {
  const scrub = (t: string, path: string, by: string, isHome: boolean) =>
    isWindowsPath(path) ? t.replace(windowsPathPattern(path, isHome), by) : t.split(path).join(by);
  let t = text;
  if (root) t = scrub(t, root, ".", false);
  if (home && home !== "/") t = scrub(t, home, "~", true);
  return t;
}

export function toolTarget(tool: string, input: unknown, root: string | null, home: string): string | undefined {
  const i = (input ?? {}) as Record<string, unknown>;
  if (FILE_TOOLS.has(tool)) {
    const p = str(i.file_path) ?? str(i.notebook_path);
    return p ? safePath(p, root) : undefined;
  }
  if (tool === "Bash") {
    const cmd = str(i.command);
    return cmd ? sanitizeText(scrubPaths(cmd, root, home).replace(/\s+/g, " "), 120) : undefined;
  }
  if (tool === "WebFetch") {
    try {
      return new URL(str(i.url) ?? "").hostname || undefined;
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function mapHook(input: HookInput, prev: SessionState, ctx: MapContext, transcriptFailures: TranscriptFailure[] = []): MapResult {
  const state: SessionState = { ...prev, failed_ids: [...prev.failed_ids], tool_names: { ...prev.tool_names } };
  const events: ClientEvent[] = [];
  const sid = str(input.session_id) ?? null;
  const ev = str(input.hook_event_name) ?? "";
  if (!state.project) return { events, state }; // not a reported project

  const issue = () => state.issue ?? (state.branch ? issueFromBranch(state.branch) : null);
  const push = <T extends ConnectorEventType>(type: T, payload: Payload<T>) =>
    events.push({
      schema_version: SCHEMA_VERSION,
      id: ctx.newId(),
      ts: ctx.now.toISOString(),
      session_id: sid,
      project: state.project!,
      issue: issue(),
      provider: "claude-code",
      type,
      payload,
    } as ClientEvent);

  const tool = str(input.tool_name) ?? "unknown";
  const toolUseId = sanitizeText(str(input.tool_use_id) ?? "unknown", LIMITS.shortText);
  const agentId = str(input.agent_id) ? sanitizeText(str(input.agent_id)!, LIMITS.shortText) : undefined;
  const target = toolTarget(tool, input.tool_input, state.repo_root, ctx.home);
  const base = { tool: sanitizeText(tool, LIMITS.shortText), tool_use_id: toolUseId, ...(agentId ? { agent_id: agentId } : {}), ...(target ? { target } : {}) };

  // failures the hooks never saw (V3)
  for (const f of transcriptFailures) {
    if (state.failed_ids.includes(f.tool_use_id)) continue;
    state.failed_ids.push(f.tool_use_id);
    const err = scrubPaths(f.error, state.repo_root, ctx.home);
    push("tool.failed", {
      tool: sanitizeText(f.tool, LIMITS.shortText),
      tool_use_id: sanitizeText(f.tool_use_id, LIMITS.shortText),
      ...(ev === "SubagentStop" && agentId ? { agent_id: agentId } : {}),
      error: sanitizeText(err, LIMITS.error),
      error_signature: errorSignature(f.tool, err),
      detected_by: "transcript",
    });
  }

  switch (ev) {
    case "SessionStart": {
      const source = str(input.source);
      // A new process (startup, --resume) loads the amp MCP server if hooks were installed before it started.
      // compact continues the same process: publish_summary exists exactly when it did before (#3).
      if (source !== "compact") state.started_with_connector = true;
      push("session.started", {
        source: (["startup", "resume", "clear", "compact", "fork"].includes(source ?? "") ? source : "startup") as Payload<"session.started">["source"],
        ...(state.branch ? { branch: sanitizeText(state.branch, LIMITS.shortText) } : {}),
      });
      break;
    }
    case "UserPromptSubmit": {
      // only the issue number, never the prompt text (E13)
      const refs = issueRefsFromText(str(input.prompt) ?? "");
      if (refs.length) state.issue = refs[0]!;
      state.work_since_prompt = 0;
      state.summary_since_prompt = false;
      break;
    }
    case "PreToolUse":
      push("tool.started", base);
      break;
    case "PostToolUse": {
      const duration = typeof input.duration_ms === "number" ? Math.max(0, Math.round(input.duration_ms)) : undefined;
      push("tool.succeeded", { ...base, ...(duration !== undefined ? { duration_ms: duration } : {}) });
      if (WORK_TOOLS.has(tool)) state.work_since_prompt++;
      const i = (input.tool_input ?? {}) as Record<string, unknown>;
      const clean = (v: unknown, max: number = LIMITS.longText) => sanitizeText(scrubPaths(str(v) ?? "", state.repo_root, ctx.home), max);
      if (tool === SUMMARY_TOOL) {
        push("summary.published", {
          done: clean(i.done),
          open: clean(i.open),
          next_step: clean(i.next_step),
          ...(state.branch ? { branch: sanitizeText(state.branch, LIMITS.shortText) } : {}),
        });
        state.summary_since_prompt = true;
      }
      if (tool === DECISION_TOOL) {
        // written by the agent, not by Claude Code: may be relative, also to places outside the repo
        const files = (Array.isArray(i.files) ? i.files : [])
          .flatMap((f) => (typeof f === "string" && f.trim() ? [safePath(f.trim(), state.repo_root).replace(/^(\.\/)+(?=.)/, "")] : []))
          .filter((f) => f !== OUTSIDE_REPO && !f.startsWith("~") && !f.split("/").includes(".."));
        push("decision.published", {
          title: clean(i.title, LIMITS.shortText),
          decision: clean(i.decision),
          reason: clean(i.reason),
          ...(str(i.alternatives) ? { alternatives: clean(i.alternatives) } : {}),
          ...(files.length ? { files: [...new Set(files)].slice(0, LIMITS.listItems) } : {}),
        });
      }
      break;
    }
    case "PostToolUseFailure": {
      const raw = scrubPaths(str(input.error) ?? "", state.repo_root, ctx.home);
      const duration = typeof input.duration_ms === "number" ? Math.max(0, Math.round(input.duration_ms)) : undefined;
      state.failed_ids.push(toolUseId);
      if (WORK_TOOLS.has(tool)) state.work_since_prompt++;
      push("tool.failed", {
        ...base,
        error: sanitizeText(raw, LIMITS.error),
        error_signature: errorSignature(tool, raw),
        ...(typeof input.is_interrupt === "boolean" ? { is_interrupt: input.is_interrupt } : {}),
        ...(duration !== undefined ? { duration_ms: duration } : {}),
        detected_by: "hook",
      });
      break;
    }
    case "Stop": {
      const block =
        ctx.requireSummary &&
        state.started_with_connector && // sessions started before `amp install` do not have publish_summary
        state.work_since_prompt > 0 &&
        !state.summary_since_prompt &&
        input.stop_hook_active !== true;
      push("session.idle", { summary_requested: block, ...(state.branch ? { branch: sanitizeText(state.branch, LIMITS.shortText) } : {}) });
      if (block) return { events, state, output: { decision: "block", reason: SUMMARY_REASON } };
      break;
    }
    case "SubagentStop":
      break; // only the subagent's transcript failures above (#3)
    case "SessionEnd":
      push("session.ended", { reason: sanitizeText(str(input.reason) ?? "other", LIMITS.shortText) });
      break;
  }
  return { events, state };
}
