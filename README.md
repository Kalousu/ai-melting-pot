# Team-Dashboard für Menschen und Claude-Code-Agenten

Zeigt automatisch, wer (Mensch oder Agent) an welchem Issue arbeitet, was neu ist und wo etwas hängt.
Planung und Entscheidungen: `docs/planung/` (verbindlich), `docs/adr/`.

Stand: **Phase 1** (Fundament, Präsenz, Issues). Claims, MCP-Werkzeuge außer `publish_summary`,
Freigaben und Pause kommen in Phase 2–3.

## Aufbau

```
shared/   Event-Schema (TypeScript + zod), Bereinigung (Secrets, Pfade), API-Verträge
server/   Relay: Bun.serve + bun:sqlite, Token-Identitäten, seq/Cursor, Fehler-Schwellen,
          GitHub-Webhooks + Abfrage, GitHub-Login, Dashboard (React, mit Bun.build gebündelt)
agent/    Connector-CLI `amp`: hook, mcp, install, uninstall, disconnect, connect, status, flush
spikes/   Wegwerf-Experimente (nie importieren)
deploy/   Beispiele für Caddy und systemd
```

Nur Bun und TypeScript; Laufzeit-Abhängigkeiten: `react`, `react-dom`, `@modelcontextprotocol/sdk`, `zod`.

## Entwickeln

```bash
bun install
bun test            # alle Tests (Relay-Regeln, Outbox, Hook-Mapping, GitHub, Dashboard)
bun run typecheck
bun run guard       # Repo-Regeln: Secrets, persönliche Daten, verbotene Dateien, Abhängigkeiten
git config core.hooksPath .githooks   # einmal pro Klon: Guard vor jedem Commit

# Dashboard mit Demodaten (erfundene Personen, nur lokal):
AMP_DB_PATH=./data/dev.sqlite bun server/src/dev-seed.ts
AMP_DB_PATH=./data/dev.sqlite AMP_DEV_LOGIN=1 bun server/src/main.ts
# Browser: http://localhost:8787/auth/dev?login=demo-anna
```

`AMP_DEV_LOGIN=1` umgeht den GitHub-Login und ist nur mit einer `localhost`-Adresse erlaubt.

## Agent verbinden (jede Person, unter einer Minute)

1. Dashboard öffnen → mit GitHub anmelden → unten „Agent verbinden“ → Token erzeugen.
2. Dieses Repo einmal klonen und `bun install` ausführen.
3. Im **Team-Repo** ausführen und den Token einfügen (die Eingabe bleibt unsichtbar):
   ```bash
   bun <pfad-zu-diesem-repo>/agent/src/cli.ts install --relay https://<dashboard-adresse>
   ```

Den Token **nie in einen Chat mit Claude** kopieren, auch nicht in Screenshots oder Notizen. Ist das passiert:
im Dashboard unter „Agent verbinden“ denselben Namen eingeben und „Token ersetzen“ bestätigen. Das alte Token gilt
dann sofort nicht mehr; danach `install` mit dem neuen Token wiederholen.

Nach einem Update dieses Repos zeigt `amp status` bei `hooks` womöglich „incomplete“ (neue Hooks, z. B. `SubagentStop`).
Dann `install` einfach noch einmal ausführen; es ist idempotent.

`install` trägt die Hooks in `~/.claude/settings.json` ein (Benutzer-Einstellungen, nie ins Repo, E3;
vorher wird `settings.json.amp-backup` angelegt), erlaubt dort das Werkzeug `mcp__amp__publish_summary`,
registriert den MCP-Server `amp` im Benutzer-Scope und speichert den Token in `~/.config/amp/token` (Rechte 600).
Der MCP-Server bietet `publish_summary` nur in den eingetragenen Team-Repos an; in allen anderen Projekten
gibt es das Werkzeug nicht. `uninstall` entfernt Hooks und Erlaubnis wieder.

Einen fertigen Befehl `amp` gibt es noch nicht (Vorschlag dazu: ADR 0003). Bis dahin einen Alias anlegen,
z. B. in `~/.bashrc`, sonst immer den vollen Aufruf schreiben. Ein `install` ohne `bun …/cli.ts` davor ist der
Linux-Systembefehl und meldet „missing file operand“.

