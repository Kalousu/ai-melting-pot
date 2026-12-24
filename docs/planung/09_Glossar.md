# 09 – Glossar

| Begriff | Bedeutung in diesem Projekt |
| --- | --- |
| **Agent** | Eine KI, die selbstständig Code schreibt, in V1 immer Claude Code auf dem Laptop einer Person. Fachlich: Konfiguration + Identität, gehört einer Person |
| **Session / Sitzung** | Ein laufender Claude-Code-Prozess; hat eine `session_id`, die nur für diese Sitzung gilt |
| **Identität** | Stabiler Name eines Agenten, z. B. `katrin-frontend`, an einen Token gebunden. Mehrere Sessions nacheinander können dieselbe Identität haben |
| **Person** | Mensch im Team, mit GitHub-Login; kann mit oder ohne Agent arbeiten |
| **Relay / Relay-Server** | Der zentrale Server: nimmt Ereignisse an, speichert sie, wendet Regeln an, liefert das Dashboard aus. Einzige Quelle der Wahrheit |
| **Connector** | Das lokale Programm auf jedem Laptop (Befehle `hook`, `mcp`, `install`, `disconnect`), das Claude Code mit dem Relay verbindet |
| **Hook** | Von Claude Code an festen Stellen automatisch aufgerufenes Programm (z. B. vor jedem Werkzeugaufruf). Kann melden, blockieren, Kontext einspielen |
| **Lokaler MCP-Server** | Vom Connector bereitgestellte Werkzeuge, die der Agent selbst aufruft (`publish_decision`, `publish_summary`, `ask`, `get_state`) |
| **Ereignis / Event** | Eine Meldung mit festem Umschlag (`id`, `seq`, `type`, …); alles im System ist ein Ereignis |
| **seq / Sequenznummer** | Fortlaufende Nummer, die das Relay jedem Ereignis gibt |
| **Cursor** | Pro Identität: bis zu welcher `seq` Ereignisse bereits zugestellt wurden |
| **Outbox** | Lokaler Puffer des Connectors, falls das Relay nicht erreichbar ist |
| **Überschneidung** | Dieselbe Datei wurde auf mehr als einem noch nicht gemergten Branch geändert. Agenten bekommen vor der Änderung einen Hinweis, werden aber nicht gesperrt (ADR 0004) |
| **Claim, Lease** | Früher geplant: befristete Reservierung einer Datei mit Sperre. Durch den Hinweis auf Überschneidungen ersetzt (ADR 0004) |
| **Hook-Pull** | Der Agent holt sich neuen Kontext (Entscheidungen anderer, Nachrichten) beim Werkzeugaufruf über den Hook ab (`additionalContext`), gedrosselt |
| **Channel / Channel-Push** | Research-Preview-Funktion von Claude Code: ein MCP-Server pusht Ereignisse direkt in eine laufende Session. In V1 nicht genutzt |
| **Permission Relay** | Channel-Funktion, mit der Freigabe-Dialoge aus der Ferne beantwortet werden können |
| **Freigabe** | Erlaubnis für eine Agenten-Aktion, die Claude Code sonst im Terminal abfragt |
| **Nachhaken** | Eingreifen bei einem fremden Agenten über das Dashboard: Nachricht, Freigabe oder Pause, je nach Rechte-Stufe |
| **Rechte-Stufen** | Zusehen · Nachrichten (Standard) · Freigaben; pro Agent von der Besitzerin gesetzt |
| **Pause** | Relay-Flag; der `PreToolUse`-Hook lehnt dann jede Aktion ab, bis fortgesetzt wird |
| **Action required** | Dashboard-Bereich für alles, was eine Handlung braucht: Fragen, Freigaben, Schwellen-Alarme |
| **Fehler-Schwelle** | Feste Regel, z. B. derselbe Fehler 3×, die einen Alarm auslöst |
| **Issue-Zuordnung** | Automatisches Verknüpfen von Arbeit mit einem GitHub-Issue (aus Prompt-Nummer, Branch, PR-Text) |
| **Zusammenfassung** | Kurzer Abschlussbericht eines Agenten-Laufs (erledigt, offen, nächster Schritt), per Stop-Hook erzwungen |
| **Phase 0 / Vergleichsbasis** | Zwei Wochen ohne eigenes System, mit GitHub Projects + GitHub-MCP + CLAUDE.md-Regeln, zum Vergleich |
| **Spike** | Kurzer technischer Test, um eine Unsicherheit vor dem Bauen zu klären |
| **Später-Liste** | Ideen, die bewusst nicht in V1 umgesetzt werden |
| **API-Key vs. Abo** | Abo (Pro/Max) nur für die eigene lokale Nutzung; API-Key (Claude Console) für alles auf Servern oder für andere |
| **Harness** | Die Hülle um ein Modell, die es zum Agenten macht (Schleife, Werkzeuge, Kontext, Berechtigungen) – hier Claude Code |
