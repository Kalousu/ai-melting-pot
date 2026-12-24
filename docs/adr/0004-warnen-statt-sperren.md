# ADR 0004 – Überschneidungen: warnen statt sperren

- **Status:** Angenommen (Kevin, 24.12.2026): Variante C. Umgesetzt in #48.
- **Datum:** 24.12.2026
- **Phase:** 2
- **Betrifft:** E5 (ersetzt), K1, Abnahmekriterien von Phase 2; `04_Architektur.md`

## Frage

E5 sah vor: Ändert ein Agent eine Datei, reserviert das Relay sie für ihn (`write`-Claim, 10 Minuten, verlängert durch Aktivität). Will ein anderer Agent dieselbe Datei ändern, lehnt sein `PreToolUse`-Hook das ab. Verhindert das die Konflikte, um die es geht, und hält es niemanden unnötig auf?

## Was tatsächlich kollidiert

- Jeder Agent arbeitet in einem eigenen Klon auf einem eigenen Branch. Zwei Agenten ändern also zwei getrennte Kopien; keiner überschreibt den anderen. Der Konflikt entsteht erst beim **Merge**.
- `main` ist nicht umkämpft: Alle starten von dort, niemand arbeitet direkt darauf (Ruleset, #17). Geteilt ist nur der Merge, und den ordnet GitHub: PRs kommen nacheinander auf `main`, Änderungen an denselben Zeilen meldet Git als Konflikt.
- Passen zwei PRs nur inhaltlich nicht zusammen, meldet Git nichts. Das kann nur die CI nach dem Merge finden, sofern ein Test es abdeckt.
- Ausnahme: zwei Sitzungen im selben Ordner auf demselben Rechner. Dagegen helfen getrennte Worktrees, kein Relay.

Eine Sperre würde also keinen kritischen Abschnitt schützen. Sie wäre nur ein früher Hinweis auf einen späteren Merge-Konflikt, bezahlt mit Stillstand.

## Varianten

| | Variante | Vorteile | Nachteile |
| --- | --- | --- | --- |
| A | Sperre mit 10 Minuten Lease (E5 bisher) | Der zweite Agent kann die Datei nicht gleichzeitig ändern | Das Risiko besteht bis zum Merge (Stunden bis Tage), die Sperre endet nach 10 Minuten: Der Merge-Konflikt kommt trotzdem. Greift nur bei `Edit`/`Write`, nicht bei Änderungen per Bash. Jede Änderung wartet auf das Relay (von Katrins Rechner 300–370 ms, #6) |
| B | Sperre bis zum Merge | Schützt über den ganzen Zeitraum | Einer hält alle auf, die dieselbe Datei brauchen, womöglich tagelang. Vergessene Branches sperren weiter. Gleiche Lücke bei Bash |
| C | **Hinweis bis zum Merge, keine Sperre** | Niemand wird aufgehalten; deckt den richtigen Zeitraum ab; kein Warten, weil der Connector die Liste nebenbei bekommt; bei Relay-Ausfall fehlt nur der Hinweis | Ein Agent kann den Hinweis ignorieren. Dann gibt es wie heute einen Merge-Konflikt |
| D | Nur Git, kein Hinweis | Nichts zu bauen | Überschneidungen fallen erst beim Merge auf |

## Entscheidung: Variante C

1. Eine **Überschneidung** liegt vor, wenn eine Datei auf mehr als einem noch nicht gemergten Branch geändert wurde.
2. Will ein Agent eine solche Datei ändern, bekommt er vorher einen Hinweis über `additionalContext`, zum Beispiel: „`api/users.ts` wird auch in #42 geändert (Katrins Agent, Branch noch nicht gemergt).“ Der Hinweis lehnt nie etwas ab. Der Agent kann die Änderung klein halten, etwas anderes vorziehen oder fragen.
3. Pro Sitzung und Datei kommt der Hinweis nur einmal (A6).
4. Das Dashboard zeigt die Überschneidung bei allen beteiligten Issues.
5. Die Überschneidung endet, wenn der Branch gemergt, geschlossen oder länger nicht mehr benutzt wird. Die genaue Frist legt #48 fest.
6. Es gibt keine Claims mehr: Die Werkzeuge `claim` und `release`, die Tabelle `claims` und die Event-Typen `claim.*` entfallen. An ihre Stelle tritt ein Event-Typ für Überschneidungen.

## Begründung

- **Leitfrage:** Acht Personen sollen gleichzeitig arbeiten, ohne sich ständig abzusprechen. Eine Sperre erzeugt neuen Abspracheaufwand („gib mir die Datei frei“), ein Hinweis spart welchen.
- **Richtiger Zeitraum:** Das Risiko dauert bis zum Merge, der Hinweis auch.
- **Schnell:** Vor einer Änderung muss kein Hook auf das Relay warten (Anforderung „Hooks bremsen nicht spürbar“).
- **Sicherheit unverändert:** Ein Hinweis ist Information, keine Anweisung, und er erlaubt nichts. Ein übernommenes Relay kann mit dieser Funktion niemanden blockieren.

## Folgen

- Das Abnahmekriterium „der zweite wird mit Begründung blockiert“ wird zu „der zweite bekommt vor der Änderung einen Hinweis“ (`05_Phasenplan.md`).
- Offen aus 07, „Verhalten bei Relay-Ausfall“: Für Dateiänderungen erledigt, sie laufen immer weiter. Offen bleibt die Frage nur für Eingriffe in Phase 3.
- Messen: Wie viele Hinweise gab es, und wie viele Merge-Konflikte trotzdem? Zeigt das, dass Hinweise ignoriert werden, sind Sperren für einzelne heikle Dateien (z. B. Datenbank-Migrationen) eine spätere Option mit eigenem ADR.
- Die Pause (E9, Phase 3) bleibt eine echte Sperre. Sie wird bewusst von einem Menschen gesetzt.

## Nicht geprüft

- Wie gut Agenten einen solchen Hinweis beachten. Aus Spike 2 ist nur bekannt, dass der Kontext vor der nächsten Aktion ankommt (ADR 0001, T2).
- Wie oft Überschneidungen in unserem Team wirklich vorkommen.

## Nachtrag (24.12.2026, ADR 0005)

Zu Punkt 2: Der Hinweis kommt, wenn der Agent die Datei **liest**, nicht erst beim Ändern. Text aus einem Hook vor dem `Edit` erreicht Claude erst mit dem Ergebnis des `Edit`, also nach der Änderung.

## Nachtrag (24.12.2026, Umsetzung #48)

**Woher die Dateien kommen**

- Vom Connector: Jede Änderung mit `Edit`, `Write` oder `NotebookEdit` meldet zusätzlich den Branch. Wechselt der Agent den Branch während der Arbeit, wird das nach jedem Shell-Befehl neu gelesen.
- Von GitHub: Jeder Push enthält die Dateinamen der Commits. Das erfasst Änderungen per Bash (erst mit dem Push) und Menschen ohne Agenten. Commits, die nur `main` in den Branch holen, zählen nicht.

**Wann eine Überschneidung endet:** wenn der PR gemergt oder geschlossen ist, der Branch gelöscht wird oder die Datei dort 14 Tage lang nicht mehr geändert wurde. Wird danach auf dem Branch weitergearbeitet, zählt es wieder. Geschlossene PRs von Fremden mit gleichem Branch-Namen ändern nichts.

**Was nie gemeldet wird:** `main`, der eigene Branch, Dateien außerhalb des Repos und Dateien, die alle ständig ändern (`README.md`, `CLAUDE.md`, `CHANGELOG.md`, Lock-Dateien). Branch-Namen mit Zeichen, die eine Shell ausführen könnte, werden nicht wiederholt.

**Grenzen:** Änderungen per Bash ohne Push sieht niemand. Ein Agent kennt höchstens die 300 zuletzt geänderten Dateien anderer Branches. Mit Connector 0.1.2 fehlt der Branch, dann zählt nur der Push.

**Beachten Agenten den Hinweis?** Kleine Probe mit Claude Code 2.1.358 (Haiku), zwei Fälle: Der Fehler ist auf einem anderen Branch schon behoben, oder die Datei wird dort umgebaut.

| | Läufe | Ergebnis |
| --- | --- | --- |
| Nur Hinweis | 2 | Hinweis kam vor der Änderung an und steht im Bericht an den Menschen. Der Agent hat trotzdem geändert |
| Hinweis und Regel in der `CLAUDE.md` | 3 | Agent hat den anderen Branch angesehen, nichts geändert und gefragt |
| Hinweis, Regel und eine Zusammenfassung zum selben Issue, die nicht zum Code passte | 3 | Agent hat dem Dashboard misstraut und trotzdem geändert |

Der Hinweis braucht also eine Regel in der `CLAUDE.md`. Sie steht dort seit dem 24.12.2026 im Abschnitt „Team dashboard“, im getesteten Wortlaut (Freigabe Kevin), und wirkt, sobald die nächste Connector-Version die Hinweise liefert. Die Zahlen sind klein und zeigen nur eine Richtung.
