import { afterAll, beforeEach, describe, expect, test } from "bun:test";
import { cpSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync, existsSync, statSync, utimesSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { InMemoryTransport } from "@modelcontextprotocol/sdk/inMemory.js";
import { ClientEventSchema } from "@amp/shared";
import { addPerson, createIdentity } from "../../server/src/auth.ts";
import { createApp } from "../../server/src/app.ts";
import { openDb } from "../../server/src/db.ts";
import { buildDev, buildRelease, releaseVersions } from "./build.ts";
import { loadConfig, saveConfig, saveToken } from "./config.ts";
import { runHook } from "./hook.ts";
import { HOOK_EVENTS, TOOL_PERMISSIONS, hookCommand, hooksStatus, isOurs, launcherPath, withOurHooks, withoutOurHooks, install, uninstall } from "./install.ts";
import { createServer, teamToolsOffered } from "./mcp.ts";
import { SUMMARY_REASON, mapHook, safePath, scrubPaths } from "./map.ts";
import { backgroundFlush, backgroundFlushRunning, enqueue, flush, pending, spawnBackgroundFlush } from "./outbox.ts";
import { TEAM_RULES } from "./rules.ts";
import { emptyState, type SessionState } from "./state.ts";
import { applySecretKeys } from "./secret.ts";
import { scanSubagentTranscript, scanTranscript } from "./transcript.ts";

const tmp = (p: string) => mkdtempSync(join(tmpdir(), `amp-${p}-`));
process.env.AMP_SKIP_CLAUDE_CLI = "1";
process.env.AMP_NO_BACKGROUND_FLUSH = "1";

const db = openDb(":memory:");
addPerson(db, "katrin", "Katrin");
const { token } = createIdentity(db, "katrin", "katrin-frontend");
let relayDown = false;
const app = createApp({ db });
const relay = Bun.serve({ port: 0, fetch: (req, srv) => (relayDown ? new Response("down", { status: 503 }) : app.fetch(req)) as Promise<Response> });
const relayUrl = `http://127.0.0.1:${relay.port}`;
afterAll(() => relay.stop(true));

const count = (type?: string) =>
  (db.query(`SELECT count(*) AS n FROM events ${type ? "WHERE type = ?" : ""}`).get(...(type ? [type] : [])) as { n: number }).n;

beforeEach(() => {
  process.env.AMP_HOME = tmp("home");
  relayDown = false;
});

const project = "github.com/team/repo";
const st = (over: Partial<SessionState> = {}): SessionState => ({ ...emptyState(), project, repo_root: "/work/repo", branch: "42-login", resolved: true, started_with_connector: true, ...over });
const ctx = { now: new Date("2026-12-12T10:00:00Z"), newId: () => crypto.randomUUID(), home: "/home/someone", requireSummary: true };

describe("mapping and allowlist (V4)", () => {
  test("never forwards prompt text, tool_response or file contents", () => {
    const secretish = "MY PRIVATE PROMPT about #42 with content";
    const p = mapHook({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: secretish }, st(), ctx);
    expect(JSON.stringify(p.events)).not.toContain("PRIVATE");
    expect(p.state.issue).toBe(42);

    const r = mapHook(
      {
        hook_event_name: "PostToolUse",
        session_id: "s",
        tool_name: "Write",
        tool_use_id: "t1",
        tool_input: { file_path: "/work/repo/src/a.ts", content: "SECRET FILE CONTENT" },
        tool_response: { content: "SECRET FILE CONTENT" },
      },
      st(),
      ctx,
    );
    const json = JSON.stringify(r.events);
    expect(json).not.toContain("SECRET FILE CONTENT");
    expect(r.events[0]!.payload).toEqual({ tool: "Write", tool_use_id: "t1", target: "src/a.ts", branch: "42-login" });
  });

  test("paths outside the repo and home directories do not leave the machine", () => {
    expect(safePath("/home/someone/.ssh/id_rsa", "/work/repo")).toBe("(outside repo)");
    expect(safePath("/work/repo/x/y.ts", "/work/repo")).toBe("x/y.ts");
    expect(scrubPaths("cat /home/someone/notes && ls /work/repo/src", "/work/repo", "/home/someone")).toBe("cat ~/notes && ls ./src");
  });

  const users = (s: string) => s.replace(/<(users)>/gi, "$1");

  test("Windows: file paths are repo-relative with / in every spelling (#6)", () => {
    const root = users("C:/<Users>/someone/work/repo");
    for (const p of ["C:\\<Users>\\someone\\work\\repo\\src\\a.ts", "c:/<users>/someone/work/repo/src/a.ts", "/c/<Users>/someone/work/repo/src/a.ts", "src\\a.ts"].map(users)) {
      expect(safePath(p, root).toLowerCase()).toBe("src/a.ts");
    }
    for (const p of ["C:\\<Users>\\someone\\.ssh\\id_rsa", "C:\\<Users>\\someone\\work\\repo2\\a.ts", "D:\\x.ts", "/d/x.ts", "\\\\server\\share\\x.ts"].map(users)) {
      expect(safePath(p, root)).toBe("(outside repo)");
    }
    expect(safePath(users("C:\\<Users>\\someone\\a.ts"), null)).toBe("(outside repo)");
  });

  test("Windows: the user name is removed from commands and errors in every spelling (#6)", () => {
    const home = users("C:\\<Users>\\Some.One Long");
    const root = users("C:/<Users>/Some.One Long/repo");
    const cases: [string, string][] = [
      ["type C:\\<Users>\\Some.One Long\\x", "type ~\\x"],
      ["cat 'C:/<Users>/Some.One Long/x'", "cat '~/x'"],
      ["ls: cannot access '/c/<Users>/Some.One Long/x'", "ls: cannot access '~/x'"],
      ["cat /c/<Users>/Some.One\\ Long/x", "cat ~/x"],
      ["ls /mnt/c/<users>/some.one long/x", "ls ~/x"],
      ['{"p":"c:\\\\<Users>\\\\Some.One Long\\\\x"}', '{"p":"~\\\\x"}'],
      ["file:///C:/<Users>/Some.One Long/x", "file:///~/x"],
      ["cd \\<Users>\\Some.One Long", "cd ~"],
      ["C:\\<Users>\\SOMEON~1\\AppData\\Local\\Temp", "~\\AppData\\Local\\Temp"],
      ["ls ~/.claude/projects/c--Users-Some-One-Long-repo", "ls ~/.claude/projects/~-repo"],
      ["bun C:\\<Users>\\Some.One Long\\repo\\src\\a.ts /c/<Users>/Some.One Long/repo/b.ts", "bun .\\src\\a.ts ./b.ts"],
      ["ls C:/<Users>/Public /c/work", "ls C:/<Users>/Public /c/work"],
    ];
    for (const [text, expected] of cases) expect(scrubPaths(users(text), root, home)).toBe(users(expected));
    expect(scrubPaths("ls /d/repo/x src/repo", "D:/repo", home)).toBe("ls ./x src/repo");
  });

  test("bash commands are shortened and secrets redacted", () => {
    const r = mapHook(
      { hook_event_name: "PreToolUse", session_id: "s", tool_name: "Bash", tool_use_id: "t", tool_input: { command: "GITHUB_TOKEN=" + "ghp_" + "abcdefghijklmnopqrstuvwxyz0123456789 gh pr list" } },
      st(),
      ctx,
    );
    expect(JSON.stringify(r.events)).not.toContain("ghp_");
  });

  test("errors are normalized into a signature", () => {
    const r = mapHook(
      { hook_event_name: "PostToolUseFailure", session_id: "s", tool_name: "Bash", tool_use_id: "t", error: "Exit code 2\nls: cannot access '/work/repo/x': No such file", is_interrupt: false, duration_ms: 12 },
      st(),
      ctx,
    );
    const p = r.events[0]!.payload as { error: string; error_signature: string; detected_by: string };
    expect(p.error).toContain("'./x'");
    expect(p.error_signature).toBe("bash:exit code <n> | ls: cannot access <str>: no such file");
    expect(p.detected_by).toBe("hook");
    expect(r.state.failed_ids).toContain("t");
  });

  test("issue: prompt number wins, else branch", () => {
    const a = mapHook({ hook_event_name: "PreToolUse", session_id: "s", tool_name: "Read", tool_use_id: "t" }, st(), ctx);
    expect(a.events[0]!.issue).toBe(42);
    const b = mapHook({ hook_event_name: "PreToolUse", session_id: "s", tool_name: "Read", tool_use_id: "t" }, st({ issue: 7 }), ctx);
    expect(b.events[0]!.issue).toBe(7);
  });

  test("sessions outside listed projects produce nothing", () => {
    const r = mapHook({ hook_event_name: "PreToolUse", session_id: "s", tool_name: "Read", tool_use_id: "t" }, st({ project: null }), ctx);
    expect(r.events).toEqual([]);
  });
});

describe("Stop hook requires a summary (E14, V6)", () => {
  const stop = (s: SessionState, active = false) => mapHook({ hook_event_name: "Stop", session_id: "s", stop_hook_active: active }, s, ctx);

  test("blocks once after real work without summary", () => {
    const r = stop(st({ work_since_prompt: 2 }));
    expect(r.output).toEqual({ decision: "block", reason: SUMMARY_REASON });
    expect(r.events[0]!.payload).toEqual({ summary_requested: true, branch: "42-login" });
  });
  test("shell runs count as work, on Windows PowerShell too; reading does not (D2)", () => {
    const after = (tool_name: string, hook_event_name = "PostToolUse") =>
      stop(mapHook({ hook_event_name, session_id: "s", tool_name, tool_use_id: "t", tool_input: {} }, st(), ctx).state).output;
    for (const tool of ["Bash", "PowerShell"]) {
      expect(after(tool)).toEqual({ decision: "block", reason: SUMMARY_REASON });
      expect(after(tool, "PostToolUseFailure")).toEqual({ decision: "block", reason: SUMMARY_REASON });
    }
    expect(after("Read")).toBeUndefined();
  });
  test("never blocks twice (stop_hook_active)", () => {
    expect(stop(st({ work_since_prompt: 2 }), true).output).toBeUndefined();
  });
  test("does not block for pure questions or when summary exists", () => {
    expect(stop(st({ work_since_prompt: 0 })).output).toBeUndefined();
    expect(stop(st({ work_since_prompt: 3, summary_since_prompt: true })).output).toBeUndefined();
  });
  test("publish_summary via PostToolUse becomes summary.published", () => {
    const r = mapHook(
      { hook_event_name: "PostToolUse", session_id: "s", tool_name: "mcp__amp__publish_summary", tool_use_id: "t", tool_input: { done: "Login page in /work/repo/src", open: "tests", next_step: "PR" } },
      st({ work_since_prompt: 1 }),
      ctx,
    );
    expect(r.events.map((e) => e.type)).toEqual(["tool.succeeded", "summary.published"]);
    expect((r.events[1]!.payload as { done: string }).done).toBe("Login page in ./src");
    expect(r.state.summary_since_prompt).toBe(true);
  });
  test("sessions started before install (no publish_summary tool) are not blocked", () => {
    expect(stop(st({ work_since_prompt: 2, started_with_connector: false })).output).toBeUndefined();
    const started = mapHook({ hook_event_name: "SessionStart", session_id: "s", source: "resume" }, st({ started_with_connector: false }), ctx);
    expect(started.state.started_with_connector).toBe(true);
  });
  test("compact keeps the session as it was: no summary demand in sessions started before install (#3)", () => {
    const compacted = mapHook({ hook_event_name: "SessionStart", session_id: "s", source: "compact" }, st({ started_with_connector: false }), ctx);
    expect(compacted.state.started_with_connector).toBe(false);
    expect(compacted.events[0]!.payload).toMatchObject({ source: "compact" });
    expect(stop({ ...compacted.state, work_since_prompt: 1 }).output).toBeUndefined();
    const withTool = mapHook({ hook_event_name: "SessionStart", session_id: "s", source: "compact" }, st(), ctx);
    expect(stop({ ...withTool.state, work_since_prompt: 1 }).output).toEqual({ decision: "block", reason: SUMMARY_REASON });
  });
  test("a new prompt resets the summary flag", () => {
    const r = mapHook({ hook_event_name: "UserPromptSubmit", session_id: "s", prompt: "next" }, st({ work_since_prompt: 3, summary_since_prompt: true }), ctx);
    expect(r.state.summary_since_prompt).toBe(false);
    expect(r.state.work_since_prompt).toBe(0);
  });
});

describe("publish_decision (K4, E6)", () => {
  const decide = (tool_input: object) =>
    mapHook({ hook_event_name: "PostToolUse", session_id: "s", tool_name: "mcp__amp__publish_decision", tool_use_id: "t", tool_input }, st({ work_since_prompt: 1 }), ctx);

  test("via PostToolUse becomes decision.published on the session's issue, without home paths or secrets", () => {
    const r = decide({
      title: "Login only via GitHub",
      decision: "No own passwords, see /work/repo/src/auth",
      reason: "Nobody wants to store them; token=abcdef123456 was in /home/someone/notes",
      alternatives: "Magic link",
      files: ["src/auth/github.ts", "/work/repo/src/auth/session.ts", "./src/auth/github.ts"],
    });
    expect(r.events.map((e) => [e.type, e.issue])).toEqual([["tool.succeeded", 42], ["decision.published", 42]]);
    expect(r.events[1]!.payload).toEqual({
      title: "Login only via GitHub",
      decision: "No own passwords, see ./src/auth",
      reason: "Nobody wants to store them; token=[REDACTED] was in ~/notes",
      alternatives: "Magic link",
      files: ["src/auth/github.ts", "src/auth/session.ts"],
    });
    for (const e of r.events) expect(ClientEventSchema.safeParse(e).success).toBe(true);
    expect(r.state.summary_since_prompt).toBe(false);
  });

  test("files outside the repo are left out, however they are written; odd input stays valid", () => {
    const files = ["/home/someone/.ssh/id_rsa", "../other/secret.ts", "src/../../other/x.ts", "~/notes.md", "", 7, "a.ts"];
    expect((decide({ title: "t", decision: "d", reason: "r", files }).events[1]!.payload as { files: string[] }).files).toEqual(["a.ts"]);
    for (const input of [{}, { title: "x".repeat(500), decision: "d".repeat(5000), reason: "r", files: Array.from({ length: 50 }, (_, i) => `f${i}.ts`) }]) {
      expect(ClientEventSchema.safeParse(decide(input).events[1]).success).toBe(true);
    }
    expect(decide({ title: "t", decision: "d", reason: "r" }).events[1]!.payload).toEqual({ title: "t", decision: "d", reason: "r" });
  });
});

describe("ask (#49)", () => {
  test("becomes question.asked on the session's issue, without home paths or secrets", () => {
    const asked = (tool_input: object) =>
      mapHook({ hook_event_name: "PostToolUse", session_id: "s", tool_name: "mcp__amp__ask", tool_use_id: "t", tool_input }, st({}), ctx).events[1]!;
    const e = asked({ question: "Is /home/someone/key with token=abcdef123456 still used?", to: " Katrin " });
    expect([e.type, e.issue, e.payload]).toEqual(["question.asked", 42, { question: "Is ~/key with token=[REDACTED] still used?", to: "Katrin" }]);
    for (const input of [{ question: "Why?" }, { question: "Why?", to: "  " }]) expect(asked(input).payload).toEqual({ question: "Why?" });
    for (const input of [{}, { question: "q".repeat(5000), to: "t".repeat(500) }]) expect(ClientEventSchema.safeParse(asked(input)).success).toBe(true);
  });
});

describe("transcript scan (V3)", () => {
  test("finds failures no hook reported, skips user aborts, reads incrementally", () => {
    const dir = tmp("tr");
    const f = join(dir, "t.jsonl");
    const line = (o: object) => JSON.stringify(o) + "\n";
    writeFileSync(
      f,
      line({ type: "assistant", message: { content: [{ type: "tool_use", id: "e1", name: "Edit", input: {} }] } }) +
        line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "e1", is_error: true, content: "<tool_use_error>String to replace not found in file.</tool_use_error>" }] } }) +
        line({ type: "api-request-blob", message: { content: [{ type: "tool_result", tool_use_id: "e1", is_error: true, content: "dup" }] } }) +
        line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: "x", is_error: true, content: "The user doesn't want to proceed" }] } }) +
        '{"type":"user","partial',
    );
    const names: Record<string, string> = {};
    const a = scanTranscript(f, 0, names);
    expect(a.failures).toEqual([{ tool_use_id: "e1", tool: "Edit", error: "String to replace not found in file." }]);
    const b = scanTranscript(f, a.offset, names);
    expect(b.failures).toEqual([]);
    expect(b.offset).toBe(a.offset);
  });

  test("hook-reported failures are not reported twice", () => {
    const r = mapHook({ hook_event_name: "Stop", session_id: "s" }, st({ failed_ids: ["e1"] }), ctx, [
      { tool_use_id: "e1", tool: "Bash", error: "Exit code 1" },
      { tool_use_id: "e2", tool: "Edit", error: "String to replace not found in file." },
    ]);
    const failed = r.events.filter((e) => e.type === "tool.failed");
    expect(failed).toHaveLength(1);
    expect((failed[0]!.payload as { detected_by: string }).detected_by).toBe("transcript");
  });
});

