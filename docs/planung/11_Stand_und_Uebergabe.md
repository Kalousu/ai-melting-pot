# 11 – Stand und Übergabe

Gemeinsamer Stand, der sich selten ändert: Phase, Rollen, Entscheidungen, nächste Issues, Stolpersteine.
Nur über einen eigenen kleinen PR ändern, der sonst nichts ändert (Branch `19-stand-<jjjjmmtt>`, „Refs #19“). Wer gerade was macht, steht im Dashboard; der Stand
eines Issues steht in seinem Draft-PR (Regeln: `CLAUDE.md`, Abschnitt „Handover“).

**Stand:** 24.12.2026

## Wo wir stehen

- **Phase 2 (Koordination) läuft seit 24.12.2026.** Der Probelauf mit Messung ist ans Ende von Phase 2 verschoben (Kevin, #45).
- **Warnen statt sperren** (ADR 0004): Agenten bekommen einen Hinweis, wenn eine Datei auch auf einem anderen offenen Branch geändert wurde. Claims und Lease entfallen.
- `publish_decision` ist auf `main` (#46): Agenten melden Entscheidungen mit Begründung, das Dashboard zeigt sie. Bei den Personen wirkt es erst mit der nächsten Connector-Version, im Dashboard nach `amp-update`.
- Phase 0 erledigt. Spike 2 erledigt (ADR 0001). Spike 1 offen, erst für Phase 3.
- Phase 1, Schritte 1–7 gebaut; `bun test` grün, `bun run typecheck` sauber. Details der Umsetzung: ADR 0002 (D1–D18).
- CI prüft jeden PR (Tests, Typecheck, Guard für Secrets und persönliche Daten, PR-Regeln). `main` ist per Ruleset geschützt:
  nur über PR, beide Checks Pflicht, nur Squash-Merge, kein Force-Push (#17, #20). Branches müssen nicht aktuell mit `main` sein (#23).
- Relay läuft unter https://dashboard.kalousu.de. Betrieb und Updates: nur Kevin (README „Server betreiben“).
- Mit echtem Claude Code gegen das Live-Relay geprüft: Agent erscheint in unter 2 s, Zusammenfassung pro Lauf,
  3× derselbe Fehler löst eine Warnung aus, Outbox liefert nach Ausfall vollständig.
- Fehlererkennung mit Claude Code 2.1.351 geprüft (#3): Fehler im Subagenten fehlten, Stop-Hook nach `/compact` falsch; beides behoben (#29, ADR 0002, Nachtrag D4).
- Dashboard-Fehler #10–#15 sind live; Connector-Fixes #3, #7, #8 gemergt, bei Kevin neu installiert und geprüft (20.12.2026). Neues Design (#5) ist live, Issue-Ansicht und Agent-Detail (#33) sind gemergt (PRs #35–#37).
- Agenten-Regeln im Team-Repo (#2, `CLAUDE.md` „Team dashboard“). Connector als feste Version (#4, ADR 0003): aktuelle Version `connector-v0.1.2` (Windows-Fixes PR #38, Zusammenfassung auch nach reinen PowerShell-Läufen PR #42). Unter Windows 11 geprüft (#6).
- Noch nicht geprüft: 80 % automatische Issue-Zuordnung, Messung und Befragung. Das geht nur im Probelauf.

## Personen und Rollen

| Person | GitHub | Rolle |
| --- | --- | --- |
| Kevin | Kalousu | Projektleitung, gleichberechtigt mit Katrin; betreibt den Server (Root-Zugang, Personen anlegen) |
| Katrin | KSeeberg | Projektleitung, gleichberechtigt mit Kevin |

Beide entscheiden jeweils auch allein: ADRs, Phasenstart, Abhängigkeiten, CI, Connector-Versionen (#39, 23.12.2026).

Team-Repo ist vorerst dieses Repo (`ai-melting-pot`).

## Nächste Schritte: Phase 2

| Issue | Inhalt | Hinweis |
| --- | --- | --- |
| #47 | Kontext für Agenten: eigenes Issue, Entscheidungen anderer | Als Nächstes. Das Repo ist öffentlich: Text von Fremden darf nie in den Kontext eines Agenten |
| #48 | Hinweis, wenn mehrere dieselbe Datei ändern | Braucht den Weg für Kontext aus #47 |
| #49 | Fragen ans Team und Stand abrufen (`ask`, `get_state`) | Danach eine Connector-Version für die ganze Phase 2 und die Regel für `publish_decision` in `CLAUDE.md` |

Danach: Probelauf mit 2–3 Personen → alle 8 im Messzeitraum → Auswertung. **Phase 3 erst danach.**

Im Probelauf beobachten: Legen Agenten den Issue-Branch an (#2, Regel nach Test 1 von 2 geschärft; Branch pro Sitzung im Dashboard)? Bremsen die Hooks spürbar? Von Katrins Rechner dauert eine Anfrage an den Server 300–370 ms, das Limit pro Hook ist 300 ms (#6).

## Offen (Kevin oder Katrin)

- Zustimmung aller 8 zur Messung; Katrins Zustimmung zu E7.
- Endgültiges Team-Repo festlegen.
- Zeitbudget für den Probelauf.

## Bekannte Stolpersteine (geprüft mit Claude Code 2.1.346 bis 2.1.358)

- Neue Hooks in den Benutzer-Einstellungen wirken sofort, ein neu registrierter MCP-Server erst in **neuen** Sitzungen.
- Hooks und MCP-Server laufen aus einer festen Version (`~/.local/share/amp/<version>/amp.js`, ADR 0003). Wer noch von vor `connector-v0.1.0` installiert hat, läuft mit dem Code des gerade ausgecheckten Branches; `amp status` meldet dann „run from your clone“ → einmal `bun <klon>/agent/src/cli.ts install`.
- MCP-Werkzeuge werden verzögert geladen; der Agent sucht sie zuerst per ToolSearch und kennt ihre Beschreibung vorher nicht. Ein neues Werkzeug braucht deshalb eine Regel in `CLAUDE.md` oder einen Hinweis aus einem Hook (#46).
- `publish_summary` gibt es nur in Repos, die bei `install` eingetragen wurden (ADR 0002, D18).
- `main` nimmt keine direkten Pushes an. Offene PRs müssen nach einem Merge nicht aktualisiert werden; Merge Queue gibt es erst, wenn das Repo einer Organisation gehört. Schlägt die CI nach einem Merge auf `main` fehl, zuerst reparieren.
- Guard vor jedem Commit einmal pro Klon einschalten: `git config core.hooksPath .githooks`.
- Bun liegt in `~/.bun/bin`; falls `bun` fehlt: `export PATH="$HOME/.bun/bin:$PATH"`.
- Unter Windows mindestens `connector-v0.1.1` verwenden: 0.1.0 lässt sich dort nicht installieren und entfernt den Benutzernamen nicht zuverlässig (#6).
- Den Befehl `amp` legt `install` in `~/.local/bin` an (muss im PATH sein). `install` ohne `amp` davor ist ein Linux-Systembefehl („missing file operand“).
- Aktualisieren nur über einen neuen Tag `connector-v<x.y.z>`: `git pull` im Klon, dann `amp install` (Token und Repos bleiben). Ein Merge allein ändert den laufenden Connector nicht.
- Token nie in einen Chat kopieren; bei Versehen im Dashboard „Token ersetzen“.

## Übergaben

- 12.12.2026, Kevin → Katrin: Issues #2–#6 angelegt und zugewiesen; Katrin auf dem Relay als Person angelegt.
- 12.12.2026, Kevin hört für heute auf. Katrin arbeitet #6 → #2 → #3 → #4 → #5 ab; danach testen beide das Tool gemeinsam (Vorstufe zum Probelauf).
- 14.12.2026, Katrin (von Kevin am 17.12. nachgetragen): #6 unter Windows eingerichtet, dabei #7 und #8 gemeldet; Design-Mockup für #5 als Draft-PR #9. #2–#4 noch nicht begonnen.
- 17.12.2026, Katrin → Kevin: Kevin übernimmt alle offenen Phase-1-Issues; Dashboard-Fehler als #10–#15 angelegt.
- 20.12.2026, Claude (autonom) → Kevin: PRs #28 (#11–#15) und #29 (#3, #7, #8) von Kevin gemergt, `amp-update` und `install` neu, verdeckte Token-Eingabe geprüft. Danach #27 (#2) und #31 (#4, ADR 0003 angenommen) gemergt, Tag `connector-v0.1.0` gesetzt.
- 23.12.2026, Katrin: Windows-Fehler des Connectors behoben (PR #38), Tag `connector-v0.1.1` gesetzt, Rechner verbunden und Checkliste #6 abgeschlossen. Regeln für gemeinsame Entscheidungen: #39. PowerShell-Regel (ADR 0002, Nachtrag D2) mit `connector-v0.1.2` veröffentlicht.
- 24.12.2026, Kevin mit Claude: Probelauf verschoben, Phase 2 gestartet (#45, PR #50), Issues #46–#49 angelegt, #46 gemergt (PR #51). Kein neuer Connector-Tag.
