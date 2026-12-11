// Project and branch from the working directory (branch is in no hook input, ADR 0001 T6).
import { normalizeRemoteUrl } from "@amp/shared";

function git(cwd: string, args: string[]): string | null {
  try {
    const p = Bun.spawnSync(["git", "-C", cwd, ...args], { stdout: "pipe", stderr: "ignore", timeout: 2000 });
    if (p.exitCode !== 0) return null;
    return p.stdout.toString().trim() || null;
  } catch {
    return null;
  }
}

export type RepoInfo = { project: string; root: string; branch: string | null };

export function repoInfo(cwd: string): RepoInfo | null {
  const root = git(cwd, ["rev-parse", "--show-toplevel"]);
  if (!root) return null;
  const remote = git(cwd, ["remote", "get-url", "origin"]);
  const project = remote ? normalizeRemoteUrl(remote) : null;
  if (!project) return null;
  return { project, root, branch: git(cwd, ["branch", "--show-current"]) };
}
