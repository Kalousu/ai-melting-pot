# ADR 0001 – Spike 2: Hooks im Alltag und Bun-Funktionen

- **Status:** Angenommen – V1 bis V6 von Kevin am 12.12.2026 angenommen und in 04/06 eingetragen
- **Datum:** 12.12.2026
- **Phase:** 1, Schritt 1
- **Betrifft:** E2, E4, E10, E13, E14; Anforderungen 6, A1, A2, NFR „Hooks bremsen nicht“, „keine verlorenen Ereignisse“
- **Umgebung:** Claude Code 2.1.346, Bun 1.4.5, Linux, Modell Sonnet, Läufe mit `claude -p` in einem Wegwerf-Git-Repo (Branch `42-login-page`)
- **Code:** `spikes/02-hooks/` (Wegwerf-Code, siehe README dort)
- **Doku:** https://code.claude.com/docs/en/hooks (gelesen am 11.12.2026)

## Kurzfassung

Alle Kernannahmen aus `04_Architektur.md` halten. Zwei Punkte sind besser als geplant (Kontext direkt bei `SessionStart`, Hook-Latenz ca. 15–20 ms). Drei Lücken sind neu: Fehlgeschlagene `Edit`-Aufrufe und abgelehnte Berechtigungen erreichen keinen Hook, `PostToolUse` enthält volle Werkzeug-Ausgaben, und `seq` mit `AUTOINCREMENT` bekommt bei Duplikaten Lücken.

## Ergebnisse

Legende: **F** = geprüfter Fakt (selbst beobachtet), **D** = laut Doku, nicht selbst geprüft, **E** = eigene Einschätzung.

### T1 – Kann `SessionStart` Kontext einspielen? → Ja

- **F:** `hookSpecificOutput.additionalContext` aus `SessionStart` kommt bei Claude an, bei `source = startup` und `resume`. 2/2 Läufe nannten den Canary. Ein Kontrolllauf ohne Hook kannte ihn nicht.
- **F:** Bei `resume` sieht Claude **beide** Einspielungen (alte und neue). Kontext sammelt sich über Resumes an.
- **D:** Weitere Quellen `clear`, `compact` und `fork` wurden nicht getestet.
- **E:** Der Issue-Kontext (A5) kann direkt bei `SessionStart` kommen statt erst beim ersten `PreToolUse`. Bei `resume` nur ein Delta einspielen, sonst wächst der Kontext.

### T2 – Kommt `additionalContext` aus `PreToolUse` vor der nächsten Aktion an? → Ja

- **F:** Der Kontext wird beim 1. Bash-Aufruf eingespielt, und Claude nennt die Build-Nummer **vor** dem 2. Werkzeugaufruf. Das klappte in 3/3 Läufen.
- **F:** In `stream-json` erscheint der Kontext nicht im `tool_result`, wirkt aber (Systemhinweis).
- **E:** Hook-Pull (E4) funktioniert wie geplant.

### T3 – Wie stark bremst ein Hook? → Kaum

Messung mit `bench.ts`, 50 Läufe, Prozessstart inklusive, lokaler Relay:

| Variante | p50 | p95 |
| --- | --- | --- |
| `/bin/true` (Prozess-Grundlast) | 1,0 ms | 1,9 ms |
| `bun -e ''` | 2,4 ms | 4,0 ms |
| Hook, nur Log-Datei | 19,9 ms | 23,1 ms |
| Hook, POST an lokalen Relay | 14,8 ms | 21,2 ms |
| Hook, Relay aus → Outbox (Timeout greift nicht, Verbindung sofort abgelehnt) | 13,6 ms | 19,9 ms |

- **F:** Im echten Lauf misst der Hook selbst (ohne Prozessstart) 1–3 ms.
- **F:** 50/50 Events kamen beim Relay an. Bei abgeschaltetem Relay landeten 50/50 in der Outbox.
- **Nicht geprüft:** ein entfernter Relay (Netzlaufzeit plus TLS kommen pro Aufruf dazu). Auch ein Relay, das hängt statt die Verbindung abzulehnen, ist offen; dann greift das Timeout (300 ms im Spike).
- **E:** Ein Bun-Hook ist schnell genug; Rust ist nicht nötig. Die Netzlaufzeit ist das eigentliche Risiko → V1.

### T4 – Hält der `Stop`-Hook den Agenten für die Zusammenfassung an (E14)? → Ja, zuverlässig

