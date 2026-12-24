// `amp install` / `amp uninstall`: hooks in the USER settings (E3, never in the repo),
// MCP server in the user scope, token in a 600 file, `amp` command. Idempotent; backs up settings.json.
// Hooks run a fixed release file (ADR 0003), so switching branches in the clone changes nothing.
import { copyFileSync, existsSync, readFileSync, rmSync } from "node:fs";
import { delimiter, join, resolve } from "node:path";
import { loadConfig, saveConfig, saveToken, writeFileAtomic, type Config } from "./config.ts";
import { DECISION_TOOL, SUMMARY_TOOL } from "./map.ts";
import { claudeSettingsPath, paths } from "./paths.ts";
import { VERSION, selfEntry } from "./version.ts";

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

const q = (s: string) => (/^[\w./@:+-]+$/.test(s) ? s : `'${s.replace(/'/g, `'\\''`)}'`);
export const hookCommand = (entry = selfEntry()) => `${q(process.execPath)} ${q(entry)} hook`;
/** Ours: a release file (amp.js) or, from before ADR 0003, the clone's cli.ts. Windows settings hold backslash paths (#8). */
export const isOurs = (cmd: unknown): boolean => {
  if (typeof cmd !== "string") return false;
  return /(\/agent\/src\/cli\.ts|\/amp\.js)['"]? hook$/.test(cmd.replace(/\\/g, "/"));
};
const fromClone = (cmd: unknown) => typeof cmd === "string" && /\/agent\/src\/cli\.ts['"]? hook$/.test(cmd.replace(/\\/g, "/"));

type HookEntry = { matcher?: string; hooks: { type: string; command?: string; timeout?: number }[] };
type Permissions = { allow?: string[]; [k: string]: unknown };
type Settings = { hooks?: Record<string, HookEntry[]>; permissions?: Permissions; [k: string]: unknown };

/** Allowed in user settings; the tools only exist in listed team repos (see mcp.ts), so this grants nothing elsewhere. */
export const TOOL_PERMISSIONS = [SUMMARY_TOOL, DECISION_TOOL];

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

/** Removes our hook handlers and our permission entries, keeps everything else untouched. */
export function withoutOurHooks(s: Settings): Settings {
  s = withoutOurPermissions(s);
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

export function withOurHooks(s: Settings, entry = selfEntry()): Settings {
  const out = withoutOurHooks(s);
  const hooks = { ...(out.hooks ?? {}) };
  for (const ev of HOOK_EVENTS) {
    hooks[ev] = [...(hooks[ev] ?? []), { hooks: [{ type: "command", command: hookCommand(entry), timeout: 10 }] }];
  }
  const permissions = { ...(out.permissions ?? {}), allow: [...(out.permissions?.allow ?? []), ...TOOL_PERMISSIONS] };
  return { ...out, hooks, permissions };
}

function withoutOurPermissions(s: Settings): Settings {
  const allow = s.permissions?.allow;
  if (!Array.isArray(allow) || !allow.some((a) => TOOL_PERMISSIONS.includes(a))) return s;
  const { permissions, ...rest } = s;
  const { allow: _a, ...otherPerms } = permissions!;
  const kept = allow.filter((a) => !TOOL_PERMISSIONS.includes(a));
  const next: Permissions = kept.length ? { ...otherPerms, allow: kept } : otherPerms;
  return Object.keys(next).length ? { ...rest, permissions: next } : rest;
}

/**
 * "incomplete": an older install lacks newer hooks (e.g. SubagentStop) → run install again.
 * "clone": hooks still run the clone's cli.ts (before ADR 0003) and change with every branch switch → run install again.
 */
export function hooksStatus(): "installed" | "incomplete" | "clone" | "missing" {
  try {
    const s = readSettings();
    const ours = HOOK_EVENTS.flatMap((ev) => (s.hooks?.[ev] ?? []).flatMap((e) => e.hooks.filter((h) => isOurs(h.command))));
    const n = HOOK_EVENTS.filter((ev) => s.hooks?.[ev]?.some((e) => e.hooks.some((h) => isOurs(h.command)))).length;
    if (n === 0) return "missing";
    if (n < HOOK_EVENTS.length) return "incomplete";
    return ours.some((h) => fromClone(h.command)) ? "clone" : "installed";
  } catch {
    return "missing";
  }
}

const LAUNCHER_MARK = "amp connector launcher";
export const launcherPath = () => join(paths.bin(), process.platform === "win32" ? "amp.cmd" : "amp");

function launcherText(entry: string): string {
  return process.platform === "win32"
    ? `@echo off\r\nrem ${LAUNCHER_MARK} (written by amp install)\r\n"${process.execPath}" "${entry}" %*\r\n`
    : `#!/bin/sh\n# ${LAUNCHER_MARK} (written by amp install)\nexec ${q(process.execPath)} ${q(entry)} "$@"\n`;
}

