// Admin CLI for the relay operator (run on the server).
//   bun server/src/admin.ts add-person <github-login> <name>
//   bun server/src/admin.ts disable-person <github-login>
//   bun server/src/admin.ts create-identity <github-login> <identity-name>   → prints token once
//   bun server/src/admin.ts rotate-token <identity-name>                     → prints new token once
//   bun server/src/admin.ts revoke <identity-name>
//   bun server/src/admin.ts list
import { addPerson, createIdentity, revokeIdentity, rotateIdentityToken, setPersonEnabled } from "./auth.ts";
import { loadConfig } from "./config.ts";
import { openDb } from "./db.ts";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";

const [cmd, a, b] = process.argv.slice(2);
const cfg = loadConfig();
mkdirSync(dirname(cfg.dbPath), { recursive: true });
const db = openDb(cfg.dbPath);

function usage(): never {
  console.error(`usage: bun server/src/admin.ts <command>
  add-person <github-login> <name>
  disable-person <github-login>
  create-identity <github-login> <identity-name>   prints the token once
  rotate-token <identity-name>                     prints the new token once
  revoke <identity-name>
  list`);
  process.exit(2);
}

switch (cmd) {
  case "add-person":
    if (!a || !b) usage();
    console.log(addPerson(db, a, b));
    break;
  case "disable-person":
    if (!a) usage();
    setPersonEnabled(db, a, false);
    console.log(`disabled ${a}`);
    break;
  case "create-identity": {
    if (!a || !b) usage();
    const { identity, token } = createIdentity(db, a, b);
    console.log(`identity ${identity.name} for ${identity.person}`);
    console.log(`token (shown once): ${token}`);
    break;
  }
  case "rotate-token":
    if (!a) usage();
    console.log(`new token (shown once): ${rotateIdentityToken(db, a)}`);
    break;
  case "revoke":
    if (!a) usage();
    console.log(revokeIdentity(db, a) ? `revoked ${a}` : `unknown identity ${a}`);
    break;
  case "list":
    console.table(
      db.query(
        `SELECT p.github_login, p.name, p.enabled, i.name AS identity, i.revoked
         FROM persons p LEFT JOIN identities i ON i.person_id = p.id ORDER BY p.github_login, i.name`,
      ).all(),
    );
    break;
  default:
    usage();
}
