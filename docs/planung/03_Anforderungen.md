# 03 – Anforderungen

Zielgruppe: ein Team von ca. 8 Personen, ein gemeinsames Repository, teils mit Claude-Code-Agenten.
Schwerpunkt: **Übersicht und Issue-Bezug zuerst**, Koordination zwischen Agenten danach.

Legende Herkunft: 1–13 = ursprüngliches Dashboard-Dokument · K = aus Katrins Findings · A = neu im Architektur-Review.
Legende Phase: siehe `05_Phasenplan.md`.

## Anforderungstabelle

| Nr. | Anforderung | Urteil | Phase | Begründung / Details |
| --- | --- | --- | --- | --- |
| 1 | Projekte in der Seitenleiste | Übernehmen | 1 | In V1 ist ein Projekt ein Repo (Remote-URL); Feld bleibt allgemein für spätere Projektarten |
| 2 | Kennzahlen und Issue-Bezug | Übernehmen, vorgezogen | 1 | Kern bei 8 Personen: wer arbeitet an welchem Issue, was bleibt liegen. Daten aus GitHub (Webhooks + Abfrage) |
| 3 | Live-Ansicht mit Entscheidungen und Protokoll | Übernehmen, ändern | 1–2 | Das *Was* aus Hooks, das *Warum* über das Tool `publish_decision` |
| 4 | Mehrere Personen, gemeinsame Datenbank | Übernehmen | 1 | Relay-Server als einzige Quelle der Wahrheit |
| 5 | „Action required“ | Übernehmen | 3 | Fragen der Agenten (`ask`), wartende Freigaben, Schwellen-Alarme |
| 6 | Fehler-Schwellen | Übernehmen | 1 | Hook `PostToolUseFailure` liefert die Daten. Feste Schwellen, z. B. derselbe Fehler 3× oder 5× in einem Zeitfenster, fehlgeschlagene Zugriffe, ungewöhnlich lange an derselben Stelle |
| 7 | Stopp-Knopf | Ändern | 3 | V1 als **Pause**: Relay setzt Flag, `PreToolUse`-Hook lehnt jede Aktion mit Begründung ab. Harter Stopp braucht einen Supervisor-Prozess (Phase 4) |
| 8 | Chat mit Agent, Rollback, Korrektur | Verschieben | 4 | Chat später per Channel; Rollback bleibt Git |
| 9 | Kontext einspeisen, Agent starten | Teilen | 2 / 4 | Kontext einspeisen in Phase 2 (Hook-Pull); Agenten starten erst mit Supervisor (Phase 4) |
| 10 | Discord-Anbindung, Agenten mit Persönlichkeit | Verschieben | später | Kein Kernnutzen für V1 |
| 11 | Mehrere Anbieter (Codex u. a.) | Ändern | später | V1 nur Claude Code; Feld `provider` im Schema hält es offen |
| 12 | Nachhaken bei fremden Agenten | Übernehmen, ändern | 3 | Mit Rechte-Stufen pro Agent (siehe unten, Entscheidung E7) |
| 13 | Projektarten über Code hinaus (z. B. Research) | Verschieben | später | Schema neutral halten, sonst nichts bauen |
| K1 | Datei-Claims mit Sperre | Ändern | 2 | **Hinweis statt Sperre** (ADR 0004): Wer eine Datei ändern will, die auf einem anderen offenen Branch schon geändert wurde, erfährt es vorher. Bei 8 Personen wertvoller als zu zweit |
| K2 | Live-Kontext für Agenten | Übernehmen | 2 | Per Hook-Pull; Channel-Push erst Phase 4 |
| K3 | Zustellung mit Sequenz und Cursor | Übernehmen, vereinfacht | 1 | Ohne Ping-Check, ohne Sperre bei unbestätigten Events |
| K4 | Entscheidungen explizit melden | Übernehmen | 2 | Tool `publish_decision` im lokalen MCP-Server; Liste im Dashboard, jede Person kann eine Entscheidung zurückziehen; Ablauf nach 30 Tagen (ADR 0005, Nachtrag) |
| K5 | Digest und Schiedsrichter-Agent | Verschieben | 4 | Braucht API-Key (Abo auf Server nicht erlaubt); Schiedsrichter bis dahin = Mensch |
| A1 | Issue-Zuordnung ohne Handarbeit | Neu | 1 | Menschen pflegen Branch-Namen kaum; Zuordnung automatisch (E13) |
| A2 | Zusammenfassung pro Agenten-Lauf | Neu | 1 | Der Agent schreibt sie selbst, bevor er aufhört; Stop-Hook erzwingt es (E14) |
| A3 | Menschen ohne Agenten sichtbar | Neu | 1 | Über Git- und GitHub-Aktivität (E15) |
| A4 | Einrichtung in unter einer Minute, freiwillig, transparent | Neu | 1 | Ohne Akzeptanz aller 8 nutzt das System niemand |
| A5 | Issue-Kontext für Agenten | Neu | 2 | Beim Sitzungsstart: Nummer und Titel des Issues, letzte Zusammenfassung dazu, Entscheidungen anderer, wer woran arbeitet; danach nur Neues. Den Issue-Text holt der Agent selbst von GitHub (ADR 0005). Text nur von Teammitgliedern. Obergrenze ca. 1.000 Tokens pro Notiz; Details per `get_state` auf Abruf |
| A6 | Wenig Rauschen | Neu | 1 | Leitprinzip für Dashboard, Benachrichtigungen und GitHub (siehe unten) |

