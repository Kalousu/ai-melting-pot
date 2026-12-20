# ADR 0003 – Connector als feste Version

- **Status:** Vorgeschlagen, Kevin entscheidet (#4). Noch nichts gebaut.
- **Datum:** 20.12.2026
- **Phase:** 1 (vor dem Probelauf)
- **Betrifft:** 04_Architektur, Abschnitt Sicherheit („Keine Updates vom Server – Connector als Paket mit fester Version installieren“); A4 (Einrichtung in unter einer Minute); E2, E3
- **Umgebung der Messung:** Bun 1.4.5, Linux

## Frage

Hooks und MCP-Server zeigen heute auf `agent/src/cli.ts` im eigenen Klon dieses Repos. Was dort ausgecheckt ist, läuft sofort in jeder Claude-Code-Sitzung der Person. Wie installieren wir den Connector so, dass er sich nur ändert, wenn die Person bewusst aktualisiert?

## Warum jetzt

- **Geprüft:** Jedes `git pull` und **jeder Branch-Wechsel** im Klon ändert den laufenden Connector. Beim Test von #3 am 20.12.2026 liefen die Hooks aus Kevins Benutzer-Einstellungen mit dem Code des gerade ausgecheckten Feature-Branches. Ein halbfertiger Branch kann so die eigenen Hooks stören.
- Im Probelauf arbeiten mehrere Personen in diesem Repo und wechseln ständig die Branches. Dann laufen auf den Rechnern verschiedene Connector-Stände, ohne dass es jemand merkt.
- Die Architektur verlangt eine feste Version ohne Updates vom Server.

## Varianten

| | Variante | Wie | Vorteile | Nachteile |
| --- | --- | --- | --- | --- |
| A | Eigener Klon nur für den Connector | Zweiter Klon (z. B. `~/amp-connector`), dort ein Tag auschecken, `install` von dort | Kein Bau-Schritt | Ein `git pull` dort ändert weiter alles; Disziplin statt Technik; `node_modules` nötig |
| B | Gebündelte Datei, mit vorhandenem Bun ausgeführt | `bun build agent/src/cli.ts --target=bun` → eine Datei `amp.js` (0,78 MB, alle Abhängigkeiten drin). `install` kopiert sie nach `~/.local/share/amp/<version>/` (Windows: `%LOCALAPPDATA%\amp\<version>\`), Hooks und MCP-Server zeigen dorthin | Feste Version, unabhängig von Klon und `node_modules`; klein; Bun ist ohnehin installiert; schneller Start | Braucht Bun auf dem Rechner (heute auch schon) |
| C | Eigenständige Programmdatei | `bun build --compile` → eine Datei `amp` mit eingebautem Bun (110 MB), sonst wie B | Braucht nicht einmal Bun; am schnellsten | 110 MB pro Version; pro Betriebssystem eigene Datei; kaum schneller als B |
| D | Paket in einer Registry | `@team/amp@0.1.0` über npm oder GitHub Packages, global installiert | Übliches Versionieren | Veröffentlichen, Registry-Zugang und Token nötig; Download fremder Dateien (Lieferkette) |

Gemessen (Bun 1.4.5, Linux, 30 Aufrufe von `hook` ohne Konfiguration, also reine Startzeit):

| Variante | pro Hook-Aufruf |
| --- | --- |
| heute (`bun agent/src/cli.ts`) | 99 ms |
| B (`bun amp.js`) | 70 ms |
| C (Programmdatei) | 65 ms |

## Empfehlung: Variante B, lokal aus einem Tag gebaut

1. Versionen sind Git-Tags auf `main` (`connector-v0.1.0` …). Die Versionsnummer wird beim Bündeln eingebaut (`--define`).
2. `install` bündelt aus dem eigenen Klon, kopiert nach `~/.local/share/amp/<version>/amp.js` und trägt Hooks und MCP-Server mit diesem Pfad ein. Eine Datei, die schon in diesem Ordner liegt, wird nie überschrieben.
3. Aktualisieren geht nur bewusst: Tag auschecken, `install` erneut ausführen. Die alte Version bleibt liegen, zurück geht es mit einem `install` aus dem alten Tag.
4. `amp status` zeigt die installierte Version und den Pfad. `install` und `uninstall` erkennen alte Einträge auf `agent/src/cli.ts` und ersetzen sie (`isOurs`).
5. Kein Auto-Update, kein Download, weder vom Relay noch von GitHub-Releases.

## Begründung

- **Sicherheit:** Was läuft, ändert sich nur durch eine bewusste Handlung. Gebaut wird aus geprüftem Code im eigenen Klon, es gibt keinen Download. Ein übernommener Server oder ein fremdes Paket kann nichts einschleusen.
- **Wenig Neues:** Bun bündelt schon heute das Dashboard. Es kommen keine Abhängigkeit, keine Registry und keine Token dazu.
- **Einrichtung bleibt unter einer Minute (A4):** Es bleibt ein Befehl. Das Bündeln dauert unter einer Sekunde.
- **Schneller:** Ein Hook-Aufruf ist rund 30 ms schneller, weil Bun nicht mehr viele einzelne Dateien laden muss.
- **Gegen C:** 110 MB pro Version und eigene Dateien je Betriebssystem bringen nur etwa 5 ms.

## Folgen

- Der Branch-Wechsel im Klon betrifft die eigenen Hooks nicht mehr. Wer am Connector selbst arbeitet, testet weiter mit `bun agent/src/cli.ts` direkt oder über `AMP_HOME`.
- Nach einem Merge am Connector muss jede Person bewusst aktualisieren. Wer das vergisst, läuft auf dem alten Stand.
  - Möglich, nicht Teil dieses ADR: Das Ereignis `session.started` meldet die Connector-Version, das Dashboard zeigt veraltete Stände. Das ist eine Schemaänderung und braucht eine eigene Entscheidung.
- Zu prüfen beim Bau: Startet der gebündelte MCP-Server unter Linux, macOS und Windows? Funktioniert `mcp` aus der gebündelten Datei mit Claude Code?

## Offene Punkte für Kevin

1. Variante B annehmen, oder lieber A (ohne Bau-Schritt) oder C?
2. Versionsschema: Tags `connector-v<x.y.z>` auf `main`, einverstanden?
3. Soll das Dashboard die Connector-Version anzeigen (Schemaänderung, eigener Schritt)?
