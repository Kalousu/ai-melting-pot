import { describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { checkPullRequest } from "./pr-check.ts";

const body = (s: string) => `${s}\n\n## Stand\n**Erledigt**\n- x\n**Offen**\n- y\n**Nächster Schritt**\n- z`;
const rules = (branch: string, b: string, files: string[] = []) => checkPullRequest({ branch, body: b, files }).map((f) => f.rule);

describe("PR rules (#17)", () => {
  test("a PR that follows the rules passes", () => {
    expect(rules("10-dashboard-catch-up", body("Closes #10"))).toEqual([]);
    expect(rules("5-dashboard-design", body("Refs #5"))).toEqual([]);
  });

  test("branch must be <issue>-<short-title>", () => {
    expect(rules("feature/login", body("Closes #3"))).toEqual(["branch-name"]);
    expect(rules("42", body("Closes #42"))).toEqual(["branch-name"]);
    expect(rules("42-Login_GitHub", body("Closes #42"))).toEqual(["branch-name"]);
  });

  test("description must link the branch's issue", () => {
    expect(rules("42-login", body("no link"))).toEqual(["issue-link"]);
    expect(rules("42-login", body("Closes #43"))).toEqual(["issue-link"]);
    expect(rules("42-login", body("closes #420"))).toEqual(["issue-link"]);
  });

  test("description keeps done / open / next step (handover)", () => {
    expect(rules("42-login", "Closes #42\n**Erledigt** x\n**Offen** y")).toEqual(["handover"]);
    expect(rules("42-login", "Closes #42")).toEqual(["handover", "handover", "handover"]);
  });

  test("the status doc changes only in its own PR", () => {
    const doc = "docs/planung/11_Stand_und_Uebergabe.md";
    expect(rules("19-stand-20261220", body("Refs #19"), [doc])).toEqual([]);
    expect(rules("42-login", body("Closes #42"), ["server/web/main.tsx", doc])).toEqual(["status-doc"]);
    expect(rules("42-login", body("Closes #42"), ["docs/planung/04_Architektur.md"])).toEqual([]);
  });
});

describe("guard over PR commits (#17)", () => {
  const guard = resolve(import.meta.dir, "guard.ts");
  const run = (cwd: string, args: string[]) => Bun.spawnSync(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" });

  test("a secret added and deleted again inside the PR still fails", () => {
    const dir = mkdtempSync(join(tmpdir(), "guard-test-"));
    try {
      run(dir, ["init", "-q", "-b", "main"]);
      run(dir, ["config", "user.email", "1+ci@users.noreply.github.com"]);
      run(dir, ["config", "user.name", "ci"]);
      run(dir, ["config", "core.hooksPath", "/dev/null"]);
      run(dir, ["commit", "-q", "--allow-empty", "-m", "base"]);
      writeFileSync(join(dir, "a.md"), "token " + "ghp_" + "Q".repeat(36) + "\n");
      run(dir, ["add", "a.md"]);
      run(dir, ["commit", "-q", "-m", "add"]);
      writeFileSync(join(dir, "a.md"), "clean\n");
      run(dir, ["add", "a.md"]);
      run(dir, ["commit", "-q", "-m", "remove"]);
      const r = Bun.spawnSync([process.execPath, guard, "--commits", "HEAD~2..HEAD"], { cwd: dir, stdout: "pipe", stderr: "pipe" });
      expect(r.exitCode).toBe(1);
      expect(r.stderr.toString()).toContain("[secret] GitHub token");
      expect(r.stderr.toString()).not.toContain("Q".repeat(36)); // never echo the secret
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