- **F:** `{"decision":"block","reason":"…publish_summary…"}` → In 5/5 Läufen rief der Agent `publish_summary` auf und hörte dann auf. Der Auftrag selbst erwähnte keine Zusammenfassung.
- **F:** Das Eingabefeld `stop_hook_active` gibt es. Es ist beim zweiten Stop `true`, damit funktioniert der Schutz vor Endlosschleifen. Laut **D** gibt es zusätzlich eine harte Grenze von 8 Fortsetzungen.
- **F:** Ein Lauf dauerte insgesamt ca. 6–7 s. Der Zusatzaufwand sind 2 Werkzeugaufrufe, weil MCP-Werkzeuge nachgeladen werden: erst `ToolSearch`, dann `mcp__spike__publish_summary`.
- **E:** E14 ist bestätigt. Statt Exit-Code 2 die JSON-Variante `decision: block` nutzen (klarer, Begründung Pflicht).

### T5 – Liefert `PostToolUseFailure` brauchbare Fehlertexte? → Teilweise

- **F:** Bei Bash steht in `error` `"Exit code N\n<stderr>"`, z. B. `Exit code 2\nls: cannot access './no-such-dir': …`. Bei `Read` steht dort eine Klartext-Meldung inklusive `cwd`. Dazu kommen `is_interrupt`, `duration_ms` und `tool_input`.
- **F (Lücke 1):** Ein fehlgeschlagener `Edit` („String to replace not found“) erzeugt **weder `PreToolUse` noch `PostToolUseFailure`**. Er steht nur im Transkript als `tool_use_error`. Gerade dieser Fehler ist typisch für festhängende Agenten.
- **F (Lücke 2):** Abgelehnte Berechtigungen (im `-p`-Modus) erzeugen `PreToolUse`, aber weder `PostToolUseFailure` noch `PermissionDenied`.
- **Nicht geprüft:** `is_interrupt = true` (braucht einen interaktiven Abbruch) und das Verhalten im interaktiven Modus.
- **E:** Für „derselbe Fehler 3×“ reicht der Fehlertext erst nach einer Normalisierung (Pfade, Zahlen, Zeilennummern entfernen, kürzen). Die Lücken → V3.

### T6 – Weitere Felder

- **F:** `UserPromptSubmit.prompt` enthält den vollen Prompt-Text. Die Regex extrahiert `#42` und `#7` und ignoriert `#fff` und `C#`. Gesendet wird nur die Nummer (geplant).
- **F:** Bei Subagenten haben `SubagentStart`/`SubagentStop` und alle Werkzeug-Hooks innerhalb des Subagenten `agent_id` und `agent_type`. Die `session_id` ist dieselbe wie beim Hauptagenten. Der Vorschlag aus 07 (Meldung unter der Identität des Hauptagenten, mit `agent_id`) ist damit umsetzbar.
- **F:** Der Branch kommt in keinem Hook-Input vor. `git -C <cwd> branch --show-current` braucht < 10 ms.
- **F:** `SessionEnd.reason` ist im `-p`-Modus `other`.
- **F (Datenschutz):** `PostToolUse` enthält `tool_response`, also die volle Ausgabe, bei `Read` den Datei-Inhalt. `Stop` enthält `last_assistant_message`.
- **F:** Eingabefelder je Ereignis (beobachtet):
  - `SessionStart`: `session_id`, `cwd`, `source`, `transcript_path`, `context_tokens`, `seconds_since_last_response`, …
  - `PreToolUse`: `tool_name`, `tool_input`, `tool_use_id`, `agent_id`, `agent_type`, `mcp_server`, `model`, `permission_mode`, `prompt_id`, …
  - `PostToolUse`: wie `PreToolUse` + `tool_response`, `duration_ms`
  - `PostToolUseFailure`: `error`, `is_interrupt`, `duration_ms`, `tool_input`, …
  - `Stop`: `stop_hook_active`, `last_assistant_message`, `background_tasks`, `model`, …
  - `SessionEnd`: `reason`

### Bun-Funktionen (E10) → bestätigt

`bun test spikes/02-hooks` ist grün (3 Tests):
- **F:** `Bun.serve` mit HTTP und WebSocket inklusive Pub/Sub-Broadcast funktioniert.
- **F:** `bun:sqlite` funktioniert mit WAL, Transaktionen, `INSERT OR IGNORE` zum Verwerfen von Duplikaten und Cursor-Abfragen.
- **F (Fallstrick):** Mit `INTEGER PRIMARY KEY AUTOINCREMENT` **verbraucht ein verworfenes Duplikat eine Nummer**; `seq` hat dann Lücken (1, 2, 4). Mit einfachem `INTEGER PRIMARY KEY` (rowid) gibt es keine Lücke. → V5
- **F:** `Bun.build` bündelt React 19 ohne Vite. Mit Produktions-`define` ist das Bundle 207 KiB groß (unkomprimiert, minifiziert).
- **F:** `bun test` funktioniert.

## Vorschläge (angenommen am 12.12.2026)

