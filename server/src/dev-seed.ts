import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { SCHEMA_VERSION, type ClientEvent, type DraftEvent } from "@amp/shared";
import { addPerson, createIdentity, getPersonByLogin } from "./auth.ts";
import { createApp } from "./app.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { issueEvents, pullEvents, pushEvent } from "./github/map.ts";
import { answerQuestion } from "./rules/questions.ts";

const cfg = loadConfig();
if (!/dev|demo|tmp|test/.test(cfg.dbPath)) throw new Error("refusing to seed a database whose path does not contain dev/demo/tmp/test");
mkdirSync(dirname(cfg.dbPath), { recursive: true });
const db = openDb(cfg.dbPath);
const app = createApp({ db });
const project = "github.com/demo-team/shop";
const now = Date.now();
const at = (minAgo: number) => new Date(now - minAgo * 60_000).toISOString();

const people = [
  ["demo-anna", "Anna"],
  ["demo-ben", "Ben"],
  ["demo-cem", "Cem"],
  ["demo-dana", "Dana"],
] as const;
const ids: Record<string, ReturnType<typeof createIdentity>["identity"]> = {};
for (const [login, name] of people) {
  addPerson(db, login, name);
  if (login !== "demo-dana" && !db.query("SELECT 1 FROM identities WHERE name = ?").get(`${login}-main`)) {
    ids[login] = createIdentity(db, login, `${login}-main`).identity;
  } else if (login !== "demo-dana") {
    ids[login] = { ...(db.query("SELECT id, name, person_id FROM identities WHERE name = ?").get(`${login}-main`) as { id: number; name: string; person_id: number }), person: login };
  }
}

const ctx = { db, project, now: new Date() };
const ingestGh = (m: { event: DraftEvent; person: string | null }[]) => m.forEach((x) => app.ingest(app.ctx, null, [x.event], x.person));
ingestGh(issueEvents(ctx, { number: 42, user: { login: "demo-anna" }, title: "Login mit GitHub", state: "open", assignees: [{ login: "demo-anna" }], updated_at: at(180) }));
ingestGh(issueEvents(ctx, { number: 51, user: { login: "demo-anna" }, title: "Warenkorb-API", state: "open", assignees: [{ login: "demo-ben" }], updated_at: at(170) }));
ingestGh(issueEvents(ctx, { number: 57, user: { login: "demo-anna" }, title: "Suche beschleunigen", state: "open", assignees: [{ login: "demo-cem" }], updated_at: at(160) }));
const DAY = 24 * 60;
ingestGh(issueEvents(ctx, { number: 49, user: { login: "demo-anna" }, title: "Passwort zurücksetzen", state: "open", assignees: [], updated_at: at(9 * DAY) }));
ingestGh(issueEvents(ctx, { number: 58, user: { login: "demo-anna" }, title: "Rabattcodes", state: "open", assignees: [{ login: "demo-dana" }], updated_at: at(4 * DAY) }));
ingestGh(issueEvents(ctx, { number: 64, user: { login: "demo-anna" }, title: "Fehlerseite 404", state: "open", assignees: [], updated_at: at(DAY) }));
ingestGh(issueEvents(ctx, { number: 66, user: { login: "demo-anna" }, title: "Produktbilder lazy laden", state: "open", assignees: [{ login: "demo-dana" }], updated_at: at(300) }));
ingestGh(issueEvents(ctx, { number: 38, user: { login: "demo-anna" }, title: "Newsletter-Anmeldung", state: "closed", assignees: [{ login: "demo-cem" }], closed_at: at(2 * DAY), updated_at: at(2 * DAY) }));
ingestGh(
  pullEvents(ctx, { number: 45, title: "Newsletter-Anmeldung", body: "Closes #38", state: "closed", merged_at: at(2 * DAY), html_url: "https://github.com/demo-team/shop/pull/45", head: { ref: "38-newsletter" }, user: { login: "demo-cem" }, created_at: at(3 * DAY), updated_at: at(2 * DAY) }),
);
ingestGh(issueEvents(ctx, { number: 60, user: { login: "demo-anna" }, title: "Checkout-Seite", state: "open", assignees: [{ login: "demo-dana" }], updated_at: at(150) }));

let n = 0;
const ev = (sid: string, minAgo: number, type: ClientEvent["type"], payload: object, issue: number | null = null): ClientEvent =>
  ({ schema_version: SCHEMA_VERSION, id: crypto.randomUUID(), ts: new Date(now - minAgo * 60_000 + n++).toISOString(), session_id: sid, project, issue, provider: "claude-code", type, payload }) as ClientEvent;

const branches: Record<number, string> = { 42: "42-login-github", 51: "51-cart-api", 57: "search-speedup" };
const tools = (sid: string, minAgo: number, issue: number, files: string[]) =>
  files.flatMap((f, i) => [ev(sid, minAgo - i, "tool.succeeded", { tool: "Edit", tool_use_id: crypto.randomUUID(), target: f, branch: branches[issue]! }, issue)]);