describe("subagents (#3)", () => {
  const line = (o: object) => JSON.stringify(o) + "\n";
  const failingTool = (id: string, name: string, error: string) =>
    line({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input: {} }] } }) +
    line({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: error }] } });

  test("SubagentStop reports hookless failures from the subagent's transcript once, with agent_id", () => {
    const f = join(tmp("sub"), "agent-a1.jsonl");
    writeFileSync(f, failingTool("b1", "Bash", "Exit code 1") + failingTool("e1", "Edit", "<tool_use_error>String to replace not found in file.</tool_use_error>"));
    const failures = scanSubagentTranscript(f);
    expect(failures.map((x) => x.tool)).toEqual(["Bash", "Edit"]);
    const r = mapHook({ hook_event_name: "SubagentStop", session_id: "s", agent_id: "a1" }, st({ failed_ids: ["b1"] }), ctx, failures);
    expect(r.events.map((e) => [e.type, (e.payload as { tool: string }).tool, (e.payload as { agent_id?: string }).agent_id])).toEqual([["tool.failed", "Edit", "a1"]]);
    expect(r.output).toBeUndefined();
    expect(scanSubagentTranscript(join(tmp("sub"), "missing.jsonl"))).toEqual([]);
  });

  test("hook end-to-end: SubagentStop reads agent_transcript_path", async () => {
    const cwd = tmp("subrepo");
    Bun.spawnSync(["git", "-C", cwd, "init", "-q", "-b", "main"]);
    Bun.spawnSync(["git", "-C", cwd, "remote", "add", "origin", "git@github.com:team/repo.git"]);
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: false, require_summary: true });
    saveToken(token);
    const sub = join(tmp("sub"), "agent-a2.jsonl");
    writeFileSync(sub, failingTool("e9", "Edit", "String to replace not found in file."));
    const sid = crypto.randomUUID();
    await runHook(JSON.stringify({ session_id: sid, cwd, hook_event_name: "SessionStart", source: "startup" }), { flushBudgetMs: 2000 });
    await runHook(JSON.stringify({ session_id: sid, cwd, hook_event_name: "SubagentStop", agent_id: "a2", agent_transcript_path: sub, stop_hook_active: false }), { flushBudgetMs: 2000 });
    const rows = db.query("SELECT type FROM events WHERE session_id = ? ORDER BY seq").all(sid) as { type: string }[];
    expect(rows.map((r) => r.type)).toEqual(["session.started", "tool.failed"]);
  });
});

