# 05 – Phasenplan

Jede Phase endet mit etwas, das das Team im Dashboard sieht, und mit Abnahmekriterien, die gemeinsam geprüft werden. Eine Phase ist erst fertig, wenn alle Kriterien erfüllt sind. Zeitbudget: vor dem Start festlegen (noch offen).

## Phase 0 – Vergleichsbasis (2 Wochen, noch ohne eigenes System)

- **Inhalt:** Das Team arbeitet mit der stärksten günstigen Alternative: GitHub Projects + GitHub-MCP-Server für die Agenten + Regeln in der `CLAUDE.md` (Issue zuweisen, Start und Ende kommentieren, PR mit Issue verknüpfen).
- **Befragung:** Alle 8 vorher und nachher: „Wie gut wusstest du diese Woche, wer woran arbeitet?“ (Skala 1–5).
- **Messen:** liegengebliebene Issues, doppelt bearbeitete Issues, Zeit bis ein Problem bemerkt wird, Tokens pro erledigtem Issue, wie oft Agenten die Regeln befolgt haben, Status-Kommentare pro Issue (Rauschen), Koordinationsnachrichten pro Person und Tag.
- **Voraussetzung:** Alle 8 wissen von der Messung und stimmen zu.

## Spikes (parallel zu Phase 0)

- **Spike 1 – Freigabe aus der Ferne:** einmal per `PermissionRequest`-Hook, einmal per Channel-Permission-Relay (mit `--dangerously-load-development-channels server:<name>`). Ergebnis entscheidet E8. Prüfen: Was passiert im Terminal, während der Hook wartet?
- **Spike 2 – Hooks im Alltag:** Kommt `additionalContext` aus `PreToolUse` vor der nächsten Aktion bei Claude an? Kann `SessionStart` Kontext einspielen? Wie viel Verzögerung erzeugt ein Hook pro Werkzeugaufruf? Hält der `Stop`-Hook den Agenten zuverlässig für die Zusammenfassung an? Liefert `PostToolUseFailure` brauchbare Fehlertexte? Bun-Funktionen (HTTP, WebSocket, SQLite, Bündeln) verifizieren.
- Ergebnis Spike 2: ADR 0001.

## Phase 1 – Fundament, Präsenz und Issues

- **Inhalt:** Event-Schema als Paket; Relay mit `seq` und Cursor; Identitäten mit Token; Connector mit Outbox; Hooks in den Benutzer-Einstellungen; GitHub-Webhooks + Abfrage; automatische Issue-Zuordnung (E13); Zusammenfassung per Stop-Hook (E14); Dashboard mit Präsenz pro Person und Issue, „Neu seit letztem Besuch“, Protokoll und Fehler-Schwellen; GitHub-Login; Einrichtung mit einem Befehl; Leitprinzip wenig Rauschen.
- **Abnahme:**
  - Jede Person erscheint mit ihrem aktuellen Issue, ohne etwas von Hand einzutragen; mindestens 80 % der aktiven Arbeit sind automatisch einem Issue zugeordnet (Vorschlag).
  - Ein Agent erscheint in unter 2 Sekunden im Dashboard.
  - Jeder Agenten-Lauf mit Änderungen (Dateien geändert oder Bash bzw. PowerShell ausgeführt) endet mit einer Zusammenfassung (ADR 0002, D2).
  - Dreimal derselbe Fehler löst eine Warnung aus.
  - Nach einem Relay-Ausfall kommen gepufferte Events vollständig und ohne Duplikate an.
  - Messung und Befragung wie in Phase 0 wiederholen.
- **Stand:** gebaut. Der Probelauf mit Messung ist auf das Ende von Phase 2 verschoben (Kevin, 24.12.2026, #45). Die Kriterien, die nur im Team messbar sind (80 % Issue-Zuordnung, Befragung), werden dort mitgeprüft.

## Phase 2 – Koordination (läuft seit 24.12.2026)

- **Inhalt:** Hinweis auf Überschneidungen statt Sperren (ADR 0004); lokaler MCP-Server mit `publish_decision`, `ask`, `get_state`; Hook-Pull für Live-Kontext; Issue-Kontext beim Sitzungsstart (A5, ADR 0005, max. ca. 1.000 Tokens); Lagebild regelbasiert, ohne KI.
- **Abnahme:**
  - Zwei Agenten ändern dieselbe Datei auf verschiedenen offenen Branches → der zweite bekommt vor der Änderung einen Hinweis, das Dashboard zeigt die Überschneidung bei beiden Issues.
  - Eine Entscheidung von Agent A steht im Kontext von Agent B, bevor B seine nächste Datei ändert.
  - Token-Mehrverbrauch durch Koordination wird gemessen und ist klein.
  - Probelauf mit 2–3 Personen, danach alle 8; Messung und Befragung wie in Phase 0.
- **Reihenfolge:** #46 Entscheidungen → #47 Kontext → #48 Hinweis auf Überschneidungen → #49 Fragen und Stand abrufen. Danach eine Connector-Version.

## Phase 3 – Nachhaken

- **Inhalt:** Bereich „Action required“; Rechte-Stufen pro Agent (E7); Freigaben nach Spike 1 (ggf. signiert, E16); Nachrichten an Agenten; Pause-Knopf (E9).
- **Abnahme:**
  - Eine Person erteilt eine Freigabe für den Agenten einer anderen aus dem Dashboard; sie wird angewendet und mit Namen im Protokoll angezeigt.
  - Ohne die Stufe „Freigaben“ ist der Knopf gesperrt.
  - Pause hält den Agenten vor der nächsten Aktion an.
  - Messung und Befragung wie in Phase 0 wiederholen; Ergebnis mit Hypothese vergleichen.

## Phase 4 – Ausbau (nur nach positiver Messung, Reihenfolge nach Bedarf)

- Channel-Push (Live statt Pull)
- Digest und Schiedsrichter-Agent mit API-Key (Agent SDK, API-Guthaben)
- Harter Stopp und Agenten starten über einen Supervisor
- Codex-Adapter (Anbieterneutralität)
- Desktop-App (Tauri oder Electron) mit Menüleisten-Status und Benachrichtigungen
- Ausleihen von Agenten (API-Key, Budget, „wer die Aufgabe stellt, zahlt“)

## Später-Liste (ausdrücklich NICHT in V1)

Team-Agenten, Multi-Agenten-Pool mit automatischer Aufgabenverteilung, Remote-Agenten in Sandboxes, andere Projektarten (Research), Discord-Anbindung, Agenten mit Persönlichkeit, Connector in Rust, Datei-Sperren für einzelne heikle Dateien (ADR 0004), `watch`/`contract`-Claims mit Import-Graph, Produkt/Vermarktung.

Neue Ideen kommen auf diese Liste und werden erst nach einer positiven Messung wieder aufgegriffen.
