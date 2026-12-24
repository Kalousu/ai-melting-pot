// Helpers shared by connector and relay: secret redaction, truncation, error signatures,
// issue-number detection (E13) and project normalization. Pure functions, no I/O.

const SECRET_PATTERNS = {
  privateKeyBlock: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  githubToken: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g, // GitHub tokens
  anthropicOrOpenAiKey: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g, // Anthropic / OpenAI style keys
  awsAccessKeyId: /\bAKIA[0-9A-Z]{16}\b/g, // AWS access key id
  slackToken: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g, // Slack
  jwt: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g, // JWT
  authHeader: /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi, // auth headers
  urlCredentials: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/gi, // credentials in URLs
  namedValue: /\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)[A-Za-z0-9_]*)\s*[=:]\s*("[^"]*"|'[^']*'|\S+)/gi,
  longHex: /\b[A-Fa-f0-9]{40,}\b/g, // long hex strings (keys, hashes)
  longBase64: /\b[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/g, // long base64 blobs
};

export const REDACTED = "[REDACTED]";

/** Replace anything that looks like a secret. Errs on the side of redacting too much. */
export function redactSecrets(text: string): string {
  let out = text;
  for (const re of Object.values(SECRET_PATTERNS)) {
    out = out.replace(re, (match, name?: string) => {
      const isNamedValue = typeof name === "string" && match.startsWith(name);
      return isNamedValue ? `${name}=${REDACTED}` : REDACTED;
    });
  }
  return out;
}

export function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  const marker = "…";
  return text.slice(0, Math.max(0, max - marker.length)) + marker;
}

/** Redact, then truncate. Use for every free text that leaves the machine. */
export function sanitizeText(text: string, max: number): string {
  return truncate(redactSecrets(text), max);
}

/**
 * Normalized error signature for "same error n×" thresholds (requirement 6):
 * strips paths, numbers, quoted strings and hex ids so repeats of one problem match.
 */
export function errorSignature(tool: string, error: string): string {
  const firstLines = error
    .split("\n")
    .map((l) => l.trim())
    .filter(Boolean)
    .slice(0, 2)
    .join(" | ");
  const norm = redactSecrets(firstLines)
    .toLowerCase()
    .replace(/(["'`])(?:(?!\1).)*\1/g, "<str>")
    .replace(/(?:~|\.{1,2})?(?:\/[\w.@+-]+)+\/?/g, "<path>")
    .replace(/\b0x[0-9a-f]+\b|\b[0-9a-f]{8,}\b/g, "<id>")
    .replace(/\d+/g, "<n>")
    .replace(/\s+/g, " ")
    .trim();
  return truncate(`${tool.toLowerCase()}:${norm}`, 200);
}

// ---- issue detection (E13) ----

const MAX_ISSUE = 999_999;
const valid = (n: number) => Number.isInteger(n) && n > 0 && n <= MAX_ISSUE;
const unique = (xs: number[]) => [...new Set(xs)].filter(valid);

/** "#42", "issues/42", "issue 42" in free text (e.g. a prompt). Ignores "#fff", "C#", "&#39;". */
export function issueRefsFromText(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?:^|[^\w&#])#(\d{1,6})\b/g)) out.push(Number(m[1]));
  for (const m of text.matchAll(/\/issues\/(\d{1,6})\b/g)) out.push(Number(m[1]));
  for (const m of text.matchAll(/\bissue\s+(\d{1,6})\b/gi)) out.push(Number(m[1]));
  return unique(out);
}

/** Branch naming "<issue-nr>-<short-title>" (CLAUDE.md), also "feature/42-x", "issue-42", "gh-42". */
export function issueFromBranch(branch: string): number | null {
  const last = branch.split("/").pop() ?? branch;
  const m = /^(\d{1,6})(?:[-_]|$)/.exec(last) ?? /^(?:issue|gh|bug|feat|fix)[-_]?(\d{1,6})(?:[-_]|$)/i.exec(last);
  if (!m) return null;
  const n = Number(m[1]);
  return valid(n) ? n : null;
}

/** Issues a PR links via closing keywords ("closes #42") or plain references. Closing keywords first. */
export function issueRefsFromPrText(text: string): number[] {
  const closing: number[] = [];
  for (const m of text.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d{1,6})\b/gi)) closing.push(Number(m[1]));
  return unique([...closing, ...issueRefsFromText(text)]);
}

// ---- project ----

/**
 * Normalize a git remote URL to "host/owner/repo" without credentials or ".git".
 * Returns null for anything that does not look like a remote.
 */
export function normalizeRemoteUrl(remote: string): string | null {
  const r = remote.trim();
  let host: string, path: string;
  const scp = /^(?:[^@\s]+@)?([^:/\s]+):(?!\/)([^\s]+)$/.exec(r); // git@github.com:org/repo.git
  if (scp && !r.includes("://")) {
    host = scp[1]!;
    path = scp[2]!;
  } else {
    try {
      const u = new URL(r);
      if (!u.hostname) return null;
      host = u.hostname;
      path = u.pathname;
    } catch {
      return null;
    }
  }
  path = path.replace(/^\/+|\/+$/g, "").replace(/\.git$/, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(path)) return null;
  return `${host.toLowerCase()}/${path.toLowerCase()}`;
}