const isOurLauncher = (p: string) => existsSync(p) && readFileSync(p, "utf8").includes(LAUNCHER_MARK);

/** The `amp` command: a two-line script that starts the installed release. Never replaces a foreign `amp`. */
function writeLauncher(entry: string): string {
  const p = launcherPath();
  if (existsSync(p) && !isOurLauncher(p)) return `${p} exists and is not ours; left untouched (run: bun ${entry})`;
  writeFileAtomic(p, launcherText(entry), 0o755);
  const onPath = (process.env.PATH ?? "").split(delimiter).some((d) => d && resolve(d) === resolve(paths.bin()));
  return onPath ? `command amp → ${p}` : `command amp → ${p}; add ${paths.bin()} to your PATH to type just "amp" (see README)`;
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

/**
 * `project`: repo to add (all earlier ones stay). `entry`: the release file hooks, MCP server and `amp` run
 * (default: this connector itself). `source`: the clone releases are built from, for later `amp install`.
 */
export type InstallOptions = {
  relayUrl: string;
  token: string;
  project?: string;
  verify?: boolean;
  entry?: string;
  version?: string;
  source?: string;
};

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
    if (res.status === 401) throw new Error("relay refused the token (replace it in the dashboard, then run install --new-token)");
    if (!res.ok) throw new Error(`relay answered ${res.status}`);
  }

  const entry = o.entry ?? selfEntry();
  const prev = loadConfig();
  const projects = [...new Set([...(prev?.projects ?? []), ...(o.project ? [o.project] : [])])];
  if (!projects.length) throw new Error("no team repo given (run inside the team repo or pass --project)");
  const source = o.source ?? prev?.connector?.source;
  const cfg: Config = {
    relay_url: url.origin,
    projects,
    disconnected: false,
    require_summary: prev?.require_summary ?? true,
    connector: { version: o.version ?? VERSION ?? "clone", path: entry, ...(source ? { source } : {}) },
  };
  saveConfig(cfg);
  saveToken(o.token);
  writeSettings(withOurHooks(readSettings(), entry));
  notes.push(`hooks and permission for ${TOOL_PERMISSIONS.join(", ")} added to ${claudeSettingsPath()} (backup: settings.json.amp-backup)`);

  runClaude(["mcp", "remove", "-s", "user", "amp"]);
  if (runClaude(["mcp", "add", "-s", "user", "amp", "--", process.execPath, entry, "mcp"])) notes.push("MCP server 'amp' added (user scope)");
  else notes.push(`could not add the MCP server automatically; run: claude mcp add -s user amp -- ${process.execPath} ${entry} mcp`);
  notes.push(writeLauncher(entry));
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
  if (isOurLauncher(launcherPath())) {
    rmSync(launcherPath(), { force: true });
    notes.push("command amp removed");
  }
  if (purge) {
    for (const p of [paths.config(), paths.token(), paths.outbox(), paths.state(), paths.log(), paths.versions()]) rmSync(p, { recursive: true, force: true });
    notes.push("local config, token, outbox, state and installed versions deleted");
  }
  return notes;
}
