import { describe, expect, test } from "bun:test";
import { checkAll, checkAuthorEmail, checkComments, checkContent, checkCurrentState, checkPackageJson, checkPath, trackedFiles } from "./guard.ts";

const f = (path: string, content: string) => ({ path, content });
const rules = (path: string, content: string) => checkContent(f(path, content)).map((x) => x.rule);

describe("repo guard (#17)", () => {
  test("the repository passes every guard", () => {
    const findings = checkCurrentState(trackedFiles());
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
    expect(bad[0]!.detail).not.toContain("kevin");
  });

  test("binary files are skipped", () => {
    expect(rules("docs/design/bilder/x.webp", "/home/" + "kevin/")).toEqual([]);
  });
});

describe("comments in code (#53)", () => {
  const lines = (content: string, path = "a.ts") => checkComments(f(path, content)).map((x) => x.line);

  test("a reason from outside with its source is allowed", () => {
    expect(lines("// Safari fires this event twice: https://bugs.webkit.org/show_bug.cgi?id=1\nx();")).toEqual([]);
    expect(lines("x(); // Safari fires this event twice: https://bugs.webkit.org/show_bug.cgi?id=1\r\n")).toEqual([]);
  });

  test("excuses, bare links, silenced checks and long explanations are not", () => {
    expect(lines("// Workaround, because the API sometimes returns null")).toEqual([1]);
    expect(lines("// Workaround for the null problem (#12)")).toEqual([1]);
    expect(lines("// https://bugs.webkit.org/show_bug.cgi?id=1")).toEqual([1]);
    expect(lines("// see also: https://example.org")).toEqual([1]);
    expect(lines("// @ts-ignore wrong types upstream: https://github.com/o/r/issues/1")).toEqual([1]);
    expect(lines("// Safari fires this event twice,\n// so it is dropped here: https://bugs.webkit.org/show_bug.cgi?id=1")).toEqual([1]);
    expect(lines("/* Safari fires this event twice: https://bugs.webkit.org/show_bug.cgi?id=1 */")).toEqual([1]);
  });

  test("every other kind of comment is found, with its line", () => {
    expect(lines("// a\nconst x = 1; // b\n/* c\n c */\n/** d */")).toEqual([1, 2, 3, 5]);
    expect(lines("// @ts-ignore\nx();")).toEqual([1]);
    expect(lines("const p = <p>{/* a */}</p>; // b", "a.tsx")).toEqual([1, 1]);
    expect(lines("const t = `${a /* b */}`;")).toEqual([1]);
    expect(lines("/* never closed")).toEqual([1]);
  });

  test("strings, templates, regular expressions, divisions, tags and the shebang are no comments", () => {
    expect(lines("#!/usr/bin/env bun\nrun();")).toEqual([]);
    expect(lines(`const u = "https://x.example"; const v = 'a // b'; const w = "\\"// c";`)).toEqual([]);
    expect(lines("const u = `https://${`a//${b}`}/*`;")).toEqual([]);
    expect(lines("s.replace(/\\/\\/+$/, ''); const r = /[/*]/g; return /\\/*/;")).toEqual([]);
    expect(lines("const half = a / b / 2; const c = (a + b) / 2 / d;")).toEqual([]);
    expect(lines('const p = <a href="/x">it&apos;s</a>; const q = <br />;', "a.tsx")).toEqual([]);
  });

  test("known limit: // in JSX text counts as a comment and has to be written as a string", () => {
    expect(lines("<p>see // here</p>", "a.tsx")).toEqual([1]);
    expect(lines('<p>{"see // here"}</p>', "a.tsx")).toEqual([]);
  });

  test("only TypeScript outside spikes/ is checked", () => {
    for (const path of ["a.md", "a.css", "a.sql", "a.sh", ".github/workflows/ci.yml", "spikes/02/hook.ts"]) expect(lines("// a", path)).toEqual([]);
  });

  test("a comment in an earlier commit can still be fixed by a later one, because the history cannot be rewritten", () => {
    const file = f("a.ts", "// a");
    expect(checkCurrentState([file]).map((x) => x.rule)).toEqual(["comment"]);
    expect(checkAll([file])).toEqual([]);
  });
});
