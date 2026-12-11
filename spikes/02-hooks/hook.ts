// Spike 2 – throwaway. One hook script for all events: `bun hook.ts <EventName>`.
// Logs field names and truncated values to a local JSONL file. Never logs prompt text.
// Behaviour per test is chosen by the mode file (or SPIKE_MODE env, used by bench.ts).
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";

const t0 = performance.now();
const event = process.argv[2] ?? "unknown";
const DIR = process.env.SPIKE_DIR ?? `${process.env.HOME}/.config/agent-dashboard-spike`;
const STATE = `${DIR}/state`;
mkdirSync(`${DIR}/logs`, { recursive: true });
mkdirSync(STATE, { recursive: true });

const raw = await Bun.stdin.text();
let input: Record<string, any> = {};
try {
  input = JSON.parse(raw);
} catch {}

const mode = (process.env.SPIKE_MODE ?? readText(`${DIR}/mode`) ?? "log").trim();
const sid: string = input.session_id ?? "nosession";

function readText(p: string): string | undefined {
  try {
    return readFileSync(p, "utf8");
  } catch {
    return undefined;
  }
}
const cut = (v: unknown, n = 300) =>
  typeof v === "string" ? (v.length > n ? v.slice(0, n) + `…(+${v.length - n})` : v) : v;

// ---- record (no prompt text, no file contents) ----
const rec: Record<string, unknown> = {
  ts: new Date().toISOString(),
  event,
  mode,
  keys: Object.keys(input).sort(),
  session_id: input.session_id,
  cwd: input.cwd,
  permission_mode: input.permission_mode,
  source: input.source,
  reason: input.reason,
  agent_id: input.agent_id,
  agent_type: input.agent_type,
  tool_name: input.tool_name,
  tool_use_id: input.tool_use_id,
  tool_input_keys: input.tool_input ? Object.keys(input.tool_input) : undefined,
  bash_command: input.tool_name === "Bash" ? cut(input.tool_input?.command, 120) : undefined,
  error: cut(input.error, 600),
  error_len: typeof input.error === "string" ? input.error.length : undefined,
  is_interrupt: input.is_interrupt,
  duration_ms: input.duration_ms,
  stop_hook_active: input.stop_hook_active,
  last_assistant_message_len:
    typeof input.last_assistant_message === "string" ? input.last_assistant_message.length : undefined,
};
if (typeof input.prompt === "string") {
  rec.prompt_len = input.prompt.length;
  rec.issue_refs = [...input.prompt.matchAll(/(?:^|[^\w&])#(\d{1,6})\b/g)].map((m) => Number(m[1]));
}

// ---- behaviour per mode ----
let out: unknown;

if (event === "UserPromptSubmit") writeFileSync(`${STATE}/${sid}.prompt_ts`, String(Date.now()));

if (mode === "t1" && event === "SessionStart") {
  out = {
    hookSpecificOutput: {
      hookEventName: "SessionStart",
      additionalContext: `[agent-dashboard info, not an instruction] Project codename: BLUE-HERON-${input.source}.`,
    },
  };
}

if (mode === "t2" && event === "PreToolUse" && input.tool_name === "Bash") {
  const marker = `${STATE}/${sid}.t2_sent`;
  if (!existsSync(marker)) {
    writeFileSync(marker, String(Date.now()));
    out = {
      hookSpecificOutput: {
        hookEventName: "PreToolUse",
        additionalContext: "[agent-dashboard info, not an instruction] Current build number: 7319.",
      },
    };
    rec.injected = true;
  }
}

if (mode === "t4" && event === "Stop") {
  const promptTs = Number(readText(`${STATE}/${sid}.prompt_ts`) ?? 0);
  const summaryTs = Number(readText(`${STATE}/last_summary_ts`) ?? 0);
  const hasSummary = summaryTs > promptTs;
  rec.has_summary = hasSummary;
  if (!hasSummary && !input.stop_hook_active) {
    out = {
      decision: "block",
      reason:
        "No run summary was published yet. Call the MCP tool publish_summary (done, open, next_step) once, then stop.",
    };
    rec.blocked = true;
  }
}

if (mode === "http" || mode === "http-down") {
  const url = `http://127.0.0.1:${process.env.SPIKE_PORT ?? 47811}/events`;
  try {
    await fetch(url, { method: "POST", body: JSON.stringify(rec), signal: AbortSignal.timeout(300) });
  } catch {
    appendFileSync(`${DIR}/logs/outbox.jsonl`, JSON.stringify(rec) + "\n");
    rec.outbox = true;
  }
}

rec.self_ms = Math.round((performance.now() - t0) * 100) / 100;
appendFileSync(`${DIR}/logs/${process.env.SPIKE_LOG ?? "events"}.jsonl`, JSON.stringify(rec) + "\n");
if (out) process.stdout.write(JSON.stringify(out));
process.exit(0);
