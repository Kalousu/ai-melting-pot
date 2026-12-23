// Connector releases (ADR 0003): one bundled file per version, built locally from a git tag
// `connector-v<x.y.z>` of this repo. Nothing is downloaded; a release folder is never overwritten.
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, sep } from "node:path";
import type { BunPlugin } from "bun";
import { writeFileAtomic } from "./config.ts";
import { paths } from "./paths.ts";

export const TAG_PREFIX = "connector-v";
const SEMVER = /^\d+\.\d+\.\d+$/;

export type Release = { version: string; file: string; built: boolean };

function git(repo: string, args: string[], env: Record<string, string> = {}): string {
  const p = Bun.spawnSync(["git", "-C", repo, ...args], { stdout: "pipe", stderr: "pipe", env: { ...process.env, ...env }, timeout: 20_000 });
  if (p.exitCode !== 0) throw new Error(`git ${args[0]} failed: ${p.stderr.toString().trim()}`);
  return p.stdout.toString();
}

export const releaseFile = (version: string) => join(paths.versions(), version, "amp.js");

/** Release versions tagged in the clone, newest first. */
export function releaseVersions(repo: string): string[] {
  return git(repo, ["tag", "--list", `${TAG_PREFIX}*`, "--sort=-v:refname"])
    .split("\n")
    .map((t) => t.trim().slice(TAG_PREFIX.length))
    .filter((v) => SEMVER.test(v));
}

/**
 * Builds release `version` (default: the newest tag) from the tagged commit, not from the checkout,
 * so the current branch does not matter. Dependencies come from the clone's node_modules (`deps`).
 */
export async function buildRelease(o: { repo: string; version?: string; deps?: string }): Promise<Release> {
  const versions = releaseVersions(o.repo);
  const version = o.version ?? versions[0];
  if (!version) throw new Error(`no release tag ${TAG_PREFIX}<x.y.z> in this clone; run git pull (or install --dev for a development build)`);
  if (!versions.includes(version)) throw new Error(`tag ${TAG_PREFIX}${version} not found in this clone; run git fetch --tags`);
  const file = releaseFile(version);
  if (existsSync(file)) return { version, file, built: false }; // a release is never overwritten

  const tmp = mkdtempSync(join(tmpdir(), "amp-build-"));
  try {
    const src = join(tmp, "src") + sep;
    const tag = `${TAG_PREFIX}${version}`;
    const env = { GIT_INDEX_FILE: join(tmp, "index") }; // separate index: the clone's index and working tree stay untouched
    git(o.repo, ["read-tree", `${tag}^{tree}`], env);
    const files = git(o.repo, ["ls-tree", "-r", "--name-only", tag, "--", "agent/src", "shared/src", "shared/package.json"])
      .split("\n")
      .filter(Boolean);
    const prefix = src.replaceAll(sep, "/"); // git on Windows cannot create folders below a prefix with backslashes (#6)
    git(o.repo, ["checkout-index", "-f", `--prefix=${prefix}`, "--", ...files], env);
    await bundle(join(src, "agent", "src", "cli.ts"), version, file, [releaseDeps(src, o.deps ?? o.repo)]);
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
  return { version, file, built: true };
}

/** Development build of the checkout (`install --dev`): for work on the connector itself, rebuilt every time. */
export async function buildDev(repo: string): Promise<Release> {
  const sha = git(repo, ["rev-parse", "--short=10", "HEAD"]).trim();
  const dirty = git(repo, ["status", "--porcelain", "--", "agent", "shared"]).trim() !== "";
  const version = `dev-${sha}${dirty ? "-dirty" : ""}`;
  const file = releaseFile(version);
  await bundle(join(repo, "agent", "src", "cli.ts"), version, file, []);
  return { version, file, built: true };
}

async function bundle(entry: string, version: string, out: string, plugins: BunPlugin[]): Promise<void> {
  const r = await Bun.build({ entrypoints: [entry], target: "bun", define: { AMP_VERSION: JSON.stringify(version) }, plugins });
  if (!r.success || !r.outputs[0]) throw new Error(`bundling failed: ${r.logs.map(String).join("; ")}`);
  writeFileAtomic(out, await r.outputs[0].text(), 0o644); // atomic: a running hook never sees half a file
}

/** Sources from the tag (extracted to `src`), packages from the clone's node_modules (`deps`). */
function releaseDeps(src: string, deps: string): BunPlugin {
  return {
    name: "amp-release-deps",
    setup(b) {
      b.onResolve({ filter: /^[^./\\]/ }, (args) => {
        if (!args.importer.startsWith(src) || /^(node|bun):|^[A-Za-z]:[\\/]/.test(args.path)) return undefined;
        if (args.path === "@amp/shared") {
          const pkg = JSON.parse(readFileSync(join(src, "shared", "package.json"), "utf8")) as { exports?: { ".": string } };
          return { path: join(src, "shared", pkg.exports?.["."] ?? "src/index.ts") };
        }
        const owner = args.importer.startsWith(join(src, "shared")) ? "shared" : "agent";
        return { path: Bun.resolveSync(args.path, join(deps, owner)) };
      });
    },
  };
}
