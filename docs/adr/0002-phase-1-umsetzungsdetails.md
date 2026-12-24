# ADR 0002 – Phase 1: Umsetzungsdetails zur Bestätigung

- **Status:** Angenommen (12.12.2026) – D1–D18 von Kevin bestätigt (D17 und D18 am 12.12.2026); D4 mit Prüfung vor dem Probelauf
- **Datum:** 12.12.2026
- **Phase:** 1
- **Kontext:** Beim Bau von `shared/`, `server/` und `agent/` waren Details zu entscheiden, die die Planung offen lässt. Keine der Entscheidungen E1–E16 wurde geändert. Wo eine Entscheidung eine Planungsregel berührt, steht das dabei.

## Entscheidungen

| Nr. | Frage | Umgesetzt | Begründung | Alternative |
| --- | --- | --- | --- | --- |
| D1 | Wie kommt `summary.published` zum Relay, obwohl der MCP-Server die `session_id` nicht kennt? | Der MCP-Server `amp` hat in Phase 1 nur das Werkzeug `publish_summary` und sendet selbst nichts. Der `PostToolUse`-Hook sieht die Eingabe von `mcp__amp__publish_summary` und schickt das bereinigte Ereignis mit der richtigen `session_id`. | Kein zweiter Netzweg, keine Zuordnungsprobleme; im echten Lauf geprüft | MCP-Server meldet selbst (braucht Session-Zuordnung) |
| D2 | Wann verlangt der Stop-Hook eine Zusammenfassung? | Nur wenn seit dem letzten Auftrag ein ändernder Werkzeugaufruf lief (`Edit`, `Write`, `MultiEdit`, `NotebookEdit`, `Bash`, `PowerShell`, siehe Nachtrag D2) | Reine Fragen ohne Arbeit erzeugen keine Pflicht-Zusammenfassung (A6). Abnahmekriterium „jeder Lauf endet mit Zusammenfassung“ gilt damit für **Arbeits**-Läufe | Immer verlangen |
| D3 | Welche Repos meldet der Connector? | Nur Repos, deren normalisierte Remote-URL bei `install` in `projects` eingetragen wurde; alles andere wird nicht gemeldet | Freiwilligkeit und Transparenz (A4): private Projekte bleiben privat | Alle Git-Repos melden |
| D4 | Fehler, die kein Hook meldet (V3) | Umgesetzt **ohne eigenen Folge-Spike**: Transkript wird bei `PreToolUse` und `Stop` ab dem letzten Byte-Offset nach `tool_result` mit `is_error` durchsucht; Abbrüche durch den Nutzer werden ignoriert; Doppelmeldungen per `tool_use_id` verhindert. Im echten Lauf geprüft (fehlgeschlagenes `Edit` erkannt, `detected_by: transcript`) | Das Transkript-Format wurde aus den Spike-Läufen gelesen; der echte Lauf bestätigt es | Eigener Spike vorher (war in ADR 0001 vorgesehen). **Angenommen mit Auflage:** Vor dem Probelauf mit dem Team mit der dann aktuellen Claude-Code-Version prüfen: fehlgeschlagenes `Edit`, abgelehnte Berechtigung, Abbruch, Subagent, `resume`, großes Transkript |
| D5 | Welche Pfade verlassen den Rechner? | Dateipfade nur relativ zum Repo; Pfade außerhalb werden zu `(outside repo)`; in Befehlen, Fehlern und Zusammenfassungen werden Repo-Wurzel und Home-Verzeichnis durch `.` bzw. `~` ersetzt | Home-Pfade verraten Benutzernamen | – |
| D6 | GitHub-Logins von Personen außerhalb des Teams | Werden nicht gespeichert (nur Logins aus der Tabelle `persons`) | Keine Daten über Außenstehende | Alle Logins speichern |
| D7 | Webhook und Abfrage melden dieselbe Tatsache | Feste IDs aus dem Inhalt (z. B. `pr.opened` + Repo + PR-Nummer) → doppelte Meldungen verwirft das bestehende Dedup | Keine zweite Dedup-Logik nötig | Delivery-ID speichern |
| D8 | Identitäten und Token | Jede Person erzeugt im Dashboard eigene Identitäten `<login>-<name>`; erneutes Erzeugen ersetzt den Token (alter sofort ungültig). Der Admin kann weiter per `admin.ts` anlegen und sperren | Einrichtung in unter einer Minute (A4) ohne Admin | Nur der Admin vergibt Token |
| D9 | Wer darf die Issue-Zuordnung einer Sitzung korrigieren? | Nur die Person, der die Sitzung gehört; „manuell“ wird nie automatisch überschrieben | Keine Eingriffe in fremde Agenten vor Phase 3 (E7) | Alle Teammitglieder |
| D10 | GitHub-Aktivität in der Präsenz | Nur bei Personen **ohne** sichtbaren Agenten | Eine Zeile pro Person, wenig Rauschen (A6); A3 bleibt erfüllt | Immer anzeigen |
| D11 | Aufbewahrung | Standard **90 Tage**, per `AMP_RETENTION_DAYS` änderbar; abgelaufene Login-Sitzungen werden gelöscht | Sicherheitsregel „begrenzte Aufbewahrung“; die Dauer ist in 07 noch offen | 30 Tage / unbegrenzt |
| D12 | Fehler-Schwellen | „Derselbe Fehler“ = gleiche normalisierte Signatur, **3× in 15 min** pro Sitzung; zusätzlich **5 beliebige Fehler in 5 min**; Abbrüche zählen nicht; pro Regel höchstens eine Warnung je Zeitfenster. Die Warnung bleibt sichtbar bis zur nächsten Zusammenfassung oder zum Sitzungsende | Feste Schwellen laut Anforderung 6 | Andere Werte |
| D13 | Kennzahl Issue-Zuordnung (Abnahme 80 %) | Anteil der Werkzeugaufrufe der letzten 7 Tage, deren Sitzung ein Issue hat (auch nachträglich per PR oder manuell); nur auf Team-Ebene im Dashboard | Messbar ohne Einzelbewertung (10_Arbeitsregeln) | Anteil der Sitzungen oder der Zeit |
| D14 | Entwicklungs-Login | `AMP_DEV_LOGIN=1` erlaubt `/auth/dev?login=…`, startet aber nur mit einer `localhost`-Adresse | Lokales Testen ohne OAuth-App; auf dem Server ausgeschlossen | Keiner |
| D15 | Ereignis `session.idle` | Hat jetzt zusätzlich ein optionales Feld `branch`, weil der Agent den Branch während der Sitzung anlegen kann | Sonst bleibt der Branch der Sitzung auf `main` stehen | Eigenes Ereignis |
| D16 | Werkzeuge für die Entwicklung | `typescript` und `@types/*` als **devDependencies** (nur Typprüfung, nicht ausgeliefert); Bun-Workspaces für `shared/`, `server/`, `agent/` | Bun prüft keine Typen; Workspaces sind in Bun eingebaut, kein Monorepo-Werkzeug | Ohne Typprüfung. Von Kevin zugelassen (Abhängigkeitsregel) |
| D17 | Stop-Hook in Sitzungen, die vor `amp install` gestartet wurden | Zusammenfassung nur verlangen, wenn die Sitzung ein `SessionStart` mit installierten Hooks hatte (`started_with_connector`). Hooks übernimmt Claude Code sofort, den MCP-Server `amp` aber erst in neuen Sitzungen | Sonst verlangt der Hook ein Werkzeug, das der Agent nicht hat (beim ersten Deployment beobachtet). Nachgetragen 12.12.2026 | Immer verlangen |
| D18 | Wo ist `publish_summary` sichtbar und erlaubt? | Der MCP-Server bietet das Werkzeug nur an, wenn die Sitzung in einem eingetragenen Team-Repo läuft (Claude Code startet MCP-Server im Sitzungsordner und setzt `CLAUDE_PROJECT_DIR`, mit 2.1.346 geprüft) und der Connector nicht getrennt ist. `install` trägt `mcp__amp__publish_summary` in `permissions.allow` der Benutzer-Einstellungen ein; `uninstall` entfernt es | Keine Rückfrage pro Zusammenfassung im Team-Repo, in privaten Projekten kein fremdes Werkzeug. Die Erlaubnis greift nur dort, wo es das Werkzeug gibt. Von Kevin am 12.12.2026 gewählt (Option A) | Erlaubnis pro Repo in `.claude/settings.local.json`; MCP-Server per `.mcp.json` im Repo (widerspricht E3) |