In Version 1 (Phasen 1–3) enthalten: 1, 2, 3, 4, 5, 6, 7 (als Pause), 9 (Kontext), 12, K1–K4, A1–A6.

## Leitprinzip: wenig Rauschen (A6)

Das Dashboard zeigt **Ausnahmen, nicht jeden Schritt**. Bei 8 Personen mit Agenten entstehen hunderte Ereignisse am Tag; sichtbar wird nur, was jemand wissen oder tun muss.

- **Status lebt im Dashboard, nicht in GitHub.** Agenten schreiben keine Status-Kommentare in Issues; GitHub bekommt nur am Ende eine Zusammenfassung in der PR-Beschreibung.
- **„Neu seit deinem letzten Besuch“** ist die Startansicht, gruppiert nach Issue.
- **Normales einklappen, Ausnahmen oben:** Laufende Arbeit = eine Zeile pro Person; festhängende, blockierte oder auf Freigabe wartende Agenten stehen oben.
- **Zusammenfassen statt aufzählen:** Zehn Änderungen an einer Datei sind ein Ereignis (Debouncing); einzelne Werkzeugaufrufe nur in der Detailansicht.
- **Persönlich filtern:** Standardmäßig eigene Issues, Issues an denselben Dateien und Erwähnungen; der Rest ist einen Klick entfernt.
- **Benachrichtigen nur bei Handlungsbedarf:** Push/Mail nur für „Action required“.
- **Auch für Agenten:** eingespielter Kontext ist gefiltert und begrenzt (A5).
- **Messbar über:** Benachrichtigungen pro Person und Tag und Anteil, der zu einer Handlung führte.

## Rechte-Stufen beim Nachhaken (E7)

Die Besitzerin/der Besitzer eines Agenten legt pro Agent fest, was andere dürfen:

| Stufe | Erlaubt | Standard |
| --- | --- | --- |
| **Zusehen** | Live-Ansicht, Protokoll, Zusammenfassungen sehen | – |
| **Nachrichten** | Zusätzlich Nachrichten an den Agenten schicken (kommen beim nächsten Werkzeugaufruf als Kontext an) | **Ja (Standard)** |
| **Freigaben** | Zusätzlich Berechtigungsanfragen des Agenten erlauben/ablehnen und den Agenten pausieren | – |

- Freigaben kommen **nur von angemeldeten Menschen** über das Dashboard, **nie** aus Ereignissen anderer Agenten.
- Jeder Eingriff landet mit Namen und Zeit im Protokoll und ist für die Besitzerin sichtbar.
- Vorgeschlagen (E16, noch offen): Freigaben werden im Browser signiert, der Connector prüft die Signatur.

## Akzeptanz-Anforderungen (A4)

- Einrichtung: Link öffnen → mit GitHub einloggen → ein Befehl installiert Hooks, MCP-Server und Token. Ziel: unter einer Minute.
- Teilnahme freiwillig; jede Person sieht, welche Daten von ihr geteilt werden.
- Keine Prompt-Texte, keine Datei-Inhalte, keine Secrets auf dem Server (siehe Event-Schema).
- Lokal jederzeit abschaltbar (Notbremse).
- Auswertungen nur auf Team-Ebene.

## Nicht-funktionale Anforderungen

- Neue Agenten-Aktivität erscheint im Dashboard in **unter 2 Sekunden**.
- Hooks dürfen Agenten **nicht spürbar bremsen** (Messung in Spike 2; Senden ohne Warten, Pull gedrosselt).
- **Keine verlorenen Ereignisse** bei kurzem Server-Ausfall (lokale Outbox, Sequenznummern, Duplikate per ID verwerfen).
- Mindestens **80 % der aktiven Arbeit** automatisch einem Issue zugeordnet (Vorschlag als Abnahmekriterium).
- Token-Mehrverbrauch durch Koordination klein halten und messen.
