// Per-session local state (never sent as such).
import { mkdirSync, readFileSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { writeFileAtomic } from "./config.ts";
import { paths } from "./paths.ts";

export type SessionState = {
  project: string | null; // null = not a reported project → ignore session
  repo_root: string | null;
  branch: string | null;
  issue: number | null; // from prompt (E13 stage 1); branch issue is derived by the relay
  /** Tools that changed something since the last prompt (Edit/Write/Bash …). */
  work_since_prompt: number;
  summary_since_prompt: boolean;
  /** tool_use_ids already reported as failed by the hook (dedup with transcript scan). */
  failed_ids: string[];
  transcript_offset: number;
  /** recent tool_use_id → tool name, for transcript scan */
  tool_names: Record<string, string>;
  resolved: boolean; // repo info looked up
  /** SessionStart seen with hooks installed → the amp MCP server (publish_summary) is loaded in this session. */
  started_with_connector: boolean;
};

export const emptyState = (): SessionState => ({
  project: null,
  repo_root: null,
  branch: null,
  issue: null,
  work_since_prompt: 0,
  summary_since_prompt: false,
  failed_ids: [],
  transcript_offset: 0,
  tool_names: {},
  resolved: false,
  started_with_connector: false,
});

const file = (sessionId: string) => join(paths.state(), `${sessionId.replace(/[^\w-]/g, "_").slice(0, 100)}.json`);

export function loadState(sessionId: string): SessionState {
  try {
    return { ...emptyState(), ...(JSON.parse(readFileSync(file(sessionId), "utf8")) as Partial<SessionState>) };
  } catch {
    return emptyState();
  }
}

export function saveState(sessionId: string, s: SessionState): void {
  s.failed_ids = s.failed_ids.slice(-200);
  const names = Object.entries(s.tool_names);
  if (names.length > 50) s.tool_names = Object.fromEntries(names.slice(-50));
  writeFileAtomic(file(sessionId), JSON.stringify(s));
}

export function deleteState(sessionId: string): void {
  rmSync(file(sessionId), { force: true });
}

/** Remove state files of sessions idle for more than a week. */
export function pruneStates(maxAgeMs = 7 * 86400_000, now = Date.now()): void {
  try {
    mkdirSync(paths.state(), { recursive: true });
    for (const f of readdirSync(paths.state())) {
      const p = join(paths.state(), f);
      if (now - statSync(p).mtimeMs > maxAgeMs) rmSync(p, { force: true });
    }
  } catch {}
}
