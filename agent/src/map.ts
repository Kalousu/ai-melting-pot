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
export const ASK_TOOL = "mcp__amp__ask";
export const STATE_TOOL = "mcp__amp__get_state";
const WORK_TOOLS = new Set(["Edit", "Write", "MultiEdit", "NotebookEdit", "Bash", "PowerShell"]);
export const SHELL_TOOLS = new Set(["Bash", "PowerShell"]);
const FILE_TOOLS = new Set(["Read", "Edit", "Write", "MultiEdit", "NotebookEdit"]);

export const SUMMARY_REASON =
  "Before stopping: call the MCP tool publish_summary (mcp__amp__publish_summary, load it with ToolSearch if needed) " +
  "once with done, open and next_step (short, plain language, no secrets or file contents). It is shown on the team dashboard. " +
  "Only if this run settled something other people must know (interface, data format, library, architecture, rejected approach) " +
  "and you have not reported it yet: call publish_decision (mcp__amp__publish_decision) with title, decision and reason first. Routine work has none. " +
  "Skip a tool this session does not have. Then stop.";

const str = (v: unknown) => (typeof v === "string" ? v : undefined);

const GIT_BASH_DRIVE = /^\/([a-z])(?=\/)/i;
const isWindowsPath = (p: string) => /^(?:[a-z]:[\\/]|\\\\)/i.test(p);

const OUTSIDE_REPO = "(outside repo)";

export function safePath(p: string, root: string | null): string {
  const windows = isWindowsPath(p) || (root !== null && isWindowsPath(root));
  const { isAbsolute, relative } = windows ? win32 : posix;
  const file = windows ? p.replace(GIT_BASH_DRIVE, "$1:") : p;
  const clean = (s: string) => sanitizeText(windows ? s.replace(/\\/g, "/") : s, LIMITS.path);
  if (!isAbsolute(file)) return clean(file);
  if (!root) return OUTSIDE_REPO;
  const rel = relative(root, file);
  return rel.startsWith("..") || isAbsolute(rel) ? OUTSIDE_REPO : clean(rel || ".");
}

const SPACE_EVEN_IF_ESCAPED = "\\\\? ";
const SHORT_8_3_NAME = "[^\\\\/\\s'\"]{1,6}~\\d";
const escapeRegExp = (s: string) => s.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

function repoFilesNamedByAgent(files: unknown, root: string | null): string[] {
  const relative = (Array.isArray(files) ? files : [])
    .flatMap((f) => (typeof f === "string" && f.trim() ? [safePath(f.trim(), root).replace(/^(\.\/)+(?=.)/, "")] : []))
    .filter((f) => f !== OUTSIDE_REPO && !f.startsWith("~") && !f.split("/").includes(".."));
  return [...new Set(relative)].slice(0, LIMITS.listItems);
}

function windowsPathPattern(path: string, isHome: boolean): RegExp {
  const parts = path.split(/[\\/]+/).filter(Boolean);
  const drive = /^[a-z]:$/i.test(parts[0] ?? "") ? parts.shift()![0]! : null;
  const names = parts.map((s) => escapeRegExp(s).replace(/ /g, SPACE_EVEN_IF_ESCAPED));
  if (isHome && names.length) names.push(`(?:${names.pop()}|${SHORT_8_3_NAME})`);
  const anyDriveSpelling = drive ? `(?:${drive}:|/(?:mnt/|cygdrive/)?${drive})${isHome ? "?" : ""}` : "";
  const spelled = anyDriveSpelling + names.map((n) => "[\\\\/]+" + n).join("");
  const claudeProjectFolder = path.replace(/[\\/]+$/, "").replace(/[^a-z0-9]/gi, "-");
  return new RegExp(isHome ? `${spelled}|${claudeProjectFolder}` : spelled, "giu");
}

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

export function namesFile(tool: string, input: unknown, root: string | null, file: string): boolean {
  const i = (input ?? {}) as Record<string, unknown>;
  const wanted = file.replace(/\/+$/, "");
  if (!wanted) return false;
  if (FILE_TOOLS.has(tool)) {
    const opened = toolTarget(tool, input, root, "");
    return opened === wanted || !!opened?.startsWith(`${wanted}/`);
  }
  const command = str(i.command)?.replaceAll("\\", "/");
  return !!command && new RegExp(`(?<![\\w.-])${escapeRegExp(wanted)}(?![\\w.-])`).test(command);
}

