import { describe, expect, test } from "bun:test";
import { SCHEMA_VERSION, type ClientEvent, type SessionContext } from "@amp/shared";
import { addPerson, createIdentity, setPersonEnabled } from "../auth.ts";
import { createApp } from "../app.ts";
import { contextsFor } from "../context.ts";
import { openDb } from "../db.ts";
import { issueEvents, pullEvents } from "../github/map.ts";
import { githubWebhookRoute } from "../github/webhook.ts";
import { prune } from "../maintenance.ts";
import { issueDetail } from "../views.ts";

const NOW = new Date("2026-12-24T12:00:00.000Z");
const DAY = 24 * 60;
const ago = (min: number) => new Date(NOW.getTime() - min * 60_000).toISOString();
const project = "github.com/team/repo";
const SECRET = "s";

function setup() {
  let now = NOW;
  const db = openDb(":memory:");
  addPerson(db, "kseeberg", "Katrin");
  addPerson(db, "kalousu", "Kevin");
  const katrin = createIdentity(db, "kseeberg", "katrin-laptop").identity;
  const kevin = createIdentity(db, "kalousu", "kevin-laptop").identity;
  const app = createApp({ db, now: () => now });
  app.use(githubWebhookRoute(app, { secret: SECRET, repo: "team/repo" }));
  const gh = { db, project, now };
  for (const n of [46, 48]) issueEvents(gh, { number: n, title: `Issue ${n}`, state: "open", user: { login: "kalousu" }, updated_at: ago(DAY) });
  return {
    db,
    katrin,
    kevin,
    at: (minLater: number) => (now = new Date(NOW.getTime() + minLater * 60_000)),
    send: (who: typeof katrin, ...events: ClientEvent[]) => app.ingest(app.ctx, who, events),
    push: async (login: string, branch: string, over: object) => {
      const body = JSON.stringify({ ref: `refs/heads/${branch}`, after: "a".repeat(40), repository: { html_url: "https://github.com/team/repo" }, sender: { login }, ...over });
      const sig = "sha256=" + new Bun.CryptoHasher("sha256", SECRET).update(body).digest("hex");
      const res = await app.fetch(new Request("http://relay/webhooks/github", { method: "POST", headers: { "x-github-event": "push", "x-hub-signature-256": sig }, body }));
      expect(res!.status).toBe(200);
    },
    pull: (branch: string, login: string, over: object) =>
      pullEvents(gh, { number: 7, title: "x", body: "", state: "closed", html_url: "https://github.com/team/repo/pull/7", head: { ref: branch }, user: { login }, created_at: ago(90), updated_at: ago(0), ...over }),
    elsewhere: (who: typeof katrin, sid: string): SessionContext["changed_elsewhere"] => contextsFor(db, who, [sid], now)[0]!.changed_elsewhere,
    detected: () => (db.query("SELECT json_extract(body, '$.payload') AS p FROM events WHERE type = 'overlap.detected' ORDER BY seq").all() as { p: string }[]).map((r) => JSON.parse(r.p)),
  };
}

const ev = (sid: string, minAgo: number, type: ClientEvent["type"], payload: object): ClientEvent =>
  ({ schema_version: SCHEMA_VERSION, id: crypto.randomUUID(), ts: ago(minAgo), session_id: sid, project, issue: null, provider: "claude-code", type, payload }) as ClientEvent;
const start = (sid: string, minAgo: number, branch: string) => ev(sid, minAgo, "session.started", { source: "startup", branch });
const usualBranch: Record<string, string> = { a: "46-prices", b: "48-shipping" };
const edit = (sid: string, minAgo: number, target: string, branch = usualBranch[sid]!) => ev(sid, minAgo, "tool.succeeded", { tool: "Edit", tool_use_id: crypto.randomUUID(), target, branch });
const commit = (files: string[], over: object = {}) => ({ distinct: true, message: "work", added: [], modified: files, removed: [], ...over });

