#!/usr/bin/env bun
// amp – connector CLI: hook | mcp | install | uninstall | disconnect | connect | status | flush
import { rmSync } from "node:fs";
import { loadConfig, loadToken, saveConfig } from "./config.ts";
import { repoInfo } from "./git.ts";
import { log, runHook } from "./hook.ts";
import { hooksInstalled, install, uninstall } from "./install.ts";
import { runMcp } from "./mcp.ts";
import { backgroundFlush, flush, pending } from "./outbox.ts";
import { paths } from "./paths.ts";

const SHARED = `What is shared with the relay (only for repos listed under "projects"):
  - session start/stop/end, which tool ran (Read, Edit, Bash …), repo-relative file path or a
    shortened command with secrets removed, error messages (shortened, secrets removed)
  - issue number found in your prompt (only the number), current branch name
  - the run summary your agent writes with publish_summary
Never shared: prompt texts, file contents, tool outputs, Claude's answers, anything outside the listed repos.`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

async function main(): Promise<number> {
  const cmd = process.argv[2];
  switch (cmd) {
    case "hook": {
      try {
        const out = await runHook(await Bun.stdin.text());
        if (out.stdout) process.stdout.write(out.stdout);
      } catch (e) {
        log(`hook error: ${(e as Error).message}`);
      }
      return 0; // never block the agent because of the connector
    }
    case "mcp":
      await runMcp();
      return -1; // keep the process alive; the stdio transport ends it
    case "install": {
      const relayUrl = arg("relay");
      if (!relayUrl) {
        console.error("usage: amp install --relay https://<dashboard> [--project <remote>]   (token via AMP_TOKEN or stdin)");
        return 2;
      }
      const token = (process.env.AMP_TOKEN ?? (process.stdin.isTTY ? (prompt("Token aus dem Dashboard:") ?? "") : await Bun.stdin.text())).trim();
      const project = arg("project") ?? repoInfo(process.cwd())?.project;
      if (!project) {
        console.error("run inside the team repo (needs a git remote 'origin') or pass --project");
        return 2;
      }
      const notes = await install({ relayUrl, token, project, verify: !process.argv.includes("--no-verify") });
      console.log(`connected ${project} → ${relayUrl}`);
      for (const n of notes) console.log(`  - ${n}`);
      console.log(`\n${SHARED}\n\nEmergency brake: amp disconnect`);
      return 0;
    }
    case "uninstall":
      for (const n of uninstall(process.argv.includes("--purge"))) console.log(n);
      return 0;
    case "disconnect": {
      const cfg = loadConfig();
      if (cfg) saveConfig({ ...cfg, disconnected: true });
      rmSync(paths.outbox(), { recursive: true, force: true });
      console.log("disconnected: hooks do nothing until `amp connect`; unsent events deleted.");
      return 0;
    }
    case "connect": {
      const cfg = loadConfig();
      if (!cfg) {
        console.error("not installed; run amp install first");
        return 1;
      }
      saveConfig({ ...cfg, disconnected: false });
      console.log("connected again.");
      return 0;
    }
    case "status": {
      const cfg = loadConfig();
      console.log(`config:     ${cfg ? paths.config() : "not installed"}`);
      if (cfg) {
        console.log(`relay:      ${cfg.relay_url}`);
        console.log(`projects:   ${cfg.projects.join(", ") || "(none)"}`);
        console.log(`state:      ${cfg.disconnected ? "DISCONNECTED (emergency brake on)" : "connected"}`);
      }
      console.log(`token:      ${loadToken() ? "present" : "missing"}`);
      console.log(`hooks:      ${hooksInstalled() ? "installed (user settings)" : "not installed"}`);
      console.log(`outbox:     ${pending().length} unsent events`);
      console.log(`\n${SHARED}`);
      return 0;
    }
    case "flush": {
      const cfg = loadConfig();
      const token = loadToken();
      if (!cfg || !token || cfg.disconnected) return 1;
      if (process.argv.includes("--background")) {
        const r = await backgroundFlush(cfg.relay_url, token);
        return r && !r.error ? 0 : 1;
      }
      const r = await flush(cfg.relay_url, token, 10_000);
      console.log(r);
      return r.error ? 1 : 0;
    }
    default:
      console.error("usage: amp hook|mcp|install|uninstall|disconnect|connect|status|flush");
      return 2;
  }
}

const code = await main();
if (code >= 0) process.exit(code);
