import { TeamStateSchema, issueFromBranch, type TeamState } from "@amp/shared";
import { loadConfig, loadToken } from "./config.ts";
import { composeState, type StateQuestion } from "./context.ts";
import { repoInfo } from "./git.ts";
import { safePath } from "./map.ts";

const TIMEOUT_MS = 5000;
export const NOT_CONNECTED = "This repo is not connected to the team dashboard.";
export const NOT_REACHABLE = "The team dashboard does not answer right now. Go on without it.";

export async function teamStateText(dir: string, ask: { scope: StateQuestion["scope"]; issue?: number; files?: string[] }): Promise<string> {
  const cfg = loadConfig();
  const token = loadToken();
  const repo = cfg && !cfg.disconnected ? repoInfo(dir) : null;
  if (!cfg || !token || !repo || !cfg.projects.includes(repo.project)) return NOT_CONNECTED;
  const issue = ask.issue ?? (repo.branch ? issueFromBranch(repo.branch) : null);
  const state = await fetchState(cfg.relay_url, token, { project: repo.project, ...(issue ? { issue: String(issue) } : {}), ...(repo.branch ? { branch: repo.branch } : {}) });
  if (!state) return NOT_REACHABLE;
  return composeState(state, { scope: ask.scope, branch: repo.branch, files: (ask.files ?? []).map((f) => safePath(f, repo.root).replace(/^\.\/|\/+$/g, "")) });
}

async function fetchState(relayUrl: string, token: string, query: Record<string, string>): Promise<TeamState | null> {
  try {
    const res = await fetch(new URL(`/api/state?${new URLSearchParams(query)}`, relayUrl), { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(TIMEOUT_MS) });
    const state = TeamStateSchema.safeParse(res.ok ? await res.json() : null);
    return state.success ? state.data : null;
  } catch {
    return null;
  }
}
