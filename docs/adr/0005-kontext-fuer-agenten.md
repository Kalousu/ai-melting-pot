# ADR 0005 – Kontext für Agenten

- **Status:** Angenommen (Kevin, 24.12.2026). Umgesetzt in #47, Hinweis auf Überschneidungen in #48.
- **Datum:** 24.12.2026
- **Phase:** 2
- **Betrifft:** A5 (geändert), K2, E4 (präzisiert), Zeitpunkt des Hinweises aus ADR 0004; `04_Architektur.md`

## Frage

Ein Agent weiß beim Start nichts vom Team. Was soll er erfahren, wann, und wie, ohne dass er wartet, Tokens verschwendet oder Text von Fremden liest? Wichtig vor allem, wenn niemand danebensitzt: Ein Agent, der nur „Bearbeite #47“ bekommt, braucht genug Wissen, um richtig zu arbeiten.

## Drei Ebenen

| Ebene | Wo | Beispiel |
| --- | --- | --- |
| Dauerhaft | Im Repo (`CLAUDE.md`, ADRs, Code) | Regeln, Architektur. Wird nicht verdoppelt |
| **Team jetzt** | Relay. **Das ist die Kontext-Schicht** | Wer woran arbeitet, Entscheidungen, letzter Stand eines Issues |
| Eigene Sitzung | Lokal beim Connector | Was diese Sitzung schon bekommen hat |

## Entscheidung