describe("outbox (V1, no lost events, no duplicates)", () => {
  const mk = (n: number) =>
    Array.from({ length: n }, (_, i) => ({
      schema_version: 1 as const,
      id: crypto.randomUUID(),
      ts: new Date(Date.parse("2026-12-12T10:00:00Z") + i).toISOString(),
      session_id: "outbox-s",
      project,
      issue: null,
      provider: "claude-code" as const,
      type: "tool.succeeded" as const,
      payload: { tool: "Read", tool_use_id: `t${i}` },
    }));

  test("relay down: events stay; relay back: all arrive exactly once, in order", async () => {
    const before = count();
    enqueue(mk(150));
    relayDown = true;
    const r1 = await flush(relayUrl, token, 500);
    expect(r1.error).toBe("http 503");
    expect(pending()).toHaveLength(150);
    relayDown = false;
    const r2 = await flush(relayUrl, token, 5000);
    expect(r2).toEqual({ sent: 150, rejected: 0, remaining: 0 });
    expect(count() - before).toBe(150);
    const ids = (db.query("SELECT json_extract(body, '$.payload.tool_use_id') AS t FROM events WHERE session_id = 'outbox-s' ORDER BY seq").all() as { t: string }[]).map((r) => r.t);
    expect(ids).toEqual(Array.from({ length: 150 }, (_, i) => `t${i}`));
  });

  test("relay unreachable: fails fast within budget", async () => {
    enqueue(mk(1));
    const t = Date.now();
    const r = await flush("http://127.0.0.1:1", token, 300);
    expect(Date.now() - t).toBeLessThan(1000);
    expect(r.remaining).toBe(1);
  });

  test("one invalid event does not block the rest", async () => {
    const good = mk(3).map((e) => ({ ...e, session_id: "outbox-iso" }));
    const bad = { ...good[0]!, id: crypto.randomUUID(), payload: { tool: "Read", tool_use_id: "x", extra: 1 } };
    enqueue([...good, bad as never]);
    const r = await flush(relayUrl, token, 5000);
    expect(r).toEqual({ sent: 3, rejected: 1, remaining: 0 });
  });

  test.skipIf(process.platform === "win32")("files are private (0600)", () => {
    enqueue(mk(1));
    const f = join(process.env.AMP_HOME!, "outbox", pending()[0]!);
    expect(statSync(f).mode & 0o777).toBe(0o600);
  });
});