describe("same file on several open branches (K1, ADR 0004, #48)", () => {
  test("the relay reports it once, tells the other session and shows it at both issues", () => {
    const s = setup();
    s.send(s.katrin, start("a", 60, "46-prices"), edit("a", 50, "api/cart.ts"), edit("a", 49, "api/cart.ts"));
    s.send(s.kevin, start("b", 40, "48-shipping"));
    expect(s.elsewhere(s.kevin, "b")).toEqual([{ branch: "46-prices", issue: 46, by: "Katrin", files: [{ path: "api/cart.ts", edits: 2, pushed: false }] }]);
    expect(s.detected()).toEqual([]);
    s.send(s.kevin, edit("b", 30, "api/cart.ts"), edit("b", 29, "api/cart.ts"));
    s.send(s.katrin, edit("a", 20, "api/cart.ts"));
    expect(s.detected()).toEqual([{ path: "api/cart.ts", branch: "48-shipping", other_branch: "46-prices", other_issue: 46 }]);
    expect(issueDetail(s.db, 46, false, NOW)!.overlaps).toEqual([{ path: "api/cart.ts", others: [{ branch: "48-shipping", issue: 48, name: "Kevin", last_at: ago(29) }] }]);
    expect(issueDetail(s.db, 48, false, NOW)!.overlaps).toEqual([{ path: "api/cart.ts", others: [{ branch: "46-prices", issue: 46, name: "Katrin", last_at: ago(20) }] }]);
  });

  test("pushes count too: people without an agent and changes made in a shell", async () => {
    const s = setup();
    await s.push("kseeberg", "46-prices", { commits: [commit(["api/cart.ts"]), commit([], { added: ["api/new.ts"], removed: ["api/old.ts"] })] });
    s.send(s.kevin, start("b", 5, "48-shipping"));
    const [branch] = s.elsewhere(s.kevin, "b");
    expect(branch).toMatchObject({ branch: "46-prices", issue: 46, by: "Katrin" });
    expect(branch!.files.map((f) => [f.path, f.edits, f.pushed]).sort()).toEqual([["api/cart.ts", 0, true], ["api/new.ts", 0, true], ["api/old.ts", 0, true]]);
  });

  test("no false alarms: main itself, main merged into a branch, files everyone changes, files outside the repo", async () => {
    const s = setup();
    await s.push("kseeberg", "main", { commits: [commit(["api/cart.ts"])] });
    await s.push("kseeberg", "46-prices", { commits: [commit(["api/cart.ts"], { distinct: false }), commit(["api/cart.ts"], { message: "Merge branch 'main' into 46-prices" }), commit(["README.md", "docs/README.md", "bun.lock", "CLAUDE.md"])] });
    s.send(s.katrin, start("a", 9, "main"), edit("a", 8, "api/cart.ts", "main"), edit("a", 7, "(outside repo)"));
    s.send(s.kevin, start("b", 5, "48-shipping"));
    expect(s.elsewhere(s.kevin, "b")).toEqual([]);
  });

  test("an edit without a branch (connector 0.1.2) is not attributed to a guessed one", () => {
    const s = setup();
    s.send(s.katrin, start("a", 60, "46-prices"), ev("a", 50, "tool.succeeded", { tool: "Edit", tool_use_id: "t", target: "api/cart.ts" }));
    s.send(s.kevin, start("b", 5, "48-shipping"));
    expect(s.elsewhere(s.kevin, "b")).toEqual([]);
  });

  test("a branch created during the run counts as the own one", () => {
    const s = setup();
    s.send(s.katrin, start("a", 60, "main"), edit("a", 50, "api/cart.ts", "46-prices"));
    expect(s.elsewhere(s.katrin, "a")).toEqual([]);
    s.send(s.kevin, start("b", 5, "48-shipping"));
    expect(s.elsewhere(s.kevin, "b")[0]!.branch).toBe("46-prices");
  });

  test("it ends with the merge; work on the same branch afterwards counts again", () => {
    const s = setup();
    s.send(s.katrin, start("a", 60, "46-prices"), edit("a", 50, "api/cart.ts"));
    s.send(s.kevin, start("b", 45, "48-shipping"));
    s.pull("46-prices", "kseeberg", { merged_at: ago(40), closed_at: ago(40) });
    expect(s.elsewhere(s.kevin, "b")).toEqual([]);
    s.send(s.katrin, edit("a", 30, "api/cart.ts"));
    expect(s.elsewhere(s.kevin, "b")[0]!.files).toEqual([{ path: "api/cart.ts", edits: 1, pushed: false }]);
  });

  test("an outsider's closed pull request with the same branch name changes nothing", () => {
    const s = setup();
    s.send(s.katrin, start("a", 60, "46-prices"), edit("a", 50, "api/cart.ts"));
    s.send(s.kevin, start("b", 45, "48-shipping"));
    s.pull("46-prices", "stranger", { closed_at: ago(10) });
    expect(s.elsewhere(s.kevin, "b")).toHaveLength(1);
  });

  test("it ends when the branch is deleted or forgotten for 14 days", async () => {
    const s = setup();
    s.send(s.katrin, start("a", 60, "46-prices"), edit("a", 50, "api/cart.ts"), edit("a", 50, "api/x.ts", "47-other"));
    s.send(s.kevin, start("b", 45, "48-shipping"));
    await s.push("kseeberg", "46-prices", { deleted: true, after: "0".repeat(40), commits: [] });
    expect(s.elsewhere(s.kevin, "b").map((b) => b.branch)).toEqual(["47-other"]);
    s.at(14 * DAY);
    expect(s.elsewhere(s.kevin, "b")).toEqual([]);
    prune(s.db, 90, new Date(NOW.getTime() + 14 * DAY * 60_000));
    expect(s.db.query("SELECT count(*) AS n FROM branch_files").get()).toEqual({ n: 0 });
  });

  test("changes by a disabled person reach no agent", () => {
    const s = setup();
    s.send(s.katrin, start("a", 60, "46-prices"), edit("a", 50, "api/cart.ts"));
    s.send(s.kevin, start("b", 45, "48-shipping"));
    setPersonEnabled(s.db, "kseeberg", false);
    expect(s.elsewhere(s.kevin, "b")).toEqual([]);
  });
});