| Nr. | Vorschlag | Begründung | Ändert |
| --- | --- | --- | --- |
| V1 | Melde-Hooks (`PostToolUse`, `PostToolUseFailure`, `SessionEnd`) senden immer in die lokale Outbox und schicken nur mit kurzem Timeout (ca. 300 ms) ab; alternativ `async: true`. `PreToolUse` wartet nur, wenn eine Antwort gebraucht wird (Pause, Claim, Kontext). | Netzlaufzeit zum öffentlichen Relay ist das eigentliche Bremsrisiko | Präzisiert E2, nichts entschieden |
| V2 | Issue-Kontext und Lagebild bei `SessionStart` einspielen; bei `resume` nur ein Delta | T1: funktioniert; in 04 war „sonst beim ersten `PreToolUse`“ offen | Präzisiert 04, Hook-Tabelle |
| V3 | Fehler-Schwellen nicht nur aus `PostToolUseFailure` bilden: zusätzlich gedrosselt das Transkript (`transcript_path`) lokal nach `tool_use_error` durchsuchen, z. B. im `Stop`- oder nächsten `PreToolUse`-Hook. Es werden nur normalisierter Fehlertyp und Werkzeugname gesendet. | T5: `Edit`-Fehler und Ablehnungen sind sonst unsichtbar | Ergänzt Anforderung 6; vorher kleinen Folge-Spike machen |
| V4 | Connector arbeitet mit einer **Allowlist** von Feldern: `tool_response`, `prompt`, `last_assistant_message` und Datei-Inhalte in `tool_input` (`Write.content`, `Edit.old_string/new_string`) werden nie gesendet | T6: Diese Felder kommen im Hook-Input an | Setzt die Sicherheitsregel technisch um |
| V5 | Tabelle `events` mit `seq INTEGER PRIMARY KEY` ohne `AUTOINCREMENT`; Cursor behandeln `seq` dennoch nur als „steigend“, nicht als „lückenlos“ | T3/Bun: Lücken durch Duplikate | Datenmodell |
| V6 | Stop-Hook nutzt `decision: block` (JSON) statt Exit-Code 2 und prüft `stop_hook_active` | T4 | Präzisiert E14 |

## Nachtrag zu V1 (12.12.2026, von Kevin angenommen: Option A)

**Befund beim ersten VPS-Deployment** (Laptop → `dashboard.kalousu.de`, Hetzner, TLS über Caddy): Jeder Hook ist ein neuer Prozess und baut eine neue TLS-Verbindung auf, ca. 140–180 ms, Ausreißer über 600 ms. Mit 300 ms Budget blieb ein Teil der Ereignisse in der Outbox und kam erst beim nächsten Werkzeugaufruf an: 4 von 9 Ereignissen mit 1,8–9,2 s Verzögerung. Damit war „unter 2 Sekunden“ nicht zuverlässig erfüllt. Verloren ging nichts.

| Option | Bewertung |
| --- | --- |
| **A: Nachsenden im Hintergrund** (gewählt) | Bleibt nach dem Budget etwas in der Outbox, startet der Hook einen abgelösten Prozess `cli.ts flush --background`. Eine Lock-Datei (`outbox/.flush.lock`, gilt nach 30 s ohne Aktualisierung als verwaist) sorgt dafür, dass nur einer läuft. Er versucht es mit wachsenden Pausen bis zu 60 s und überlässt den Rest dem nächsten Hook. Der Agent wird nicht gebremst. |
| B: Budget ~800 ms | Bremst jeden Werkzeugaufruf spürbar (NFR „nicht spürbar bremsen“) |
| C: `async: true` | Stop-Hook muss synchron bleiben; parallele Hooks würden um den lokalen Zustand konkurrieren |

**Geprüft:**
- Tests: Wiederholen bis der Relay zurück ist, nur ein Flusher zugleich, ein verwaister Lock wird übernommen, ein abgelöster Prozess liefert aus.
- Echter Lauf mit Claude Code 2.1.346 und erzwungenem Budget 0 (`AMP_FLUSH_BUDGET_MS=0`, nur zur Diagnose): alle 12 Ereignisse kamen über den Hintergrundprozess nach 140–350 ms an, auch `session.ended` nach Ende der Sitzung. Claude Code beendet den abgelösten Prozess also nicht.

## Offen / nicht geprüft

- Ein hängender Relay (Latenz zum entfernten Relay: siehe Nachtrag zu V1).
- Das interaktive Verhalten: `is_interrupt`, Abbruch, `PermissionRequest` (gehört zu Spike 1), `SessionEnd.reason` bei normalem Beenden.
- `async: true` im echten Lauf (laut Doku vorhanden, nicht ausprobiert).
- `SessionStart` mit `clear`, `compact`, `fork`.
- Ob ein Hook-Prozess ohne Bun startet, wenn Bun nicht im `PATH` ist. `install` muss den absoluten Bun-Pfad eintragen, wie `setup.ts` es tut.
- `docs/planung/11_Prototyp_Hook-Test.md`, in 05 als Ausgangspunkt genannt, existiert nicht.