describe("background flush (V1 addendum)", () => {
  const ev = (sid: string) => ({
    schema_version: 1 as const,
    id: crypto.randomUUID(),
    ts: new Date().toISOString(),
    session_id: sid,
    project,
    issue: null,
    provider: "claude-code" as const,
    type: "tool.succeeded" as const,
    payload: { tool: "Read", tool_use_id: "bg" },
  });
  const sessionCount = (sid: string) => (db.query("SELECT count(*) AS n FROM events WHERE session_id = ?").get(sid) as { n: number }).n;

  test("retries until the relay is back, then releases the lock", async () => {
    enqueue([ev("bg-retry"), ev("bg-retry")]);
    relayDown = true;
    setTimeout(() => (relayDown = false), 700);
    const r = await backgroundFlush(relayUrl, token, 10_000);
    expect(r).toMatchObject({ remaining: 0 });
    expect(sessionCount("bg-retry")).toBe(2);
    expect(backgroundFlushRunning()).toBe(false);
  });

  test("only one flusher at a time; a stale lock is taken over", async () => {
    enqueue([ev("bg-lock")]);
    relayDown = true;
    const first = backgroundFlush(relayUrl, token, 1500);
    await Bun.sleep(50);
    expect(backgroundFlushRunning()).toBe(true);
    expect(await backgroundFlush(relayUrl, token, 100)).toBeNull();
    relayDown = false;
    await first;
    const lock = join(process.env.AMP_HOME!, "outbox", ".flush.lock");
    writeFileSync(lock, "1");
    const old = new Date(Date.now() - 60_000);
    utimesSync(lock, old, old);
    expect(await backgroundFlush(relayUrl, token, 1000)).toMatchObject({ remaining: 0 });
  });

  test("a detached process delivers what the hook left behind", async () => {
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: false, require_summary: true });
    saveToken(token);
    enqueue([ev("bg-spawn")]);
    delete process.env.AMP_NO_BACKGROUND_FLUSH;
    try {
      expect(spawnBackgroundFlush()).toBe(true);
    } finally {
      process.env.AMP_NO_BACKGROUND_FLUSH = "1";
    }
    for (let i = 0; i < 50 && (pending().length || backgroundFlushRunning()); i++) await Bun.sleep(100);
    expect(pending()).toHaveLength(0);
    expect(sessionCount("bg-spawn")).toBe(1);
  });
});

