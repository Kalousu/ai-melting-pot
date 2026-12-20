// `amp install` / `amp uninstall`: hooks in the USER settings (E3, never in the repo),
// MCP server in the user scope, token in a 600 file. Idempotent; backs up settings.json.
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { resolve } from "node:path";
import { loadConfig, saveConfig, saveToken, writeFileAtomic, type Config } from "./config.ts";
import { claudeSettingsPath, paths } from "./paths.ts";

export const HOOK_EVENTS = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "SubagentStop",
  "SessionEnd",
] as const;

const CLI = resolve(import.meta.dir, "cli.ts");
const q = (s: string) => (/^[\w./@:+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
export const hookCommand = () => `${q(process.execPath)} ${q(CLI)} hook`;
/** Windows settings.json holds backslash paths (#8). */
export const isOurs = (cmd: unknown): boolean => {
  if (typeof cmd !== "string") return false;
  const c = cmd.replace(/\\/g, "/");
  return /cli\.ts['"]? hook$/.test(c) && c.includes("agent/src/cli.ts");
};

type HookEntry = { matcher?: string; hooks: { type: string; command?: string; timeout?: number }[] };
type Permissions = { allow?: string[]; [k: string]: unknown };
type Settings = { hooks?: Record<string, HookEntry[]>; permissions?: Permissions; [k: string]: unknown };

/** Allowed in user settings; the tool itself only exists in listed team repos (see mcp.ts), so this grants nothing elsewhere. */
export const SUMMARY_PERMISSION = "mcp__amp__publish_summary";

function readSettings(): Settings {
  const p = claudeSettingsPath();
  if (!existsSync(p)) return {};
  const text = readFileSync(p, "utf8");
  if (!text.trim()) return {};
  return JSON.parse(text) as Settings; // throws on invalid JSON → we never overwrite a file we cannot read
}

function writeSettings(s: Settings): void {
  const p = claudeSettingsPath();
  if (existsSync(p) && !existsSync(`${p}.amp-backup`)) copyFileSync(p, `${p}.amp-backup`);
  writeFileAtomic(p, JSON.stringify(s, null, 2) + "\n", 0o600);
}

/** Removes our hook handlers and our permission entry, keeps everything else untouched. */
export function withoutOurHooks(s: Settings): Settings {
  s = withoutOurPermission(s);
  if (!s.hooks) return s;
  const hooks: Record<string, HookEntry[]> = {};
  for (const [ev, entries] of Object.entries(s.hooks)) {
    const kept = entries
      .map((e) => ({ ...e, hooks: e.hooks.filter((h) => !isOurs(h.command)) }))
      .filter((e) => e.hooks.length > 0);
    if (kept.length) hooks[ev] = kept;
  }
  const { hooks: _old, ...rest } = s;
  return Object.keys(hooks).length ? { ...rest, hooks } : rest;
}

export function withOurHooks(s: Settings): Settings {
  const out = withoutOurHooks(s);
  const hooks = { ...(out.hooks ?? {}) };
  for (const ev of HOOK_EVENTS) {
    hooks[ev] = [...(hooks[ev] ?? []), { hooks: [{ type: "command", command: hookCommand(), timeout: 10 }] }];
  }
  const permissions = { ...(out.permissions ?? {}), allow: [...(out.permissions?.allow ?? []), SUMMARY_PERMISSION] };
  return { ...out, hooks, permissions };
}

function withoutOurPermission(s: Settings): Settings {
  const allow = s.permissions?.allow;
  if (!Array.isArray(allow) || !allow.includes(SUMMARY_PERMISSION)) return s;
  const { permissions, ...rest } = s;
  const { allow: _a, ...otherPerms } = permissions!;
  const kept = allow.filter((a) => a !== SUMMARY_PERMISSION);
  const next: Permissions = kept.length ? { ...otherPerms, allow: kept } : otherPerms;
  return Object.keys(next).length ? { ...rest, permissions: next } : rest;
}

/** "incomplete": an older install lacks newer hooks (e.g. SubagentStop) → run install again. */
export function hooksStatus(): "installed" | "incomplete" | "missing" {
  try {
    const s = readSettings();
    const n = HOOK_EVENTS.filter((ev) => s.hooks?.[ev]?.some((e) => e.hooks.some((h) => isOurs(h.command)))).length;
    return n === HOOK_EVENTS.length ? "installed" : n > 0 ? "incomplete" : "missing";
  } catch {
    return "missing";
  }
}

function runClaude(args: string[]): boolean {
  if (process.env.AMP_SKIP_CLAUDE_CLI === "1") return true;
  try {
    const p = Bun.spawnSync(["claude", ...args], { stdout: "ignore", stderr: "pipe", timeout: 20_000 });
    return p.exitCode === 0;
  } catch {
    return false;
  }
}

export type InstallOptions = { relayUrl: string; token: string; project: string; verify?: boolean };

export async function install(o: InstallOptions): Promise<string[]> {
  const notes: string[] = [];
  const url = new URL(o.relayUrl);
  if (url.protocol !== "https:" && !["localhost", "127.0.0.1"].includes(url.hostname)) {
    throw new Error("relay must use https (http only for localhost)");
  }
  if (!/^amp_[\w-]{20,}$/.test(o.token)) throw new Error("token has an unexpected format");

  if (o.verify !== false) {
    const res = await fetch(new URL("/api/cursor", url), { headers: { authorization: `Bearer ${o.token}` }, signal: AbortSignal.timeout(5000) }).catch(
      (e: Error) => {
        throw new Error(`relay not reachable: ${e.message}`);
      },
    );
    if (res.status === 401) throw new Error("relay refused the token");
    if (!res.ok) throw new Error(`relay answered ${res.status}`);
  }

  const prev = loadConfig();
  const cfg: Config = {
    relay_url: url.origin,
    projects: [...new Set([...(prev?.projects ?? []), o.project])],
    disconnected: false,
    require_summary: prev?.require_summary ?? true,
  };
  saveConfig(cfg);
  saveToken(o.token);
  writeSettings(withOurHooks(readSettings()));
  notes.push(`hooks and permission for ${SUMMARY_PERMISSION} added to ${claudeSettingsPath()} (backup: settings.json.amp-backup)`);

  runClaude(["mcp", "remove", "-s", "user", "amp"]);
  if (runClaude(["mcp", "add", "-s", "user", "amp", "--", process.execPath, CLI, "mcp"])) notes.push("MCP server 'amp' added (user scope)");
  else notes.push(`could not add the MCP server automatically; run: claude mcp add -s user amp -- ${process.execPath} ${CLI} mcp`);
  return notes;
}

export function uninstall(purge = false): string[] {
  const notes: string[] = [];
  try {
    writeSettings(withoutOurHooks(readSettings()));
    notes.push("hooks removed");
  } catch (e) {
    notes.push(`could not read settings.json, left untouched: ${(e as Error).message}`);
  }
  if (runClaude(["mcp", "remove", "-s", "user", "amp"])) notes.push("MCP server removed");
  if (purge) {
    for (const p of [paths.config(), paths.token(), paths.outbox(), paths.state(), paths.log()]) rmSync(p, { recursive: true, force: true });
    notes.push("local config, token, outbox and state deleted");
  }
  return notes;
}
