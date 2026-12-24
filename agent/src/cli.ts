#!/usr/bin/env bun
// amp – connector CLI: hook | mcp | install | uninstall | disconnect | connect | status | flush
import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { buildDev, buildRelease, type Release } from "./build.ts";
import { loadConfig, loadToken, saveConfig } from "./config.ts";
import { repoInfo } from "./git.ts";
import { log, runHook } from "./hook.ts";
import { hooksStatus, install, launcherPath, uninstall } from "./install.ts";
import { runMcp } from "./mcp.ts";
import { backgroundFlush, flush, pending } from "./outbox.ts";
import { paths } from "./paths.ts";
import { SecretAborted, canReadHidden, readHidden } from "./secret.ts";
import { VERSION, selfEntry, sourceRepo } from "./version.ts";

const SHARED = `What is shared with the relay (only for repos listed under "projects"):
  - session start/stop/end, which tool ran (Read, Edit, Bash …), repo-relative file path or a
    shortened command with secrets removed, error messages (shortened, secrets removed)
  - issue number found in your prompt (only the number), current branch name
  - what your agent writes with publish_summary (run summary) and publish_decision (decision and reason)
Never shared: prompt texts, file contents, tool outputs, Claude's answers, anything outside the listed repos.`;

function arg(name: string): string | undefined {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? process.argv[i + 1] : undefined;
}

const INSTALL_USAGE = `usage: amp install [--relay https://<dashboard>] [--project <remote>] [--version <x.y.z> | --dev] [--new-token]
  First install: run inside the team repo; the token is asked for (hidden) or read from AMP_TOKEN / stdin.
  Update: git pull in your clone, then amp install (installs the newest connector-v<x.y.z> tag).`;

/** Token never echoed (#7): hidden terminal input, else AMP_TOKEN or stdin (pipe). */
async function readToken(): Promise<string> {
  if (!process.stdin.isTTY) return await Bun.stdin.text();
  if (!canReadHidden()) throw new Error("cannot hide terminal input here; pass the token via AMP_TOKEN or stdin instead");
  const token = await readHidden("Token aus dem Dashboard einfügen (die Eingabe bleibt unsichtbar), dann Enter: ");
  if (token.trim()) console.log("Token erhalten.");
  return token;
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
    case "install":
      return await installCommand();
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
      const hooks = hooksStatus();
      const hookText = {
        installed: "installed (user settings)",
        incomplete: "incomplete: run amp install again",
        clone: "run from your clone and change with every branch switch: run install again",
        missing: "not installed",
      }[hooks];
      console.log(`hooks:      ${hookText}`);
      if (cfg?.connector) console.log(`connector:  ${cfg.connector.version} (${cfg.connector.path})`);
      console.log(`command:    ${existsSync(launcherPath()) ? `amp → ${launcherPath()}` : "not installed"}`);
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

/**
 * install: pick the release (newest tag of the clone, --version, --dev, or the running release itself),
 * build it if needed, then let that release register itself, so hook list and code always match (ADR 0003).
 */
async function installCommand(): Promise<number> {
  const cfg = loadConfig();
  const relayUrl = arg("relay") ?? cfg?.relay_url;
  if (!relayUrl) {
    console.error(INSTALL_USAGE);
    return 2;
  }
  // Only the first install takes the current repo implicitly; later ones never add a repo by accident.
  const here = repoInfo(process.cwd())?.project;
  const project = arg("project") ?? (cfg?.projects.length ? undefined : here);
  if (!project && !cfg?.projects.length) {
    console.error("run the first install inside the team repo (needs a git remote 'origin') or pass --project");
    return 2;
  }
  const registering = process.argv.includes("--register");
  const source = process.env.AMP_SOURCE || sourceRepo() || cfg?.connector?.source;

  let release: Release;
  try {
    if (registering) release = { version: VERSION ?? "clone", file: selfEntry(), built: false };
    else release = await chooseRelease(source);
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }

  let token: string;
  try {
    const stored = process.argv.includes("--new-token") ? null : loadToken();
    if (stored && !registering) console.log("using the stored token (install --new-token to replace it)");
    token = (stored ?? (await readToken())).trim();
  } catch (e) {
    console.error(e instanceof SecretAborted ? "aborted" : (e as Error).message);
    return e instanceof SecretAborted ? 130 : 2;
  }

  if (release.file !== selfEntry()) {
    console.log(`connector ${release.version}${release.built ? " built" : " already built"}: ${release.file}`);
    const args = [process.execPath, release.file, "install", "--register", "--relay", relayUrl];
    if (project) args.push("--project", project);
    if (process.argv.includes("--no-verify")) args.push("--no-verify");
    const env = { ...process.env, AMP_TOKEN: token, AMP_SOURCE: source ?? "" };
    const child = Bun.spawnSync(args, { stdin: "ignore", stdout: "inherit", stderr: "inherit", env });
    return child.exitCode ?? 1;
  }

  let notes: string[];
  try {
    notes = await install({ relayUrl, token, project, verify: !process.argv.includes("--no-verify"), entry: release.file, version: release.version, source });
  } catch (e) {
    console.error((e as Error).message);
    return 1;
  }
  const projects = loadConfig()?.projects ?? [];
  console.log(`connected ${projects.join(", ")} → ${relayUrl}`);
  for (const n of notes) console.log(`  - ${n}`);
  if (here && !projects.includes(here)) console.log(`\nThis repo is not shared. To add it: amp install --project ${here}`);
  console.log(`\n${SHARED}\n\nEmergency brake: amp disconnect`);
  return 0;
}

async function chooseRelease(source: string | undefined): Promise<Release> {
  const version = arg("version");
  const dev = process.argv.includes("--dev");
  if (!source || !existsSync(join(source, ".git"))) {
    if (VERSION && !version && !dev) return { version: VERSION, file: selfEntry(), built: false };
    throw new Error("clone of the connector not found; run install from your clone: bun <clone>/agent/src/cli.ts install");
  }
  if (dev) return buildDev(source);
  return buildRelease({ repo: source, version });
}

const code = await main();
if (code >= 0) process.exit(code);