describe("hook end-to-end against a real relay and git repo", () => {
  function repo(): string {
    const dir = tmp("repo");
    const git = (...a: string[]) => Bun.spawnSync(["git", "-C", dir, ...a], { stdout: "ignore", stderr: "ignore" });
    git("init", "-q", "-b", "main");
    git("remote", "add", "origin", "git@github.com:team/repo.git");
    git("checkout", "-q", "-b", "42-login-page");
    return dir;
  }

  test("session lifecycle reaches the relay with branch issue", async () => {
    const cwd = repo();
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: false, require_summary: true });
    saveToken(token);
    const sid = crypto.randomUUID();
    const call = (o: object) => runHook(JSON.stringify({ session_id: sid, cwd, ...o }), { flushBudgetMs: 2000 });

    await call({ hook_event_name: "SessionStart", source: "startup" });
    await call({ hook_event_name: "UserPromptSubmit", prompt: "work on it" });
    await call({ hook_event_name: "PreToolUse", tool_name: "Edit", tool_use_id: "a", tool_input: { file_path: join(cwd, "x.ts") } });
    await call({ hook_event_name: "PostToolUse", tool_name: "Edit", tool_use_id: "a", tool_input: { file_path: join(cwd, "x.ts") } });
    const stop = await call({ hook_event_name: "Stop", stop_hook_active: false });
    expect(JSON.parse(stop.stdout!).decision).toBe("block");
    await call({ hook_event_name: "PostToolUse", tool_name: "mcp__amp__publish_summary", tool_use_id: "b", tool_input: { done: "x", open: "y", next_step: "z" } });
    const stop2 = await call({ hook_event_name: "Stop", stop_hook_active: true });
    expect(stop2.stdout).toBeUndefined();
    await call({ hook_event_name: "SessionEnd", reason: "other" });

    const s = db.query("SELECT issue, issue_source, branch, status FROM sessions WHERE session_id = ?").get(sid);
    expect(s).toEqual({ issue: 42, issue_source: "branch", branch: "42-login-page", status: "ended" });
    const types = (db.query("SELECT type FROM events WHERE session_id = ? ORDER BY seq").all(sid) as { type: string }[]).map((r) => r.type);
    expect(types).toEqual(["session.started", "context.injected", "tool.started", "tool.succeeded", "session.idle", "tool.succeeded", "summary.published", "session.idle", "session.ended"]);
    const bodies = (db.query("SELECT body FROM events WHERE session_id = ?").all(sid) as { body: string }[]).map((r) => r.body).join("\n");
    expect(bodies).not.toContain(cwd);
    expect(pending()).toHaveLength(0);
  });

  test("resumed session: old failures in the transcript are not reported again", async () => {
    const cwd = repo();
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: false, require_summary: true });
    saveToken(token);
    const transcript = join(tmp("tr"), "t.jsonl");
    const old = (id: string) =>
      JSON.stringify({ type: "assistant", message: { content: [{ type: "tool_use", id, name: "Edit" }] } }) + "\n" +
      JSON.stringify({ type: "user", message: { content: [{ type: "tool_result", tool_use_id: id, is_error: true, content: "String to replace not found in file." }] } }) + "\n";
    writeFileSync(transcript, old("h1") + old("h2") + old("h3"));
    const sid = crypto.randomUUID();
    const call = (o: object) => runHook(JSON.stringify({ session_id: sid, cwd, transcript_path: transcript, ...o }), { flushBudgetMs: 2000 });
    await call({ hook_event_name: "SessionStart", source: "resume" });
    await call({ hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "r1" });
    expect((db.query("SELECT count(*) AS n FROM events WHERE session_id = ? AND type = 'tool.failed'").get(sid) as { n: number }).n).toBe(0);
    writeFileSync(transcript, old("h1") + old("h2") + old("h3") + old("new1"));
    await call({ hook_event_name: "PreToolUse", tool_name: "Read", tool_use_id: "r2" });
    expect((db.query("SELECT count(*) AS n FROM events WHERE session_id = ? AND type = 'tool.failed'").get(sid) as { n: number }).n).toBe(1);
  });

  test("disconnected (emergency brake) and foreign repos send nothing", async () => {
    const cwd = repo();
    saveToken(token);
    const before = count();
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: true, require_summary: true });
    await runHook(JSON.stringify({ session_id: crypto.randomUUID(), cwd, hook_event_name: "SessionStart", source: "startup" }));
    saveConfig({ relay_url: relayUrl, projects: ["github.com/other/repo"], disconnected: false, require_summary: true });
    await runHook(JSON.stringify({ session_id: crypto.randomUUID(), cwd, hook_event_name: "SessionStart", source: "startup" }));
    expect(count()).toBe(before);
  });

  test("garbage input never throws", async () => {
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: false, require_summary: true });
    saveToken(token);
    expect(await runHook("not json")).toEqual({});
    expect(await runHook(JSON.stringify({ hook_event_name: "Stop" }))).toEqual({});
  });
});

