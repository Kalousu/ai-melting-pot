import { appendFileSync, mkdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname } from "node:path";
import { loadConfig, loadToken } from "./config.ts";
import { currentBranch, repoInfo } from "./git.ts";
import { pruneContexts, takeNote } from "./context.ts";
import { SHELL_TOOLS, connectorEvent, currentIssue, mapHook, namesFile, type HookInput, type MapContext } from "./map.ts";
import { enqueue, flush, spawnBackgroundFlush } from "./outbox.ts";
import { paths } from "./paths.ts";
import { deleteState, loadState, pruneStates, saveState } from "./state.ts";
import { scanSubagentTranscript, scanTranscript, type TranscriptFailure } from "./transcript.ts";

const MAX_STDIN = 2 * 1024 * 1024;
const MAX_LOG_BYTES = 1024 * 1024;
const REFRESH_REPO = new Set(["SessionStart", "UserPromptSubmit", "Stop"]);
const SCAN_TRANSCRIPT = new Set(["PreToolUse", "Stop"]);
const CARRIES_CONTEXT = new Set(["SessionStart", "UserPromptSubmit", "PreToolUse", "PostToolUse"]);
const ONCE_PER_SESSION = new Set(["SessionStart", "SessionEnd"]);

export type HookRun = { stdout?: string };

export async function runHook(stdinText: string, opts: { now?: Date; flushBudgetMs?: number } = {}): Promise<HookRun> {
  const cfg = loadConfig();
  const token = loadToken();
  if (!cfg || cfg.disconnected || !token) return {};
  if (stdinText.length > MAX_STDIN) return {};

  let input: HookInput;
  try {
    input = JSON.parse(stdinText) as HookInput;
  } catch {
    return {};
  }
  const sid = typeof input.session_id === "string" ? input.session_id : null;
  const ev = typeof input.hook_event_name === "string" ? input.hook_event_name : "";
  if (!sid) return {};

  let state = loadState(sid);
  const firstSeen = !state.resolved;
  if (firstSeen || REFRESH_REPO.has(ev)) {
    const cwd = typeof input.cwd === "string" ? input.cwd : process.cwd();
    const info = repoInfo(cwd);
    const allowed = info && cfg.projects.includes(info.project);
    if (firstSeen && typeof input.transcript_path === "string") state.transcript_offset = endOfEarlierHistory(input.transcript_path);
    state = { ...state, resolved: true, project: allowed ? info.project : null, repo_root: allowed ? info.root : null, branch: allowed ? info.branch : null };
  }
  if (!state.project) {
    if (ev === "SessionEnd") deleteState(sid);
    else saveState(sid, state);
    return {};
  }

  const shellMaySwitchBranch = ev === "PostToolUse" && SHELL_TOOLS.has(String(input.tool_name));
  if (shellMaySwitchBranch && state.repo_root) state.branch = currentBranch(state.repo_root);

  let failures: TranscriptFailure[] = [];
  if (SCAN_TRANSCRIPT.has(ev) && typeof input.transcript_path === "string") {
    const scan = scanTranscript(input.transcript_path, state.transcript_offset, state.tool_names);
    state.transcript_offset = scan.offset;
    failures = scan.failures;
  } else if (ev === "SubagentStop" && typeof input.agent_transcript_path === "string") {
    failures = scanSubagentTranscript(input.agent_transcript_path);
  }

  const ctx: MapContext = { now: opts.now ?? new Date(), newId: () => crypto.randomUUID(), home: userHome(), requireSummary: cfg.require_summary };
  const res = mapHook(input, state, ctx, failures);

  if (ev === "SessionEnd") {
    deleteState(sid);
    pruneStates();
    pruneContexts();
  } else saveState(sid, res.state);

  enqueue(res.events);
  const fr = await flush(cfg.relay_url, token, opts.flushBudgetMs ?? flushBudgetMs(ev));
  if (fr.error) log(`flush: ${fr.error}, ${fr.remaining} pending`);
  if (fr.remaining > 0) spawnBackgroundFlush();

  if (res.output) return { stdout: JSON.stringify(res.output) };
  const onlySubagentWouldSeeIt = typeof input.agent_id === "string";
  if (!CARRIES_CONTEXT.has(ev) || onlySubagentWouldSeeIt) return {};
  const note = takeNote(sid, {
    hook: ev,
    source: typeof input.source === "string" ? input.source : undefined,
    issue: currentIssue(res.state),
    branch: res.state.branch,
    touches: (file) => namesFile(String(input.tool_name), input.tool_input, res.state.repo_root, file),
  });
  if (!note) return {};
  enqueue([connectorEvent("context.injected", { chars: note.text.length, entries: note.entries }, res.state, sid, ctx)]);
  return { stdout: JSON.stringify({ hookSpecificOutput: { hookEventName: ev, additionalContext: note.text } }) };
}

// On Windows HOME can differ from the profile folder that homedir() returns: https://nodejs.org/api/os.html#oshomedir
const userHome = () => (process.platform === "win32" ? homedir() : (process.env.HOME ?? homedir()));

function endOfEarlierHistory(transcript: string): number {
  try {
    return statSync(transcript).size;
  } catch {
    return 0;
  }
}

function flushBudgetMs(ev: string): number {
  const override = Number(process.env.AMP_FLUSH_BUDGET_MS || NaN);
  if (override >= 0) return override;
  return ONCE_PER_SESSION.has(ev) ? 800 : 300;
}

export function log(msg: string): void {
  try {
    const p = paths.log();
    mkdirSync(dirname(p), { recursive: true, mode: 0o700 });
    try {
      if (statSync(p).size > MAX_LOG_BYTES) return;
    } catch {}
    appendFileSync(p, `${new Date().toISOString()} ${msg.slice(0, 500)}\n`, { mode: 0o600 });
  } catch {}
}
