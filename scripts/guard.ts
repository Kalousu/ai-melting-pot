// Hard gates for repo rules from CLAUDE.md and 10_Arbeitsregeln_fuer_Claude.md (#17).
//   bun scripts/guard.ts            check all tracked files and package.json files
//   bun scripts/guard.ts --staged   check the staged version of staged files and the commit author (pre-commit)
//   bun scripts/guard.ts --commits <base>..<head>
//                                   check every commit of a PR: files it adds or changes and its author (CI).
//                                   A secret added in one commit and deleted in the next stays in the PR history.
// Exit code 1 when a rule is broken. No allowlist comments on purpose: fix the content or the rule.
import { readFileSync } from "node:fs";

export type Finding = { file: string; line?: number; rule: string; detail: string };
export type FileInput = { path: string; content: string };

/** CLAUDE.md, "Tech stack": the only allowed runtime dependencies (plus our own workspace packages). */
export const ALLOWED_DEPENDENCIES = new Set(["react", "react-dom", "@modelcontextprotocol/sdk", "zod"]);
/** Tooling and type packages only; adding anything here needs approval by Kevin or Katrin like a dependency. */
export const ALLOWED_DEV_DEPENDENCIES = new Set(["typescript", "@types/bun", "@types/react", "@types/react-dom"]);
const WORKSPACE_PREFIX = "@amp/";

