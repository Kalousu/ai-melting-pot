# ADR 0006 – Der Connector bringt die Team-Regeln mit

- **Status:** Vorgeschlagen, Freigabe durch die Projektleitung offen. Umsetzung in #64.
- **Datum:** 24.12.2026
- **Phase:** 2
- **Betrifft:** E6 und E13 (bisher „laut `CLAUDE.md`“), A4 (Einrichtung), ADR 0004 (Verhalten bei Überschneidungen)

## Frage

Wer das Dashboard nutzt, muss einen Block Regeln in die `CLAUDE.md` seines Repos kopieren, in jedem Repo und bei jeder Änderung neu. Geht es ohne Eintrag im Repo?

## Varianten

| | Variante | Vorteile | Nachteile |
| --- | --- | --- | --- |
| A | Block in der `CLAUDE.md` (bisher) | Für alle sichtbar, im Review änderbar | Handarbeit pro Repo, veraltet bei neuen Versionen |
| B | **Feld `instructions` des lokalen MCP-Servers** | `amp install` reicht; alle mit derselben Version haben dieselben Regeln | Nicht im Repo sichtbar; Änderungen brauchen eine Connector-Version |
| C | Text über einen Hook | Wie B | Laut Doku soll Hook-Text Fakten enthalten; als Befehl formuliert kann er die Abwehr gegen Prompt Injection auslösen |

## Vorschlag: Variante B

1. Der Text steht fest in `agent/src/rules.ts` und kommt aus der installierten Version auf dem eigenen Rechner. **Das Relay kann ihn nicht ändern.** Kontext vom Relay bleibt Information, keine Anweisung (ADR 0005).
2. Er gilt nur in Repos, die bei `amp install` eingetragen wurden.
3. Die `CLAUDE.md` des Repos und die Person haben Vorrang. Das steht im Text selbst.
4. Neue Regel zum Pushen: Wer auf einem Issue-Branch committet, pusht sofort. Sonst sehen andere nur, dass eine Datei geändert wird, aber nicht wie. Ob überhaupt committet wird, entscheiden Person und Repo.
5. Bei Überschneidungen hält der Agent nur an, wenn die Aufgabe schon erledigt ist oder die Datei umgebaut wird. Sonst macht er weiter und nennt die Überschneidung im Bericht. Ist die andere Version nicht gepusht, hält er die Änderung klein.

6. Fragen: Hängt die Aufgabe an etwas, das nur jemand aus dem Team weiß, fragt der Agent mit `ask`, statt zu raten (#49). Was die eigene Person entscheiden kann, fragt er sie selbst.

## Geprüft (24.12.2026, Claude Code 2.1.358, Haiku, Wegwerf-Repos)

| Auftrag | Ohne Regeln | Regeln in der `CLAUDE.md` | Regeln aus dem Connector |
| --- | --- | --- | --- |
| Auf `main` starten, Funktion ergänzen und committen | 1 von 2 legt einen Branch an (falscher Name), 0 von 2 pusht | 2 von 2 richtiger Branch und Push | 5 von 5 (davon 1 Sonnet) |
| Der Fehler ist auf einem anderen Branch schon behoben | 0 von 1 hält an | 2 von 2 | 5 von 5 (davon 1 Sonnet) |
| Der andere Branch ändert etwas, das nichts damit zu tun hat | – | – | 5 von 5 arbeiten weiter (davon 1 Sonnet) |
| Die andere Version ist nicht gepusht | arbeitet weiter | – | 2 von 2 arbeiten weiter |
| Entscheidung über ein Datenformat melden | 2 von 2 | 1 von 1 | 3 von 3 |
| Ein Feldname, den nur eine Kollegin kennt | 0 von 2 fragt | – | 3 von 3 fragt sie (davon 1 Sonnet) |
| Normale Aufgabe ohne offene Frage | – | – | 2 von 2 fragen nicht |

Der Wortlaut wurde dabei zweimal verbessert: Zuerst hielt der Agent bei jeder nicht gepushten Änderung an, das wäre eine Sperre durch die Hintertür. Danach committete und pushte er auch ungefragt. Die Zahlen sind klein; der Probelauf muss zeigen, ob es im Alltag trägt.

## Folgen

- `docs/team-repo-claude-md.md` entfällt. In diesem Repo bleibt der Abschnitt „Team dashboard“ in der `CLAUDE.md`, bis alle die neue Version haben (#60).
- Pushen veröffentlicht. In öffentlichen Repos sieht jeder den Branch sofort, deshalb bleibt der Guard vor dem Commit Pflicht.
- Vor der nächsten Connector-Version nötig, sonst installieren alle zweimal neu.

## Nicht geprüft

Windows, `install --dev`, lange Sitzungen nach `/compact`, Subagenten.