export const currentIssue = (s: SessionState): number | null => s.issue ?? (s.branch ? issueFromBranch(s.branch) : null);

export function connectorEvent<T extends ConnectorEventType>(type: T, payload: Payload<T>, state: SessionState, sessionId: string | null, ctx: Pick<MapContext, "now" | "newId">): ClientEvent {
  return {
    schema_version: SCHEMA_VERSION,
    id: ctx.newId(),
    ts: ctx.now.toISOString(),
    session_id: sessionId,
    project: state.project!,
    issue: currentIssue(state),
    provider: "claude-code",
    type,
    payload,
  } as ClientEvent;
}

export function mapHook(input: HookInput, prev: SessionState, ctx: MapContext, transcriptFailures: TranscriptFailure[] = []): MapResult {
  const state: SessionState = { ...prev, failed_ids: [...prev.failed_ids], tool_names: { ...prev.tool_names } };
  const events: ClientEvent[] = [];
  const sid = str(input.session_id) ?? null;
  const ev = str(input.hook_event_name) ?? "";
  if (!state.project) return { events, state };

  const push = <T extends ConnectorEventType>(type: T, payload: Payload<T>) => events.push(connectorEvent(type, payload, state, sid, ctx));

  const tool = str(input.tool_name) ?? "unknown";
  const toolUseId = sanitizeText(str(input.tool_use_id) ?? "unknown", LIMITS.shortText);
  const agentId = str(input.agent_id) ? sanitizeText(str(input.agent_id)!, LIMITS.shortText) : undefined;
  const target = toolTarget(tool, input.tool_input, state.repo_root, ctx.home);
  const base = { tool: sanitizeText(tool, LIMITS.shortText), tool_use_id: toolUseId, ...(agentId ? { agent_id: agentId } : {}), ...(target ? { target } : {}) };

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
      // compact goes on in the same process, which still lacks a newly installed MCP server: https://github.com/Kalousu/ai-melting-pot/pull/29
      const isNewProcess = source !== "compact";
      if (isNewProcess) state.started_with_connector = true;
      push("session.started", {
        source: (["startup", "resume", "clear", "compact", "fork"].includes(source ?? "") ? source : "startup") as Payload<"session.started">["source"],
        ...(state.branch ? { branch: sanitizeText(state.branch, LIMITS.shortText) } : {}),
      });
      break;
    }
    case "UserPromptSubmit": {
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
      const branch = WORK_TOOLS.has(tool) && state.branch ? { branch: sanitizeText(state.branch, LIMITS.shortText) } : {};
      push("tool.succeeded", { ...base, ...branch, ...(duration !== undefined ? { duration_ms: duration } : {}) });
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
        const files = repoFilesNamedByAgent(i.files, state.repo_root);
        push("decision.published", {
          title: clean(i.title, LIMITS.shortText),
          decision: clean(i.decision),
          reason: clean(i.reason),
          ...(str(i.alternatives) ? { alternatives: clean(i.alternatives) } : {}),
          ...(files.length ? { files } : {}),
        });
      }
      if (tool === ASK_TOOL) push("question.asked", { question: clean(i.question), ...(str(i.to)?.trim() ? { to: clean(str(i.to)!.trim(), LIMITS.shortText) } : {}) });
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
        state.started_with_connector &&
        state.work_since_prompt > 0 &&
        !state.summary_since_prompt &&
        input.stop_hook_active !== true;
      push("session.idle", { summary_requested: block, ...(state.branch ? { branch: sanitizeText(state.branch, LIMITS.shortText) } : {}) });
      if (block) return { events, state, output: { decision: "block", reason: SUMMARY_REASON } };
      break;
    }
    case "SessionEnd":
      push("session.ended", { reason: sanitizeText(str(input.reason) ?? "other", LIMITS.shortText) });
      break;
  }
  return { events, state };
}
