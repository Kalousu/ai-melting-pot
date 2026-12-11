// Identities with tokens (E11). Tokens are random, shown once, stored only as sha256 hash.
import type { Database } from "bun:sqlite";

export type Identity = { id: number; name: string; person_id: number; person: string };
export type Person = { id: number; github_login: string; name: string; enabled: boolean };

const TOKEN_PREFIX = "amp_";

export function newToken(): string {
  const bytes = crypto.getRandomValues(new Uint8Array(32));
  return TOKEN_PREFIX + Buffer.from(bytes).toString("base64url");
}

export function hashToken(token: string): string {
  return new Bun.CryptoHasher("sha256").update(token).digest("hex");
}

export function addPerson(db: Database, githubLogin: string, name: string): Person {
  if (!/^[A-Za-z0-9-]{1,39}$/.test(githubLogin)) throw new Error("invalid github login");
  db.query("INSERT INTO persons (github_login, name) VALUES (?, ?) ON CONFLICT(github_login) DO UPDATE SET name = excluded.name").run(githubLogin, name);
  return getPersonByLogin(db, githubLogin)!;
}

export function getPersonByLogin(db: Database, login: string): Person | null {
  const r = db.query("SELECT id, github_login, name, enabled FROM persons WHERE github_login = ?").get(login) as
    | { id: number; github_login: string; name: string; enabled: number }
    | null;
  return r ? { ...r, enabled: r.enabled === 1 } : null;
}

export function setPersonEnabled(db: Database, login: string, enabled: boolean): void {
  db.query("UPDATE persons SET enabled = ? WHERE github_login = ?").run(enabled ? 1 : 0, login);
}

/** Creates an identity and returns the plain token exactly once. */
export function createIdentity(db: Database, personLogin: string, identityName: string): { identity: Identity; token: string } {
  if (!/^[a-z0-9][a-z0-9-]{1,48}$/.test(identityName)) throw new Error("identity name: lowercase letters, digits, dashes");
  const person = getPersonByLogin(db, personLogin);
  if (!person) throw new Error(`unknown person ${personLogin}`);
  const token = newToken();
  db.query("INSERT INTO identities (person_id, name, token_hash) VALUES (?, ?, ?)").run(person.id, identityName, hashToken(token));
  const identity = identityByToken(db, token);
  if (!identity) throw new Error("identity creation failed");
  return { identity, token };
}

/** Replace the token of an existing identity (old token stops working immediately). */
export function rotateIdentityToken(db: Database, identityName: string): string {
  const token = newToken();
  const r = db.query("UPDATE identities SET token_hash = ?, revoked = 0 WHERE name = ?").run(hashToken(token), identityName);
  if (r.changes !== 1) throw new Error(`unknown identity ${identityName}`);
  return token;
}

export function revokeIdentity(db: Database, identityName: string): boolean {
  return db.query("UPDATE identities SET revoked = 1 WHERE name = ?").run(identityName).changes === 1;
}

export function identityByToken(db: Database, token: string | null | undefined): Identity | null {
  if (!token || !token.startsWith(TOKEN_PREFIX) || token.length > 100) return null;
  const r = db
    .query(
      `SELECT i.id, i.name, i.person_id, p.github_login AS person
       FROM identities i JOIN persons p ON p.id = i.person_id
       WHERE i.token_hash = ? AND i.revoked = 0 AND p.enabled = 1`,
    )
    .get(hashToken(token)) as Identity | null;
  return r;
}

export function bearer(req: Request): string | null {
  const h = req.headers.get("authorization");
  const m = h ? /^Bearer\s+(\S+)$/i.exec(h) : null;
  return m ? m[1]! : null;
}

// ---- dashboard web sessions (cookie) ----
const WEB_SESSION_DAYS = 14;
export const WEB_COOKIE = "amp_session";

export function createWebSession(db: Database, personId: number, now = new Date()): string {
  const token = newToken();
  const expires = new Date(now.getTime() + WEB_SESSION_DAYS * 86400_000).toISOString();
  db.query("INSERT INTO web_sessions (token_hash, person_id, expires_at) VALUES (?, ?, ?)").run(hashToken(token), personId, expires);
  return token;
}

export function personByWebSession(db: Database, token: string | null | undefined, now = new Date()): Person | null {
  if (!token || !token.startsWith(TOKEN_PREFIX) || token.length > 100) return null;
  const r = db
    .query(
      `SELECT p.id, p.github_login, p.name, p.enabled FROM web_sessions w JOIN persons p ON p.id = w.person_id
       WHERE w.token_hash = ? AND w.expires_at > ? AND p.enabled = 1`,
    )
    .get(hashToken(token), now.toISOString()) as { id: number; github_login: string; name: string; enabled: number } | null;
  return r ? { ...r, enabled: true } : null;
}

export function deleteWebSession(db: Database, token: string): void {
  db.query("DELETE FROM web_sessions WHERE token_hash = ?").run(hashToken(token));
}

export function cookieValue(req: Request, name: string): string | null {
  const c = req.headers.get("cookie");
  if (!c) return null;
  for (const part of c.split(";")) {
    const [k, ...v] = part.trim().split("=");
    if (k === name) return decodeURIComponent(v.join("="));
  }
  return null;
}