describe("install into user settings (E3)", () => {
  test("merges with existing hooks, is idempotent and fully reversible", async () => {
    const home = tmp("claude");
    const settings = join(home, "settings.json");
    process.env.AMP_CLAUDE_SETTINGS = settings;
    const original = { model: "opus", hooks: { PreToolUse: [{ matcher: "Bash", hooks: [{ type: "command", command: "/usr/local/bin/my-guard" }] }] } };
    writeFileSync(settings, JSON.stringify(original));

    await install({ relayUrl, token, project, verify: true });
    await install({ relayUrl, token, project, verify: true });
    const s = JSON.parse(readFileSync(settings, "utf8"));
    expect(s.model).toBe("opus");
    expect(s.hooks.PreToolUse).toHaveLength(2);
    expect(s.hooks.PreToolUse[0].hooks[0].command).toBe("/usr/local/bin/my-guard");
    expect(s.hooks.Stop[0].hooks[0].command).toBe(hookCommand());
    expect(s.permissions.allow).toEqual(TOOL_PERMISSIONS);
    expect(existsSync(`${settings}.amp-backup`)).toBe(true);
    if (process.platform !== "win32") expect(statSync(join(process.env.AMP_HOME!, "token")).mode & 0o777).toBe(0o600);
    expect(readFileSync(launcherPath(), "utf8")).toContain("cli.ts");
    if (process.platform !== "win32") expect(statSync(launcherPath()).mode & 0o111).toBeTruthy();

    uninstall(true);
    expect(JSON.parse(readFileSync(settings, "utf8"))).toEqual(original);
    expect(existsSync(join(process.env.AMP_HOME!, "token"))).toBe(false);
    expect(existsSync(launcherPath())).toBe(false);
    delete process.env.AMP_CLAUDE_SETTINGS;
  });

  test("refuses a wrong token, http to remote hosts, and unreadable settings", async () => {
    await expect(install({ relayUrl, token: "amp_wrongwrongwrongwrongwrong", project })).rejects.toThrow("refused");
    await expect(install({ relayUrl: "http://example.org", token, project })).rejects.toThrow("https");
    const settings = join(tmp("claude"), "settings.json");
    writeFileSync(settings, "{ not json");
    process.env.AMP_CLAUDE_SETTINGS = settings;
    await expect(install({ relayUrl, token, project })).rejects.toThrow();
    expect(readFileSync(settings, "utf8")).toBe("{ not json");
    delete process.env.AMP_CLAUDE_SETTINGS;
  });

  test("recognizes its own hooks with Windows paths (#8)", async () => {
    expect(isOurs("'C:\\Users\\<user>\\my files\\.bun\\bin\\bun.exe' 'C:\\Users\\<user>\\my files\\amp\\agent\\src\\cli.ts' hook")).toBe(true);
    expect(isOurs("C:\\Users\\<user>\\.bun\\bin\\bun.exe C:\\Users\\<user>\\amp\\agent\\src\\cli.ts hook")).toBe(true);
    expect(isOurs("/usr/bin/bun /opt/amp/agent/src/cli.ts hook")).toBe(true);
    expect(isOurs("C:\\tools\\other\\cli.ts hook")).toBe(false);
    expect(isOurs("bun /opt/amp/agent/src/cli.ts mcp")).toBe(false);
    expect(isOurs("'C:\\Users\\<user>\\.bun\\bin\\bun.exe' 'C:\\Users\\<user>\\AppData\\Local\\amp\\0.1.0\\amp.js' hook")).toBe(true);
    expect(isOurs("~/.bun/bin/bun ~/.local/share/amp/0.1.0/amp.js hook")).toBe(true);
    const win = "'C:\\Users\\<user>\\.bun\\bin\\bun.exe' 'C:\\Users\\<user>\\amp\\agent\\src\\cli.ts' hook";
    const s = { hooks: Object.fromEntries(HOOK_EVENTS.map((ev) => [ev, [{ hooks: [{ type: "command", command: win, timeout: 10 }] }]])) };
    expect(withoutOurHooks(s)).toEqual({});
    expect(withOurHooks(s).hooks!.Stop).toHaveLength(1);
    process.env.AMP_CLAUDE_SETTINGS = join(tmp("winset"), "settings.json");
    writeFileSync(process.env.AMP_CLAUDE_SETTINGS, JSON.stringify(s));
    expect(hooksStatus()).toBe("clone");
    writeFileSync(process.env.AMP_CLAUDE_SETTINGS, JSON.stringify(withOurHooks(s, "C:\\Users\\<user>\\AppData\\Local\\amp\\0.1.0\\amp.js")));
    expect(hooksStatus()).toBe("installed");
    const { SubagentStop: _new, ...old } = s.hooks;
    writeFileSync(process.env.AMP_CLAUDE_SETTINGS, JSON.stringify({ hooks: old }));
    expect(hooksStatus()).toBe("incomplete");
    writeFileSync(process.env.AMP_CLAUDE_SETTINGS, "{}");
    expect(hooksStatus()).toBe("missing");
    delete process.env.AMP_CLAUDE_SETTINGS;
  });

  test("hidden token input: typed and pasted keys, backspace, abort (#7)", () => {
    let r = applySecretKeys("", "amp_abc");
    expect(r).toEqual({ value: "amp_abc", done: false, aborted: false });
    r = applySecretKeys(r.value, "dX\x7f\x1b[Def");
    expect(r).toEqual({ value: "amp_abcdef", done: false, aborted: false });
    expect(applySecretKeys(r.value, "\x1b[200~gh\x1b[201~\r")).toEqual({ value: "amp_abcdefgh", done: true, aborted: false });
    expect(applySecretKeys("amp_x", "\x15amp_y\n")).toEqual({ value: "amp_y", done: true, aborted: false });
    expect(applySecretKeys("amp_x", "\x03").aborted).toBe(true);
  });

  test("helpers keep foreign hooks", () => {
    const s = { hooks: { Stop: [{ hooks: [{ type: "command", command: "other" }] }] }, permissions: { allow: ["Bash(ls:*)"], deny: ["Read(~/.ssh/**)"] } };
    const ours = withOurHooks(withOurHooks(s));
    expect(ours.permissions!.allow).toEqual(["Bash(ls:*)", ...TOOL_PERMISSIONS]);
    expect(withoutOurHooks(ours)).toEqual(s);
    const older = { ...ours, permissions: { ...ours.permissions, allow: ["Bash(ls:*)", "mcp__amp__publish_summary"] } };
    expect(withOurHooks(older).permissions!.allow).toEqual(["Bash(ls:*)", ...TOOL_PERMISSIONS]);
    expect(withoutOurHooks(older)).toEqual(s);
  });

  test("publish_summary and publish_decision are offered only inside listed team repos", () => {
    const git = (dir: string, ...a: string[]) => Bun.spawnSync(["git", "-C", dir, ...a], { stdout: "ignore", stderr: "ignore" });
    const team = tmp("team");
    git(team, "init", "-q");
    git(team, "remote", "add", "origin", "https://github.com/team/repo.git");
    const other = tmp("other");
    git(other, "init", "-q");
    git(other, "remote", "add", "origin", "https://github.com/me/private.git");
    expect(teamToolsOffered(team)).toBe(false);
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: false, require_summary: true });
    expect(teamToolsOffered(team)).toBe(true);
    expect(teamToolsOffered(other)).toBe(false);
    expect(teamToolsOffered(tmp("nogit"))).toBe(false);
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: true, require_summary: true });
    expect(teamToolsOffered(team)).toBe(false);
  });

  test("the connector brings the team rules, only in connected repos, and they fit into what Claude Code loads (ADR 0006, #64)", async () => {
    // Claude Code cuts server instructions after 4,096 characters: https://code.claude.com/docs/en/mcp
    const LOADED_BY_CLAUDE_CODE = 4096;
    const instructionsIn = async (dir: string) => {
      const [here, there] = InMemoryTransport.createLinkedPair();
      const client = new Client({ name: "test", version: "1" });
      await Promise.all([createServer(dir).connect(there), client.connect(here)]);
      return client.getInstructions();
    };
    const repo = (remote: string) => {
      const dir = tmp("repo");
      for (const a of [["init", "-q"], ["remote", "add", "origin", remote]]) Bun.spawnSync(["git", "-C", dir, ...a]);
      return dir;
    };
    saveConfig({ relay_url: relayUrl, projects: [project], disconnected: false, require_summary: true });
    expect(await instructionsIn(repo("git@github.com:team/repo.git"))).toBe(TEAM_RULES);
    expect(TEAM_RULES.length).toBeLessThan(LOADED_BY_CLAUDE_CODE);
    expect(await instructionsIn(repo("git@github.com:someone/else.git"))).toBeUndefined();
  });
});