const FORBIDDEN_PATHS: { re: RegExp; why: string }[] = [
  { re: /(^|\/)\.env(\.(?!example$)[^/]*)?$/, why: ".env files hold secrets" },
  { re: /\.(sqlite|sqlite3|db)(-wal|-shm|-journal)?$/, why: "SQLite files hold events and personal data" },
  { re: /\.log$/, why: "logs may hold session ids, paths and outputs" },
  { re: /^data\//, why: "data/ is local relay state" },
  { re: /\.(pem|key|p12|pfx)$|(^|\/)id_(rsa|ed25519|ecdsa|dsa)(\.pub)?$/, why: "key files" },
  { re: /(^|\/)\.claude\/settings\.local\.json$/, why: "personal Claude Code settings" },
  { re: /(^|\/)\.claude\/hooks\//, why: "hooks only in user settings, never in the repo (E3)" },
];

const SECRET_PATTERNS: { re: RegExp; what: string }[] = [
  { re: /\bgh[pousr]_[A-Za-z0-9]{36,}\b/, what: "GitHub token" },
  { re: /\bgithub_pat_[A-Za-z0-9_]{40,}\b/, what: "GitHub fine-grained token" },
  { re: /\bsk-ant-[A-Za-z0-9_-]{20,}/, what: "Anthropic API key" },
  { re: /\bAKIA[0-9A-Z]{16}\b/, what: "AWS access key" },
  { re: /\bxox[abprs]-[A-Za-z0-9-]{10,}/, what: "Slack token" },
  { re: /-----BEGIN [A-Z ]*PRIVATE KEY-----/, what: "private key" },
  { re: /\bamp_[A-Za-z0-9_-]{43}(?![A-Za-z0-9_-])/, what: "relay token (amp_ + 32 random bytes)" },
];

const PERSONAL_PATTERNS: { re: RegExp; what: string }[] = [
  // placeholder and service accounts are fine: /home/someone/, /home/amp/ (relay system user)
  { re: /\/home\/(?!(?:someone|user|username|amp|runner|example)\/)[a-z_][a-z0-9_.-]*\//, what: "home path (use ~/... or <user>)" },
  { re: /\/Users\/[A-Za-z][A-Za-z0-9_.-]*\//, what: "macOS home path (use ~/...)" },
  { re: /[A-Za-z]:\\\\?Users\\\\?[A-Za-z][^\\\s]*\\/, what: "Windows home path (use %USERPROFILE% or <user>)" },
  { re: /\/tmp\/claude-\d+\//, what: "local Claude tmp path" },
];

const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}\b/g;
const ALLOWED_EMAIL = [
  /@users\.noreply\.github\.com$/i,
  /^noreply@anthropic\.com$/i,
  /@github\.com$/i, // ssh remotes and URL credentials in tests, not mailboxes
  /@example\.(com|org|net)$/i,
  /@[a-z0-9.-]+\.(example|invalid|test|local)$/i,
];

// built from parts so this file passes its own check
const SKIP_PERMISSIONS = "--dangerously-" + "skip-permissions";
const CODE_FILE = /\.(ts|tsx|js|mjs|cjs|sh|json|sql)$|(^|\/)\.githooks\//;
const BINARY_FILE = /\.(webp|png|jpe?g|gif|ico|pdf|woff2?|ttf|otf|zip|gz)$/i;

export function checkPath(path: string): Finding[] {
  return FORBIDDEN_PATHS.filter((f) => f.re.test(path)).map((f) => ({ file: path, rule: "forbidden-file", detail: f.why }));
}

export function checkContent({ path, content }: FileInput): Finding[] {
  if (BINARY_FILE.test(path) || content.includes("\0")) return [];
  const out: Finding[] = [];
  const lines = content.split("\n");
  lines.forEach((text, i) => {
    const line = i + 1;
    for (const p of SECRET_PATTERNS) if (p.re.test(text)) out.push({ file: path, line, rule: "secret", detail: p.what });
    for (const p of PERSONAL_PATTERNS) if (p.re.test(text)) out.push({ file: path, line, rule: "personal-data", detail: p.what });
    for (const m of text.matchAll(EMAIL)) {
      if (!ALLOWED_EMAIL.some((re) => re.test(m[0]))) out.push({ file: path, line, rule: "personal-data", detail: `email address ${mask(m[0])}` });
    }
    if (CODE_FILE.test(path) && text.includes(SKIP_PERMISSIONS)) {
      out.push({ file: path, line, rule: "forbidden-flag", detail: `${SKIP_PERMISSIONS} is never used` });
    }
  });
  if (/(^|\/)\.claude\/settings\.json$/.test(path) && /"hooks"\s*:/.test(content)) {
    out.push({ file: path, rule: "hooks-in-repo", detail: "hooks only in user settings, never in the repo (E3)" });
  }
  return out;
}

export function checkPackageJson({ path, content }: FileInput): Finding[] {
  if (!/(^|\/)package\.json$/.test(path)) return [];
  let pkg: { dependencies?: Record<string, string>; devDependencies?: Record<string, string>; optionalDependencies?: Record<string, string>; peerDependencies?: Record<string, string> };
  try {
    pkg = JSON.parse(content);
  } catch {
    return [{ file: path, rule: "dependency", detail: "package.json does not parse" }];
  }
  const out: Finding[] = [];
  const check = (deps: Record<string, string> | undefined, allowed: Set<string>, kind: string) => {
    for (const name of Object.keys(deps ?? {})) {
      if (name.startsWith(WORKSPACE_PREFIX) || allowed.has(name)) continue;
      out.push({ file: path, rule: "dependency", detail: `${kind} "${name}" is not allowed (CLAUDE.md, Tech stack; needs approval by Kevin or Katrin)` });
    }
  };
  check(pkg.dependencies, ALLOWED_DEPENDENCIES, "dependency");
  check(pkg.optionalDependencies, ALLOWED_DEPENDENCIES, "optional dependency");
  check(pkg.peerDependencies, ALLOWED_DEPENDENCIES, "peer dependency");
  check(pkg.devDependencies, ALLOWED_DEV_DEPENDENCIES, "dev dependency");
  return out;
}

/** CLAUDE.md, "Git and commits": author email is the GitHub noreply address. */
export function checkAuthorEmail(email: string): Finding[] {
  return /@users\.noreply\.github\.com$/i.test(email) ? [] : [{ file: "(commit author)", rule: "author-email", detail: `use your GitHub noreply address, not ${mask(email)}` }];
}

export function checkAll(files: FileInput[]): Finding[] {
  return files.flatMap((f) => [...checkPath(f.path), ...checkContent(f), ...checkPackageJson(f)]);
}

/** Never print a found address or secret in full: the output may end up in logs or chats. */
function mask(s: string): string {
  return s.length <= 4 ? "****" : `${s.slice(0, 2)}…${s.slice(-Math.min(12, Math.floor(s.length / 3)))}`;
}

// ---- git access ----
function git(args: string[]): string {
  const r = Bun.spawnSync(["git", ...args], { stdout: "pipe", stderr: "pipe" });
  if (r.exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${r.stderr.toString().trim()}`);
  return r.stdout.toString();
}
const nul = (s: string) => s.split("\0").filter(Boolean);

export function trackedFiles(): FileInput[] {
  return nul(git(["ls-files", "-z"])).map((path) => ({ path, content: readWorkingFile(path) }));
}

function readWorkingFile(path: string): string {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return ""; // deleted in the working tree but still tracked
  }
}

export function stagedFiles(): FileInput[] {
  return nul(git(["diff", "--cached", "--name-only", "--diff-filter=ACMR", "-z"])).map((path) => ({ path, content: git(["show", `:${path}`]) }));
}

function authorEmail(): string {
  return /<([^>]*)>/.exec(git(["var", "GIT_AUTHOR_IDENT"]))?.[1] ?? "";
}

/** Every commit in `range` (e.g. base..head): its author and the files it adds or changes, as of that commit. */
export function commitFindings(range: string): Finding[] {
  const out: Finding[] = [];
  for (const sha of git(["rev-list", "--no-merges", range]).split("\n").filter(Boolean)) {
    const short = sha.slice(0, 8);
    const tag = (f: Finding): Finding => ({ ...f, file: `${short} ${f.file}` });
    out.push(...checkAuthorEmail(git(["show", "-s", "--format=%ae", sha]).trim()).map(tag));
    const paths = nul(git(["diff-tree", "--no-commit-id", "--name-only", "-r", "-z", "--diff-filter=ACMR", "--root", sha]));
    out.push(...checkAll(paths.map((path) => ({ path, content: git(["show", `${sha}:${path}`]) }))).map(tag));
  }
  return out;
}

if (import.meta.main) {
  const staged = process.argv.includes("--staged");
  const rangeAt = process.argv.indexOf("--commits");
  const range = rangeAt > 0 ? process.argv[rangeAt + 1] : undefined;
  if (rangeAt > 0 && !range?.includes("..")) {
    console.error("guard: --commits needs a range like <base>..<head>");
    process.exit(2);
  }
  const findings = range
    ? commitFindings(range)
    : staged
      ? [...checkAll(stagedFiles()), ...checkAuthorEmail(authorEmail())]
      : checkAll(trackedFiles());
  if (findings.length === 0) {
    console.log(`guard: ok (${range ? `commits ${range}` : staged ? "staged files" : "tracked files"})`);
    process.exit(0);
  }
  console.error(`guard: ${findings.length} problem(s) – commit blocked. Rules: CLAUDE.md "Git and commits", "Tech stack", "Security".`);
  for (const f of findings) console.error(`  ${f.file}${f.line ? `:${f.line}` : ""}  [${f.rule}] ${f.detail}`);
  process.exit(1);
}
