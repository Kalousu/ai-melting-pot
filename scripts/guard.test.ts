import { describe, expect, test } from "bun:test";
import { checkAll, checkAuthorEmail, checkContent, checkPackageJson, checkPath, trackedFiles } from "./guard.ts";

// Fake secrets are built from parts, so this file itself passes the guard.
const f = (path: string, content: string) => ({ path, content });
const rules = (path: string, content: string) => checkContent(f(path, content)).map((x) => x.rule);

describe("repo guard (#17)", () => {
  test("the repository passes every guard", () => {
    // Fails `bun test` (and CI running it) as soon as a tracked file breaks a rule.
    const findings = checkAll(trackedFiles());
    expect(findings.map((x) => `${x.file}:${x.line ?? ""} [${x.rule}] ${x.detail}`)).toEqual([]);
  });

  test("secrets are found", () => {
    expect(rules("a.ts", "const t = '" + "ghp_" + "a".repeat(36) + "'")).toEqual(["secret"]);
    expect(rules("a.md", "github_pat_" + "A1_".repeat(20))).toEqual(["secret"]);
    expect(rules("a.ts", "sk-ant-" + "api03-" + "x".repeat(30))).toEqual(["secret"]);
    expect(rules("a.ts", "AKIA" + "ABCDEFGHIJKLMNOP")).toEqual(["secret"]);
    expect(rules("key.txt", "-----BEGIN RSA " + "PRIVATE KEY-----")).toEqual(["secret"]);
    expect(rules("a.md", "Token: amp_" + "Ab1-_".repeat(8) + "xyz")).toEqual(["secret"]);
  });

  test("placeholders and demo values are not secrets", () => {
    expect(rules("a.md", "amp_DEMO_beispiel-kein-echter-token")).toEqual([]);
    expect(rules("a.ts", 'const WEB_COOKIE = "amp_session";')).toEqual([]);
    expect(rules("a.md", "GITHUB_TOKEN=<token>")).toEqual([]);
  });

  test("personal data is found: home and tmp paths, private emails", () => {
    expect(rules("a.md", "see /home/" + "kevin/projects/x")).toEqual(["personal-data"]);
    expect(rules("a.md", "/Users/" + "anna/code")).toEqual(["personal-data"]);
    expect(rules("a.md", "C:\\Users\\" + "katrin\\repo")).toEqual(["personal-data"]);
    expect(rules("a.md", "/tmp/claude-" + "1000/s/x")).toEqual(["personal-data"]);
    expect(rules("a.md", "mail: someone" + "@gmail.com")).toEqual(["personal-data"]);
  });

  test("placeholders, service users and noreply addresses are fine", () => {
    expect(rules("a.md", "~/.config/amp and /home/<user>/x and /home/someone/.ssh")).toEqual([]);
    expect(rules("a.service", "ExecStart=/home/amp/.bun/bin/bun")).toEqual([]);
    expect(rules("a.md", "1+x@users.noreply.github.com, noreply@anthropic.com, git@github.com:t/r.git, a@example.com")).toEqual([]);
    expect(rules("a.ts", '"@modelcontextprotocol/sdk": "^1.32.2", react@19.3.1')).toEqual([]);
  });

  test("forbidden files", () => {
    for (const p of [".env", "server/.env.local", "data/relay.sqlite", "x.db", "relay.sqlite-wal", "hook.log", "data/x.json", "deploy/key.pem", "id_ed25519", ".claude/settings.local.json", ".claude/hooks/pre.sh"]) {
      expect(checkPath(p).length, p).toBeGreaterThan(0);
    }
    for (const p of [".env.example", "deploy/relay.env.example", "server/src/db.ts", "docs/data.md", ".claude/commands/x.md"]) {
      expect(checkPath(p), p).toEqual([]);
    }
  });

  test("hooks in .claude/settings.json are refused (E3)", () => {
    expect(rules(".claude/settings.json", '{ "hooks": { "Stop": [] } }')).toEqual(["hooks-in-repo"]);
    expect(rules(".claude/settings.json", '{ "permissions": {} }')).toEqual([]);
  });

  test("skipping permissions only allowed in prose, never in code", () => {
    const flag = "--dangerously-" + "skip-permissions";
    expect(rules("x.sh", `claude ${flag}`)).toEqual(["forbidden-flag"]);
    expect(rules("x.ts", `spawn(["claude", "${flag}"])`)).toEqual(["forbidden-flag"]);
    expect(rules("CLAUDE.md", `Never use ${flag}.`)).toEqual([]);
  });

  test("only allowed dependencies", () => {
    const pkg = (o: object) => checkPackageJson(f("server/package.json", JSON.stringify(o))).map((x) => x.detail);
    expect(pkg({ dependencies: { react: "1", "react-dom": "1", zod: "1", "@modelcontextprotocol/sdk": "1", "@amp/shared": "workspace:*" }, devDependencies: { typescript: "1", "@types/bun": "1" } })).toEqual([]);
    expect(pkg({ dependencies: { hono: "1" } })[0]).toContain('"hono"');
    expect(pkg({ devDependencies: { vite: "1" } })[0]).toContain('"vite"');
    expect(pkg({ optionalDependencies: { express: "1" } })).toHaveLength(1);
    expect(checkPackageJson(f("package.json", "{ nope"))).toHaveLength(1);
  });

  test("commit author must use the GitHub noreply address", () => {
    expect(checkAuthorEmail("123+kalousu@users.noreply.github.com")).toEqual([]);
    const bad = checkAuthorEmail("kevin" + "@gmail.com");
    expect(bad).toHaveLength(1);
    expect(bad[0]!.detail).not.toContain("kevin"); // the address itself is never printed in full
  });

  test("binary files are skipped", () => {
    expect(rules("docs/design/bilder/x.webp", "/home/" + "kevin/")).toEqual([]);
  });
});
