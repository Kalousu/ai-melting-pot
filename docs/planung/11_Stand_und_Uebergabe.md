# 11 – Stand und Übergabe

Gemeinsamer Stand, der sich selten ändert: Phase, Rollen, Entscheidungen, nächste Issues, Stolpersteine.
Nur über einen eigenen kleinen PR ändern, der sonst nichts ändert (Branch `19-stand-<jjjjmmtt>`, „Refs #19“). Wer gerade was macht, steht im Dashboard; der Stand
eines Issues steht in seinem Draft-PR (Regeln: `CLAUDE.md`, Abschnitt „Handover“).

**Stand:** 20.12.2026

## Wo wir stehen

- Phase 0 erledigt. Spike 2 erledigt (ADR 0001). Spike 1 offen, erst für Phase 3.
- Phase 1, Schritte 1–7 gebaut; `bun test` grün, `bun run typecheck` sauber. Details der Umsetzung: ADR 0002 (D1–D18).
- CI prüft jeden PR (Tests, Typecheck, Guard für Secrets und persönliche Daten, PR-Regeln). `main` ist per Ruleset geschützt:
  nur über PR, beide Checks Pflicht, nur Squash-Merge, kein Force-Push (#17, #20). Branches müssen nicht aktuell mit `main` sein (#23).
- Relay läuft unter https://dashboard.kalousu.de. Betrieb und Updates: nur Kevin (README „Server betreiben“).
- Mit echtem Claude Code gegen das Live-Relay geprüft: Agent erscheint in unter 2 s, Zusammenfassung pro Lauf,
  3× derselbe Fehler löst eine Warnung aus, Outbox liefert nach Ausfall vollständig.
- Fehlererkennung mit Claude Code 2.1.351 geprüft (#3): Fehler im Subagenten fehlten, Stop-Hook nach `/compact` falsch; beides behoben (#29, ADR 0002, Nachtrag D4).
- Dashboard-Fehler #10–#15 und neues Design (#9) sind live; Connector-Fixes #3, #7, #8 gemergt, bei Kevin neu installiert und geprüft (20.12.2026).
- Noch nicht geprüft: 80 % automatische Issue-Zuordnung, Messung und Befragung. Das geht nur im Probelauf.

## Personen und Rollen

| Person | GitHub | Rolle |
| --- | --- | --- |
| Kevin | Kalousu | Entscheidungen (ADRs), Server mit Root-Zugang, Personen anlegen, Ruleset, Review von CI-Änderungen; Phase-1-Issues (seit 17.12.2026) |
| Katrin | KSeeberg | Hat #6 und #5 begonnen (bis 14.12.2026); Issues seit 17.12. bei Kevin |

Team-Repo ist vorerst dieses Repo (`ai-melting-pot`).

## Nächste Schritte: Phase 1 abschließen

| Issue | Inhalt | Zuständig | Hinweis |
| --- | --- | --- | --- |
| #6 | Rechner mit dem Dashboard verbinden | Kevin | Zuerst, angeheftet. Eingerichtet unter Windows 11; offen: senden die Hooks dort Events? Vorher `git pull` und `install` neu (#8) |
| #2 | Agenten-Regeln ins Team-Repo | Kevin | PR #27 bereit; Branch-Regel griff im Test nur 1 von 2 Mal, Kevin entscheidet |
| #4 | Connector als feste Version | Kevin | ADR 0003 als Vorschlag in PR #27; gebaut wird nach Kevins Entscheidung |
| #5 | Dashboard-Design | Kevin | Design aus PR #9 ist live; offen sind Kevins Entscheidungen (unten) |

Danach: Probelauf mit 2–3 Personen → alle 8 im Messzeitraum → Auswertung. **Phase 2 erst danach.**

## Offen bei Kevin

- Zustimmung aller 8 zur Messung; Katrins Zustimmung zu E7.
- Endgültiges Team-Repo festlegen.
- Zeitbudget für den Probelauf.
- Entscheidet Katrin bei ADRs mit? Bis dahin entscheidet Kevin.
- #5: Gehören Einstiegsseite vor dem Login, Issue-Ansicht und Agent-Detail zu #5 oder in eigene Issues? Schriften selbst ausliefern oder Systemschriften?
- ADR 0003 (#4): Variante, Tag-Schema, Connector-Version im Dashboard.
- #2: Branch-Regel für Agenten schärfen, eigenes Issue oder im Probelauf beobachten?

## Bekannte Stolpersteine (geprüft mit Claude Code 2.1.346 bzw. 2.1.351)

- Neue Hooks in den Benutzer-Einstellungen wirken sofort, ein neu registrierter MCP-Server erst in **neuen** Sitzungen.
- Hooks und MCP-Server laufen mit dem Code, der im eigenen Klon gerade ausgecheckt ist, auch auf Feature-Branches (bis ADR 0003 umgesetzt ist).
- MCP-Werkzeuge werden verzögert geladen; der Agent sucht sie zuerst per ToolSearch.
- `publish_summary` gibt es nur in Repos, die bei `install` eingetragen wurden (ADR 0002, D18).
- `main` nimmt keine direkten Pushes an. Offene PRs müssen nach einem Merge nicht aktualisiert werden; Merge Queue gibt es erst, wenn das Repo einer Organisation gehört. Schlägt die CI nach einem Merge auf `main` fehl, zuerst reparieren.
- Guard vor jedem Commit einmal pro Klon einschalten: `git config core.hooksPath .githooks`.
- Bun liegt in `~/.bun/bin`; falls `bun` fehlt: `export PATH="$HOME/.bun/bin:$PATH"`.
- Connector bisher nur unter Linux voll geprüft; unter Windows offen (#6).
- Connector-Befehle laufen als `bun <pfad-zum-klon>/agent/src/cli.ts <befehl>`; `amp` gibt es nur als eigenen Alias. `install` allein ist ein Linux-Systembefehl („missing file operand“).
- Nach einem Connector-Update: `git pull` im Klon; zeigt `status` „hooks: incomplete“, `install` neu ausführen (fragt den Token neu ab).
- Token nie in einen Chat kopieren; bei Versehen im Dashboard „Token ersetzen“.

## Übergaben

- 12.12.2026, Kevin → Katrin: Issues #2–#6 angelegt und zugewiesen; Katrin auf dem Relay als Person angelegt.
- 12.12.2026, Kevin hört für heute auf. Katrin arbeitet #6 → #2 → #3 → #4 → #5 ab; danach testen beide das Tool gemeinsam (Vorstufe zum Probelauf).
- 14.12.2026, Katrin (von Kevin am 17.12. nachgetragen): #6 unter Windows eingerichtet, dabei #7 und #8 gemeldet; Design-Mockup für #5 als Draft-PR #9. #2–#4 noch nicht begonnen.
- 17.12.2026, Katrin → Kevin: Kevin übernimmt alle offenen Phase-1-Issues; Dashboard-Fehler als #10–#15 angelegt.
- 20.12.2026, Claude (autonom) → Kevin: PRs #28 (#11–#15) und #29 (#3, #7, #8) von Kevin gemergt, `amp-update` und `install` neu, verdeckte Token-Eingabe geprüft. PR #27 (#2, ADR 0003) wartet auf Kevins Entscheidungen.