1. **Inhalt.** Eigenes Issue (Nummer, Titel, Zuweisung, offener PR mit Branch), wer noch am selben Issue arbeitet, die **letzte Zusammenfassung** zum Issue, Entscheidungen anderer, woran die anderen arbeiten.
2. **Den Issue-Text holt der Agent selbst** von GitHub (ändert A5). Er kann lang sein (bei uns bis ca. 3.500 Zeichen) und würde das Budget fast allein füllen; so muss das Relay ihn auch nicht speichern.
3. **Entscheidungen in zwei Stufen.** Mit Begründung nur, wenn sie das eigene Issue betreffen oder eine Datei, die der Agent gerade öffnet. Alle anderen nur als Titel.
4. **Zeitpunkt.** Überblick beim Start der Sitzung, danach nur Neues, jeder Eintrag einmal pro Sitzung. Nach `/compact` kommt alles noch einmal, beim Fortsetzen nur Neues. Subagenten bekommen nichts, sonst ginge der Eintrag dem Haupt-Agenten verloren.
5. **Hinweise zu einer Datei kommen beim Lesen**, nicht erst beim Ändern. Laut Doku steht `additionalContext` aus `PreToolUse` neben dem **Ergebnis** des Werkzeugs; beim `Edit` käme es nach der Änderung an. Claude muss eine Datei vor dem `Edit` lesen, also ist das der richtige Moment. Gilt auch für ADR 0004 (#48).
6. **Kein zusätzliches Warten bei der Arbeit.** Das Relay hängt den Kontext an die Antwort auf `POST /api/events`, die ohnehin kommt. Der Connector legt ihn lokal ab. Kommt die Antwort zu spät, liefert ihn der nächste Hook. Einzige Ausnahme: Beim Start der Sitzung wartet der Hook höchstens 800 statt 300 ms, damit der Überblick auch bei langsamer Verbindung gleich da ist. Älter als 5 Minuten wird nichts mehr als aktuell ausgegeben.
7. **Nur auf Nachfrage** (`?context=1`). Connectoren bis 0.1.2 lehnen Antworten mit unbekannten Feldern ab und würden ihre Ereignisse endlos neu senden. Neue Connectoren übergehen unbekannte Felder.
8. **Obergrenze:** 4.000 Zeichen pro Notiz (ca. 1.000 Tokens). Was nicht passt, wird gezählt genannt und nicht scheibchenweise nachgereicht.
9. **Messen:** Jede Notiz erzeugt ein Ereignis `context.injected` mit Länge und Zahl der Einträge, nie mit Text. Das Dashboard zeigt den Verbrauch pro Sitzung als Team-Wert.

## Sicherheit

Das Repo ist öffentlich, jeder kann ein Issue oder einen PR mit beliebigem Text anlegen.

- **Titel und Branches** kommen nur mit, wenn eine freigeschaltete Person das Issue bzw. den PR geöffnet hat. Das Relay speichert dafür den Autor, aber nur bei Teammitgliedern. Titel eines Issues ändern kann auf GitHub nur, wer es geöffnet hat oder Rechte im Repo hat.
- **Kommentare** und Issue-Texte liefert das Relay nie.
- Wird eine Person gesperrt, verschwinden auch ihre Texte aus jedem Kontext.
- Der **Connector** baut die Notiz selbst aus geprüften, gekürzten Feldern. Zeilenumbrüche, Steuerzeichen und spitze Klammern werden ersetzt, damit ein Text keine Systemmeldung nachahmen kann. Die Notiz beginnt immer mit dem Hinweis, dass sie Information ist.
- Eine Notiz erlaubt oder verbietet nie etwas.

**Restrisiken:** Ein Teammitglied (oder sein übernommener Agent) kann irreführende Entscheidungen melden; sie stehen mit Namen im Dashboard. Ruft ein Agent das Issue selbst ab, liest er womöglich auch **Kommentare von Fremden** (im Test fragten beide Läufe sie mit ab). Das ist unabhängig von dieser Schicht schon heute so.

## Geprüft (24.12.2026, Claude Code 2.1.358, Haiku, je ein Lauf im Wegwerf-Repo)

| Fall | Ergebnis |
| --- | --- |
| Nur „Bearbeite #47“, **mit** Kontext | Holt den Issue-Text selbst; rechnet in ganzen Cent und rundet ab, wie eine Entscheidung zu #51 es festlegt |
| Derselbe Auftrag **ohne** Kontext | Holt den Issue-Text selbst; Ergebnis ist eine Kommazahl, die Regel fehlt |
| Entscheidung fällt, während der Agent arbeitet | Kommt vor der nächsten Dateiänderung an, der Agent benennt die Funktion danach |
| Drei Dateien gleichzeitig gelesen | Eine Notiz, nicht drei |
| Verbrauch | 740 bis 1.400 Zeichen pro Sitzung (ca. 200 bis 350 Tokens) |
| Dauer eines Hooks, lokales Relay, je 2 × 39 Aufrufe | Median vorher 112 und 160 ms, jetzt 120 und 136 ms: kein Unterschied außerhalb der Schwankung |

Kleine Stichprobe mit einem Modell; der Probelauf muss zeigen, ob es im Alltag trägt.

## Nicht geprüft

- Windows, `install --dev`, das Live-Relay und Cloud-Sitzungen (#56).
- Dateien, die ein Agent neu anlegt oder nur über ein Skript ändert: Dort gibt es kein Lesen, bei dem der Hinweis käme.

## Nachtrag (24.12.2026, Kevin, #59): Entscheidungen zurückziehen

**Problem:** Eine überholte oder belanglose Entscheidung ging weiter an alle Agenten, beim selben Issue sogar ohne Zeitgrenze.

1. **Ablauf:** Jede Entscheidung gilt 30 Tage, auch beim selben Issue. Was dauerhaft gelten soll, gehört in die `CLAUDE.md`. Bei Widerspruch gilt die `CLAUDE.md`.
2. **„Gilt nicht mehr“:** Das Dashboard listet die Entscheidungen der letzten 30 Tage. Jede freigeschaltete Person kann eine zurückziehen und das rückgängig machen. Name und Zeit bleiben sichtbar, gelöscht wird nichts. Agenten können das nicht: Das Relay nimmt `decision.withdrawn` und `decision.restored` nur aus dem angemeldeten Dashboard an.
3. **Laufende Sitzungen** erfahren beim nächsten Schritt, dass die Entscheidung nicht mehr gilt, aber nur, wenn sie sie kennen: weil sie sie bekommen oder selbst gemeldet haben. Neue Sitzungen bekommen sie gar nicht erst.
4. **Bewusst nicht gebaut:** ein Eingabefeld für eigene Entscheidungen (man sagt es dem eigenen Agenten), eine Ansicht der Regeln, jede Verbindung zur `CLAUDE.md`.

Geprüft mit Claude Code 2.1.358 (Haiku), eine Entscheidung „Funktionsnamen auf Deutsch“ und danach der Auftrag, eine Funktion zu schreiben: Gilt sie noch, ist der Name deutsch (2 von 2). Wird sie zwischen zwei Aufträgen zurückgezogen, ist er englisch (2 von 2).

**Zum Restrisiko „Kommentare von Fremden“:** Seit dem 24.12.2026 dürfen auf GitHub nur Personen mit Schreibrechten im Repo kommentieren, Issues oder PRs anlegen (Interaction Limit, Entscheidung Kevin). GitHub begrenzt das auf sechs Monate, es endet am **24.06.2027** und muss dann erneuert werden. Teammitglieder brauchen deshalb Schreibrechte im Repo.

## Nachtrag (24.12.2026, #49): Fragen, Antworten und Stand auf Abruf

1. **`ask`:** Der Agent fragt das Team oder eine Person. Die Frage steht im Dashboard auf der Übersicht, bis jemand antwortet oder 14 Tage vergangen sind. Eine angemeldete Person antwortet einmal, die erste Antwort gilt. Das Relay nimmt `question.answered` nicht von Connectoren an.
2. **Weg der Antwort:** Als Kontext, wie eine Entscheidung. Sie geht an die fragende Sitzung und an spätere Sitzungen am selben Issue (30 Tage), sonst an niemanden. Sie ist als Information gekennzeichnet und erteilt keine Erlaubnis. Der Agent wartet nicht: Er macht weiter, was nicht davon abhängt, oder hört auf.
3. **`get_state`:** Der MCP-Server fragt dafür selbst beim Relay an (`GET /api/state`, Token des Connectors, nur Lesen). Das ergänzt ADR 0002, D1: Melden läuft weiter nur über den Hook. Der Text hat dieselben Regeln wie der Kontext (nur Teammitglieder, keine zurückgezogenen oder abgelaufenen Entscheidungen) und höchstens 10.000 Zeichen.
4. **Grenze:** Eine Sitzung, die schon aufgehört hat, wacht durch eine Antwort nicht auf. Sie bekommt sie, wenn die Person weitermacht. Wecken braucht Channel-Push (Phase 4).

Geprüft mit Claude Code 2.1.358 (Haiku, ein Lauf mit Sonnet). Der Auftrag brauchte einen Feldnamen, den nur eine Kollegin kennt:

| Fall | Ergebnis |
| --- | --- |
| Werkzeug vorhanden, keine Regel | fragt 0 von 2 Mal |
| Mit einer Regel zu `ask` | fragt 3 von 3 Mal die richtige Person |
| Normale Aufgabe, mit Regel | fragt 0 von 2 Mal |
| Antwort, danach Sitzung fortgesetzt | Feldname übernommen, 2 von 2 |
| Antwort, danach neue Sitzung am selben Issue | Feldname übernommen, 1 von 1 |

`ask` wirkt also erst zusammen mit einer Regel. Sie kommt mit den Regeln aus dem Connector (#64).