```bash
alias amp='bun <pfad-zu-diesem-repo>/agent/src/cli.ts'
```

| Befehl | Wirkung |
| --- | --- |
| `amp status` | Zeigt Verbindung, Projekte, Outbox und **was geteilt wird** |
| `amp disconnect` | **Notbremse**: Hooks tun nichts mehr, ungesendete Ereignisse werden gelöscht |
| `amp connect` | Wieder verbinden |
| `amp uninstall [--purge]` | Hooks und MCP-Server entfernen (`--purge`: auch Token, Outbox, Zustand) |

**Geteilt** wird nur für Repos, die bei `install` eingetragen wurden: Sitzung Start/Ende, welches Werkzeug lief,
Dateipfad relativ zum Repo bzw. gekürzter Befehl ohne Secrets, gekürzte Fehlermeldungen, Issue-Nummer aus dem
Auftrag (nur die Nummer), Branch-Name, Zusammenfassung des Agenten.
**Nie geteilt:** Prompt-Texte, Datei-Inhalte, Werkzeug-Ausgaben, Antworten von Claude.

## Server betreiben

Ein Bun-Prozess + eine SQLite-Datei auf einem VPS, davor Caddy für HTTPS (E10, E11). Beispiele in `deploy/`.

| Variable | Bedeutung |
| --- | --- |
| `AMP_PUBLIC_URL` | Öffentliche Adresse, z. B. `https://dashboard.example.org` |
| `AMP_DB_PATH` | SQLite-Datei (Standard `./data/relay.sqlite`) |
| `PORT` | Lokaler Port hinter Caddy (Standard 8787, lauscht nur auf 127.0.0.1) |
| `GITHUB_CLIENT_ID`, `GITHUB_CLIENT_SECRET` | GitHub-OAuth-App für den Dashboard-Login (Callback: `<AMP_PUBLIC_URL>/auth/github/callback`) |
| `GITHUB_WEBHOOK_SECRET` | Secret des Repo-Webhooks (`<AMP_PUBLIC_URL>/webhooks/github`, JSON; Ereignisse: Issues, Pull requests, Pushes, Branch or tag creation) |
| `GITHUB_TOKEN` | Fine-grained Token, **nur Lesen**, nur dieses Repo (Issues, Pull requests, Metadata) – für die Abfrage alle paar Minuten |
| `GITHUB_REPO` | `owner/name` des Team-Repos |
| `GITHUB_POLL_MINUTES` | Abfrage-Intervall (Standard 5) |
| `AMP_RETENTION_DAYS` | Aufbewahrung der Ereignisse in Tagen (Standard 90 laut ADR 0002 D11, `0` = unbegrenzt) |

Secrets nur über Umgebungsvariablen bzw. eine Datei mit Rechten 600, nie ins Repo.

Personen freischalten und verwalten (auf dem Server):

```bash
bun server/src/admin.ts add-person <github-login> "<Name>"
bun server/src/admin.ts list
bun server/src/admin.ts disable-person <github-login>    # sperrt Login und alle Tokens
bun server/src/admin.ts revoke <identität>              # einzelnen Token sperren
```

Aktualisieren (manuell, bewusst ohne automatisches Deployment: GitHub bekommt keinen Zugriff auf den Server).
Der Server holt den Code mit einem eigenen Deploy-Key, der nur dieses Repo lesen darf. `deploy/amp-update.sh`
liegt als geprüfte Kopie in `/usr/local/sbin/amp-update`; Änderungen am Skript erst lesen, dann neu kopieren.

```bash
amp-update              # auf origin/main vorspulen, Pakete installieren, neu starten, /healthz prüfen
amp-update <commit>     # auf einen bestimmten Stand zurück
```

Backup (bei laufendem Server möglich):

```bash
sqlite3 data/relay.sqlite ".backup 'backup/relay-$(date +%F).sqlite'"
```

## Team-Repo vorbereiten

Den Abschnitt aus `docs/team-repo-claude-md.md` in die `CLAUDE.md` des Team-Repos übernehmen
(Branch-Namen `<issue-nr>-<kurztitel>`, Zusammenfassung vor dem Ende, Kontext ist Information).
Im Probelauf ist das vorerst dieses Repo; hier steht der Abschnitt schon („Team dashboard“ in `CLAUDE.md`).