describe("connector as a fixed version (ADR 0003)", () => {
  const ROOT = join(import.meta.dir, "..", "..");
  const run = (dir: string, ...a: string[]) => {
    const p = Bun.spawnSync(["git", "-C", dir, "-c", "user.name=t", "-c", "user.email=t@example.com", "-c", "commit.gpgsign=false", "-c", "tag.gpgsign=false", ...a], {
      stdout: "pipe",
      stderr: "pipe",
    });
    if (p.exitCode !== 0) throw new Error(p.stderr.toString());
    return p.stdout.toString();
  };
  function tagged(): string {
    const repo = tmp("clone");
    run(repo, "init", "-q");
    run(repo, "remote", "add", "origin", "https://github.com/team/repo.git");
    for (const d of ["agent/src", "shared/src"]) cpSync(join(ROOT, d), join(repo, d), { recursive: true });
    for (const f of ["agent/package.json", "shared/package.json"]) cpSync(join(ROOT, f), join(repo, f));
    writeFileSync(join(repo, ".gitignore"), "node_modules\n");
    run(repo, "add", ".gitignore", "agent", "shared");
    run(repo, "commit", "-qm", "release");
    run(repo, "tag", "-a", "-m", "release", "connector-v0.1.0");
    writeFileSync(join(repo, "agent/src/marker.ts"), '(globalThis as Record<string, unknown>).marker = "CHECKOUT-ONLY";\n');
    writeFileSync(join(repo, "agent/src/cli.ts"), readFileSync(join(repo, "agent/src/cli.ts"), "utf8") + 'import "./marker.ts";\n');
    run(repo, "add", "agent");
    run(repo, "commit", "-qm", "after the release");
    for (const pkg of ["agent", "shared"]) symlinkSync(join(ROOT, pkg, "node_modules"), join(repo, pkg, "node_modules"), "junction");
    return repo;
  }

  test("builds a release from its tag, not from the checkout, and never overwrites it", async () => {
    const repo = tagged();
    expect(releaseVersions(repo)).toEqual(["0.1.0"]);
    const r = await buildRelease({ repo });
    expect(r).toMatchObject({ version: "0.1.0", built: true });
    expect(r.file).toBe(join(process.env.AMP_HOME!, "versions", "0.1.0", "amp.js"));
    const code = readFileSync(r.file, "utf8");
    expect(code.includes("CHECKOUT-ONLY")).toBe(false);
    expect(code.includes('"0.1.0"')).toBe(true);
    writeFileSync(r.file, "// installed earlier");
    expect(await buildRelease({ repo })).toMatchObject({ version: "0.1.0", built: false });
    expect(readFileSync(r.file, "utf8")).toBe("// installed earlier");
    await expect(buildRelease({ repo, version: "0.2.0" })).rejects.toThrow("not found");
    expect(run(repo, "status", "--porcelain")).toBe("");

    const dev = await buildDev(repo);
    expect(dev.version).toMatch(/^dev-[0-9a-f]{10}$/);
    expect(readFileSync(dev.file, "utf8").includes("CHECKOUT-ONLY")).toBe(true);

    const untagged = tmp("untagged");
    run(untagged, "init", "-q");
    await expect(buildRelease({ repo: untagged })).rejects.toThrow("no release tag");
  });

  test("install from the clone: hooks, MCP and amp run the release; a branch switch changes nothing", async () => {
    const repo = tagged();
    const settings = join(tmp("claude"), "settings.json");
    const env = { ...process.env, AMP_SOURCE: repo, AMP_TOKEN: token, AMP_CLAUDE_SETTINGS: settings, AMP_NO_BACKGROUND_FLUSH: "1" };
    const exec = async (argv: string[], stdin?: string) => {
      const p = Bun.spawn(argv, { env, stdin: stdin ? new Blob([stdin]) : "ignore", stdout: "pipe", stderr: "pipe" });
      const [out, err] = [await new Response(p.stdout).text(), await new Response(p.stderr).text()];
      return { code: await p.exited, out: out + err };
    };
    const cli = (args: string[]) => exec([process.execPath, ...args]);
    const first = await cli([join(ROOT, "agent/src/cli.ts"), "install", "--relay", relayUrl, "--project", project]);
    expect(first.out).toContain("connector 0.1.0 built");
    expect(first.code).toBe(0);
    const release = join(process.env.AMP_HOME!, "versions", "0.1.0", "amp.js");
    const s = JSON.parse(readFileSync(settings, "utf8"));
    for (const ev of HOOK_EVENTS) expect(s.hooks[ev][0].hooks[0].command).toBe(hookCommand(release));
    expect(loadConfig()?.connector).toEqual({ version: "0.1.0", path: release, source: repo });

    run(repo, "checkout", "-q", "-b", "other-branch");
    writeFileSync(join(repo, "agent/src/cli.ts"), "throw new Error('broken branch');\n");
    const before = count("session.started");
    const input = JSON.stringify({ hook_event_name: "SessionStart", session_id: "s-adr3", cwd: repo, source: "startup" });
    const hook = await exec(["sh", "-c", s.hooks.SessionStart[0].hooks[0].command], input);
    expect(hook.code).toBe(0);
    expect(count("session.started")).toBe(before + 1);

    const launcher = launcherPath();
    const viaShell = process.platform === "win32" ? ["cmd", "/c", launcher] : ["sh", launcher];
    expect(readFileSync(launcher, "utf8")).toContain(release);
    const status = await cli(["--eval", `Bun.spawnSync(${JSON.stringify([...viaShell, "status"])}, { stdout: "inherit" })`]);
    expect(status.out).toContain("connector:  0.1.0");
    expect(status.out).toContain("hooks:      installed");
    const again = await cli([release, "install"]);
    expect(again.code).toBe(0);
    expect(loadConfig()?.projects).toEqual([project]);
  }, 30_000);
});
