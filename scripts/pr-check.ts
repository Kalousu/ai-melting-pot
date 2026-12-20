// PR rules from CLAUDE.md ("Git and commits", "Handover") as a CI check (#17, #20).
//   bun scripts/pr-check.ts   in GitHub Actions (reads the pull_request event from GITHUB_EVENT_PATH)
// The PR body is untrusted input: it is only read from the event file here, never put into a shell command.
import { readFileSync } from "node:fs";

export type PullRequestInput = { branch: string; body: string; files: string[] };
export type PrFinding = { rule: string; detail: string };

const BRANCH = /^(\d+)-[a-z0-9]+(?:-[a-z0-9]+)*$/;
const STATUS_DOC = "docs/planung/11_Stand_und_Uebergabe.md";
/** Handover: the PR description keeps done / open / next step. */
const SECTIONS = ["Erledigt", "Offen", "Nächster Schritt"];

export function checkPullRequest({ branch, body, files }: PullRequestInput): PrFinding[] {
  const out: PrFinding[] = [];
  const m = BRANCH.exec(branch);
  if (!m) {
    out.push({ rule: "branch-name", detail: `branch "${branch}" must be <issue-number>-<short-title>, lowercase with dashes (e.g. 42-login-github)` });
  } else {
    const issue = m[1];
    const refs = [...body.matchAll(/\b(?:closes|fixes|resolves|refs)\s+#(\d+)\b/gi)].map((x) => x[1]);
    if (!refs.includes(issue)) out.push({ rule: "issue-link", detail: `PR description must contain "Closes #${issue}" (or "Refs #${issue}" if it does not finish the issue)` });
  }
  for (const s of SECTIONS) {
    if (!new RegExp(`\\b${s}\\b`, "i").test(body)) out.push({ rule: "handover", detail: `PR description needs a "${s}" section (CLAUDE.md, Handover)` });
  }
  // The status doc changes only in its own small PR (branch 19-stand-<date>), never mixed into issue work.
  if (files.includes(STATUS_DOC) && files.length > 1) {
    out.push({ rule: "status-doc", detail: `${STATUS_DOC} changes only in its own PR that changes nothing else (CLAUDE.md, Handover)` });
  }
  return out;
}

function changedFiles(base: string, head: string): string[] {
  const r = Bun.spawnSync(["git", "diff", "--name-only", "-z", `${base}...${head}`], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git diff: ${r.stderr.toString().trim()}`);
  return r.stdout.toString().split("\0").filter(Boolean);
}

if (import.meta.main) {
  const event = JSON.parse(readFileSync(process.env.GITHUB_EVENT_PATH ?? "", "utf8")) as {
    pull_request?: { head: { ref: string; sha: string }; base: { sha: string }; body: string | null };
  };
  const pr = event.pull_request;
  if (!pr) {
    console.log("pr-check: not a pull request, nothing to check");
    process.exit(0);
  }
  const findings = checkPullRequest({ branch: pr.head.ref, body: pr.body ?? "", files: changedFiles(pr.base.sha, pr.head.sha) });
  if (findings.length === 0) {
    console.log("pr-check: ok");
    process.exit(0);
  }
  console.error(`pr-check: ${findings.length} problem(s). Rules: CLAUDE.md "Git and commits" and "Handover".`);
  for (const f of findings) console.error(`  [${f.rule}] ${f.detail}`);
  process.exit(1);
}