app.ingest(app.ctx, ids["demo-anna"]!, [
  ev("demo-s-anna-old", 26 * 60, "session.started", { source: "startup", branch: "42-login-github" }),
  ev("demo-s-anna-old", 25 * 60, "summary.published", { done: "Ablauf für den Login skizziert", open: "OAuth-App fehlt", next_step: "OAuth-App anlegen", branch: "42-login-github" }, 42),
  ev("demo-s-anna-old", 25 * 60, "session.ended", { reason: "other" }),
  ev("demo-s-anna", 95, "session.started", { source: "startup", branch: "42-login-github" }),
  ...tools("demo-s-anna", 90, 42, ["src/auth/github.ts", "src/auth/github.ts", "src/auth/session.ts", "src/routes/login.ts"]),
  ev("demo-s-anna", 75, "decision.published", { title: "Login nur über GitHub, kein eigenes Passwort", decision: "Wir melden alle über GitHub-OAuth an und speichern keine Passwörter.", reason: "Alle im Team haben ein GitHub-Konto. Passwörter müssten wir selbst sicher speichern.", alternatives: "E-Mail mit Magic Link: braucht einen Mailserver", files: ["src/auth/"] }, 42),
  ev("demo-s-anna", 60, "summary.published", { done: "GitHub-OAuth eingebaut, Session-Cookie gesetzt", open: "Logout fehlt noch", next_step: "Logout und Tests", branch: "42-login-github" }, 42),
  ev("demo-s-anna", 59, "session.idle", { summary_requested: false, branch: "42-login-github" }, 42),
  ...tools("demo-s-anna", 8, 42, ["src/routes/logout.ts"]),
]);
const answered = ev("demo-s-anna", 85, "question.asked", { question: "Sollen Sitzungen nach dem Schließen des Browsers weiter gelten?" }, 42);
app.ingest(app.ctx, ids["demo-anna"]!, [answered]);
const answer = answerQuestion(db, answered.id, "Ja, 30 Tage. Danach neu anmelden.", "demo-dana", new Date(now - 80 * 60_000));
if (typeof answer !== "string") app.ingest(app.ctx, null, answer, "demo-dana");
app.ingest(app.ctx, ids["demo-ben"]!, [
  ev("demo-s-ben", 40, "session.started", { source: "startup", branch: "51-cart-api" }),
  ...tools("demo-s-ben", 35, 51, ["api/cart.ts", "api/cart.test.ts", "src/auth/session.ts"]),
  ev("demo-s-ben", 30, "decision.published", { title: "Preise in Cent als ganze Zahl", decision: "Die Warenkorb-API liefert alle Preise als ganze Zahl in Cent.", reason: "Kommazahlen führen zu Rundungsfehlern bei Summen." }, 51),
  ev("demo-s-ben", 20, "question.asked", { question: "Darf der Warenkorb leere Positionen mit Menge 0 enthalten, oder soll die API sie löschen?", to: "Anna" }, 51),
  ...[3, 2, 1].map((m) => ev("demo-s-ben", m, "tool.failed", { tool: "Bash", tool_use_id: crypto.randomUUID(), target: "bun test api/cart.test.ts", error: "Exit code 1\nexpect(received).toBe(expected)", error_signature: "bash:exit code <n> | expect(received).tobe(expected)", detected_by: "hook" }, 51)),
]);
app.ingest(app.ctx, ids["demo-cem"]!, [
  ev("demo-s-cem", 20, "session.started", { source: "startup", branch: "search-speedup" }),
  ...tools("demo-s-cem", 15, 57, ["search/index.ts"]),
]);
ingestGh(pushEvent(ctx, { ref: "refs/heads/60-checkout", after: "c".repeat(40), commits: [{}, {}, {}], sender: { login: "demo-dana" }, head_commit: { timestamp: at(25) } }));
ingestGh(pushEvent(ctx, { ref: "refs/heads/66-lazy-images", after: "d".repeat(40), commits: [{}], sender: { login: "demo-dana" }, head_commit: { timestamp: at(120) } }));
ingestGh(
  pullEvents(ctx, { number: 61, title: "Checkout-Seite", body: "Closes #60", state: "open", draft: true, html_url: "https://github.com/demo-team/shop/pull/61", head: { ref: "60-checkout" }, user: { login: "demo-dana" }, created_at: at(12), updated_at: at(12) }),
);
console.log(`seeded ${(db.query("SELECT count(*) AS n FROM events").get() as { n: number }).n} events into ${cfg.dbPath}; login e.g. /auth/dev?login=demo-anna (${getPersonByLogin(db, "demo-anna")?.name})`);
