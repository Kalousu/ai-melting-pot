const SECRET_PATTERNS = {
  privateKeyBlock: /-----BEGIN [A-Z ]*PRIVATE KEY-----[\s\S]*?(-----END [A-Z ]*PRIVATE KEY-----|$)/g,
  githubToken: /\b(?:gh[pousr]_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})\b/g,
  anthropicOrOpenAiKey: /\bsk-(?:ant-)?[A-Za-z0-9_-]{16,}\b/g,
  awsAccessKeyId: /\bAKIA[0-9A-Z]{16}\b/g,
  slackToken: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g,
  jwt: /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}\b/g,
  authHeader: /\b(?:bearer|basic)\s+[A-Za-z0-9._~+/=-]{12,}/gi,
  urlCredentials: /\b[a-z][a-z0-9+.-]*:\/\/[^\s:/@]+:[^\s@/]+@/gi,
  namedValue: /\b([A-Za-z0-9_]*(?:password|passwd|secret|token|api[_-]?key|private[_-]?key|access[_-]?key)[A-Za-z0-9_]*)\s*[=:]\s*("[^"]*"|'[^']*'|\S+)/gi,
  longHex: /\b[A-Fa-f0-9]{40,}\b/g,
  longBase64: /\b[A-Za-z0-9+/]{40,}={0,2}(?![A-Za-z0-9+/=])/g,
};

export const REDACTED = "[REDACTED]";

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

export function sanitizeText(text: string, max: number): string {
  return truncate(redactSecrets(text), max);
}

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

const MAX_ISSUE = 999_999;
const valid = (n: number) => Number.isInteger(n) && n > 0 && n <= MAX_ISSUE;
const unique = (xs: number[]) => [...new Set(xs)].filter(valid);

export function issueRefsFromText(text: string): number[] {
  const out: number[] = [];
  for (const m of text.matchAll(/(?:^|[^\w&#])#(\d{1,6})\b/g)) out.push(Number(m[1]));
  for (const m of text.matchAll(/\/issues\/(\d{1,6})\b/g)) out.push(Number(m[1]));
  for (const m of text.matchAll(/\bissue\s+(\d{1,6})\b/gi)) out.push(Number(m[1]));
  return unique(out);
}

export function issueFromBranch(branch: string): number | null {
  const last = branch.split("/").pop() ?? branch;
  const m = /^(\d{1,6})(?:[-_]|$)/.exec(last) ?? /^(?:issue|gh|bug|feat|fix)[-_]?(\d{1,6})(?:[-_]|$)/i.exec(last);
  if (!m) return null;
  const n = Number(m[1]);
  return valid(n) ? n : null;
}

export function issueRefsFromPrText(text: string): number[] {
  const closing: number[] = [];
  for (const m of text.matchAll(/\b(?:close[sd]?|fix(?:e[sd])?|resolve[sd]?)\s*:?\s+#(\d{1,6})\b/gi)) closing.push(Number(m[1]));
  return unique([...closing, ...issueRefsFromText(text)]);
}

export function normalizeRemoteUrl(remote: string): string | null {
  const r = remote.trim();
  let host: string, path: string;
  const scp = /^(?:[^@\s]+@)?([^:/\s]+):(?!\/)([^\s]+)$/.exec(r);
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
