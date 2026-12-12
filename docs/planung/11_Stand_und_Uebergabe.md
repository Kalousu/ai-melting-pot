# 11 – Stand und Übergabe

Gemeinsamer Stand, der sich selten ändert: Phase, Rollen, Entscheidungen, nächste Issues, Stolpersteine.
Nur auf `main` ändern, in kleinen eigenen Commits. Wer gerade was macht, steht im Dashboard; der Stand
eines Issues steht in seinem Draft-PR (Regeln: `CLAUDE.md`, Abschnitt „Handover“).

**Stand:** 12.12.2026

## Wo wir stehen

- Phase 0 erledigt. Spike 2 erledigt (ADR 0001). Spike 1 offen, erst für Phase 3.
- Phase 1, Schritte 1–7 gebaut; `bun test` grün, `bun run typecheck` sauber. Details der Umsetzung: ADR 0002 (D1–D18).
- Relay läuft unter https://dashboard.kalousu.de. Betrieb und Updates: nur Kevin (README „Server betreiben“).
- Mit echtem Claude Code gegen das Live-Relay geprüft: Agent erscheint in unter 2 s, Zusammenfassung pro Lauf,
  3× derselbe Fehler löst eine Warnung aus, Outbox liefert nach Ausfall vollständig.
- Noch nicht geprüft: 80 % automatische Issue-Zuordnung, Messung und Befragung. Das geht nur im Probelauf.

## Personen und Rollen

| Person | GitHub | Rolle |
| --- | --- | --- |
| Kevin | Kalousu | Entscheidungen (ADRs), Server mit Root-Zugang, Personen anlegen, CI/CD |
| Katrin | KSeeberg | Phase-1-Issues #2–#6 (seit 12.12.2026) |

Team-Repo ist vorerst dieses Repo (`ai-melting-pot`).

## Nächste Schritte: Phase 1 abschließen

| Issue | Inhalt | Zuständig | Hinweis |
| --- | --- | --- | --- |
| #6 | Rechner mit dem Dashboard verbinden | Katrin | Zuerst, angeheftet |
| #2 | Agenten-Regeln ins Team-Repo | Katrin | |
| #3 | Transkript-Fehlererkennung prüfen (D4) + Stop-Hook-Fehler nach `/compact` | Katrin | Bedingung vor dem Probelauf |
| #4 | Connector als feste Version | Katrin | Zuerst ADR 0003 schreiben, Kevin entscheidet |
| #5 | Dashboard-Design | Katrin | Live erst nach `amp-update` durch Kevin |

Danach: Probelauf mit 2–3 Personen → alle 8 im Messzeitraum → Auswertung. **Phase 2 erst danach.**

## Offen bei Kevin

- Zustimmung aller 8 zur Messung; Katrins Zustimmung zu E7.
- Endgültiges Team-Repo festlegen.
- Zeitbudget für den Probelauf.
- CI mit GitHub Actions und Branch Protection auf `main` (baut Kevin selbst).
- Entscheidet Katrin bei ADRs mit? Bis dahin entscheidet Kevin.

## Bekannte Stolpersteine (geprüft, Claude Code 2.1.346)

- Neue Hooks in den Benutzer-Einstellungen wirken sofort, ein neu registrierter MCP-Server erst in **neuen** Sitzungen.
- Nach `/compact` verlangt der Stop-Hook `publish_summary` auch in Sitzungen ohne geladenen MCP-Server (#3).
- MCP-Werkzeuge werden verzögert geladen; der Agent sucht sie zuerst per ToolSearch.
- `publish_summary` gibt es nur in Repos, die bei `install` eingetragen wurden (ADR 0002, D18).
- Bun liegt in `~/.bun/bin`; falls `bun` fehlt: `export PATH="$HOME/.bun/bin:$PATH"`.

## Übergaben

- 12.12.2026, Kevin → Katrin: Issues #2–#6 angelegt und zugewiesen; Katrin auf dem Relay als Person angelegt.
- 12.12.2026, Kevin hört für heute auf. Katrin arbeitet #6 → #2 → #3 → #4 → #5 ab; danach testen beide das Tool gemeinsam (Vorstufe zum Probelauf).