## Nachtrag D4 und D17: Prüfung vor dem Probelauf (20.12.2026, Claude Code 2.1.351, #3)

Geprüft mit echtem Claude Code 2.1.351 (Modell Haiku, eigenes Abo), Connector und lokalem Relay, in einem Test-Repo ohne echte Daten. Gezählt wurde, wie oft `tool.failed` ankommt.

| Fall | Ergebnis vorher | Nach dem Fix |
| --- | --- | --- |
| Fehlgeschlagenes `Edit` (kein Hook) | 1× über das Transkript | unverändert |
| Abgelehnte Berechtigung (`Bash` außerhalb des Arbeitsordners) | 1× über das Transkript | unverändert |
| `Bash` mit Exit-Code 1 (Hook **und** Transkript sehen ihn) | 1× über den Hook, keine Doppelmeldung | unverändert |
| Abbruch mit Esc während eines Befehls | 0× (Transkript: „doesn't want to proceed“, wird ignoriert; kein Hook) | unverändert |
| `--resume` | Gleiche `session_id`, `source: resume`; alte Fehler nicht erneut, neuer Fehler 1× | unverändert |
| Subagent | `Bash`-Fehler 1× über den Hook; fehlgeschlagenes `Edit` **fehlte** | 1× über `SubagentStop` |
| Großes Transkript (10,5 MB) | Vollständig gelesen in 3 Abschnitten, 41 ms; üblicher Hook-Aufruf ca. 1 ms | unverändert |
| `/compact` in einer Sitzung, die vor `install` begann (D17) | Stop-Hook **verlangte** `publish_summary`, der Agent suchte das Werkzeug vergeblich | keine Forderung |

Geprüfte Fakten zum Format (2.1.351): Fehler stehen weiter als `tool_result` mit `is_error` in `user`-Einträgen. Hooks für Werkzeuge eines Subagenten tragen die `session_id` der Hauptsitzung und `agent_id`, ihr `transcript_path` zeigt aber auf das Haupt-Transkript. Das Transkript des Subagenten liegt getrennt; `SubagentStop` nennt es in `agent_transcript_path`.

Änderungen:
- **Subagenten:** Neuer Hook `SubagentStop`. Er liest das Transkript des Subagenten einmal ganz (höchstens 32 MB) und meldet Fehler mit `agent_id`. Doppelte Meldungen verhindert weiter die `tool_use_id`. Bestehende Installationen brauchen ein erneutes `amp install`; `amp status` zeigt bis dahin „incomplete“.
- **D17:** `SessionStart` mit `source: compact` ändert `started_with_connector` nicht mehr. Nach `/compact` läuft derselbe Prozess weiter, der MCP-Server ist also genau dann geladen, wenn er es vorher war. `startup`, `resume`, `clear` und `fork` setzen den Wert weiter. Bei `--resume` startet ein neuer Prozess, der den MCP-Server lädt.
  - Annahme, nicht geprüft: `/clear` und `/resume` innerhalb einer Sitzung, die vor `install` gestartet wurde, verlangen weiterhin einmal eine Zusammenfassung.
  - Die Begründung des Stop-Hooks nennt jetzt den genauen Werkzeugnamen und sagt: „gibt es das Werkzeug nicht, einfach aufhören“. Dieser Fall kostet so höchstens einen kurzen Zusatzschritt.

## Nachtrag D2: PowerShell (23.12.2026, von Katrin entschieden, #6)

- **Frage:** Sollen Läufe, die nur das Werkzeug `PowerShell` nutzen, am Ende eine Zusammenfassung verlangen?
- **Varianten:** (A) wie `Bash` behandeln; (B) unverändert, nur `Bash` zählt.
- **Entscheidung:** A. Unter Windows führt Claude Code Befehle auch über `PowerShell` aus. Ohne diese Regel fehlt die Zusammenfassung solcher Läufe im Dashboard, obwohl dieselbe Arbeit mit `Bash` eine verlangt.
- **Unverändert:** Der Befehlstext von `PowerShell` wird nicht gesendet, nur dass das Werkzeug lief. Wirksam wird die Änderung erst mit der nächsten Connector-Version.

## Nicht umgesetzt (bewusst)

- **PR-Beschreibung mit Zusammenfassung** (04, Ablauf C): Der GitHub-Token des Servers darf nur lesen (E15). Lösung ohne Schreibrechte: Die Regel in der `CLAUDE.md` des Team-Repos (`docs/team-repo-claude-md.md`, heute `agent/src/rules.ts`, ADR 0006) lässt den Agenten die Zusammenfassung selbst in die PR-Beschreibung schreiben.
- **Kontext einspielen** (`additionalContext` bei `SessionStart`/`PreToolUse`): Das ist Phase 2 (A5, K2). Der Hook ist dafür vorbereitet, spielt aber noch nichts ein.
- **Pause** (`/api/sessions/:id/control`): Der Endpunkt existiert und kann nur einschränken. Der Hook fragt ihn in Phase 1 noch nicht ab (Phase 3, E9).

## Geprüft

- 99 automatische Tests: Sequenzen, Cursor, Duplikate, Outbox mit Relay-Ausfall, Fehler-Schwellen, Hook-Mapping und Allowlist, Installation, GitHub, Login, CSRF und Dashboard-Logik.
- Ein echter Lauf mit Claude Code 2.1.346, Connector und lokalem Relay. Die Sitzung wurde mit Issue #42 (aus dem Branch) erkannt. Das fehlgeschlagene `Edit` kam über den Transkript-Scan. Der Stop-Hook hat die Zusammenfassung erzwungen. Im Relay standen keine absoluten Pfade, und die Outbox war leer.
- Ein Screenshot des Dashboards mit Demodaten in Firefox (headless). Dabei fiel ein Fehler auf: Mehrere Fehler in einem Paket lösten keine Warnung aus. Er ist behoben und hat einen Test.
- Latenz lokal: Hook ca. 15–20 ms, Relay → Dashboard-WebSocket p50 3 ms. Die Netzlaufzeit zum VPS ist noch nicht gemessen.
