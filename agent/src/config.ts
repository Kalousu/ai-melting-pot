// Connector configuration (~/.config/amp/config.json) and token file (mode 600).
import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync, renameSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";
import { paths } from "./paths.ts";

export const ConfigSchema = z.object({
  relay_url: z.url(),
  /** Only sessions in these repos (normalized remotes) are reported. Nothing else leaves the machine. */
  projects: z.array(z.string()).default([]),
  /** Emergency brake: true → hooks do nothing at all. */
  disconnected: z.boolean().default(false),
  /** Require a run summary before stopping (E14). */
  require_summary: z.boolean().default(true),
  /** Installed release that hooks, MCP server and `amp` run (ADR 0003). */
  connector: z.object({ version: z.string(), path: z.string(), source: z.string().optional() }).optional(),
});
export type Config = z.infer<typeof ConfigSchema>;

export function loadConfig(): Config | null {
  try {
    return ConfigSchema.parse(JSON.parse(readFileSync(paths.config(), "utf8")));
  } catch {
    return null;
  }
}

export function saveConfig(cfg: Config): void {
  writeFileAtomic(paths.config(), JSON.stringify(cfg, null, 2) + "\n", 0o600);
}

export function loadToken(): string | null {
  if (process.env.AMP_TOKEN) return process.env.AMP_TOKEN;
  try {
    const t = readFileSync(paths.token(), "utf8").trim();
    return t || null;
  } catch {
    return null;
  }
}

export function saveToken(token: string): void {
  writeFileAtomic(paths.token(), token.trim() + "\n", 0o600);
}

export function writeFileAtomic(path: string, data: string, mode = 0o600): void {
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const tmp = `${path}.${process.pid}.${Math.random().toString(36).slice(2)}.tmp`;
  writeFileSync(tmp, data, { mode });
  chmodSync(tmp, mode);
  renameSync(tmp, path);
}

export function configExists(): boolean {
  return existsSync(paths.config());
}
