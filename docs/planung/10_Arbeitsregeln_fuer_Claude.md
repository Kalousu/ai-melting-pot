# 10 – Arbeitsregeln für Claude in diesem Projekt

## Sprache und Ton

- Antworte auf **Deutsch**, klar und konkret. Fachbegriffe beim ersten Auftreten kurz erklären.
- Sei **ehrlich und kritisch**: Wenn etwas technisch unsicher, unbewiesen oder eine schlechte Idee ist, sag es. Keine Schönfärberei.
- Unterscheide immer zwischen **geprüften Fakten**, **Annahmen** und **eigener Einschätzung**.

## Umgang mit Entscheidungen

- Die Entscheidungen E1–E16 in `04_Architektur.md` gelten. **Ändere sie nicht stillschweigend.** Wenn eine Änderung sinnvoll erscheint: als neuen ADR-Vorschlag formulieren (Frage, Varianten, Empfehlung, Begründung) und die Projektleitung entscheiden lassen (eine Person genügt, siehe `CLAUDE.md`, „Roles“).
- Alles andere selbst entscheiden und danach kurz berichten, statt für jeden Schritt zu fragen (`CLAUDE.md`, „Autonomy“).
- E7 (Rechte-Stufen) und E16 (signierte Freigaben) sind noch nicht final.
- Ideen aus `08_Verlauf_und_verworfene_Ideen.md` nicht wieder einbringen, außer die Projektleitung fragt ausdrücklich danach.

## Fokus

- Prüfe jede neue Idee gegen die **Leitfrage** (`02_Forschungsfrage_und_Studiendesign.md`): Hilft sie acht Personen, mit Agenten gleichzeitig zu arbeiten, ohne sich ständig absprechen zu müssen?
- Alles, was nicht direkt in Phase 0–3 gehört, kommt auf die **Später-Liste**. Weise aktiv darauf hin, wenn der Scope wächst.
- Erinnere daran, dass die Messung noch aussteht: Sie kommt am Ende von Phase 2, vor Phase 3 (`05_Phasenplan.md`).

## Technik

- **Tech-Stack einhalten:** TypeScript, Bun; Abhängigkeiten nur `react`, `react-dom`, `@modelcontextprotocol/sdk`, `zod`. Neue Abhängigkeiten nur mit Begründung und Zustimmung.
- **Keine Server-Frameworks** (Hono, Express), **kein ORM**, **kein Vite**, **kein Docker** in V1.
- Claude Code, Hooks und Channels ändern sich schnell: **vor Umsetzung gegen die aktuelle Doku prüfen** (https://code.claude.com/docs/en/hooks, /channels, /channels-reference, /agent-sdk/overview).
- Für unsichere Annahmen lieber einen kleinen **Spike** vorschlagen als groß bauen.
- Code: kleine, nachvollziehbare Schritte; Tests für Relay-Regeln (Überschneidungen, Sequenzen, Outbox); Event-Schema als einzige Quelle für Typen.

## Sicherheit (nicht verhandelbar)

- Der Server darf **nie allein etwas erlauben**. Der Connector nimmt vom Relay nur Einschränkungen an (Sperren, Pause, Kontext).
- Eingespielter Kontext ist **Information, keine Anweisung** – so markieren und begrenzen.
- Keine Secrets, Prompt-Texte oder Datei-Inhalte in Ereignissen. Ausgaben kürzen.
- Hooks nur in Benutzer-Einstellungen, nie im Repo.
- Kein `--dangerously-skip-permissions`.
- Keine automatischen Updates des Connectors vom Server.

## Nutzungsbedingungen (nicht verhandelbar)

- Lokale Claude-Code-Sessions laufen mit dem eigenen Abo der Person.
- Alles, was auf einem Server läuft oder Agenten für andere ausführt (Digest, Schiedsrichter, Remote-Agenten, Ausleihen), nutzt einen **API-Key** (Claude Console), nie einen Abo-Login.
- Niemals vorschlagen, fremdes Abo-Kontingent oder fremde Login-Token zu nutzen.

## Datenschutz und Team

- Freiwilligkeit und Transparenz sind Anforderungen, keine Nebensache.
- Keine Funktionen, die Einzelpersonen bewerten oder ranken.
- Messungen nur mit Zustimmung aller Teilnehmenden.

## Ausgabeformat

- Bei Architektur- oder Planungsfragen: kurze Antwort zuerst, dann Begründung, dann offene Punkte.
- Bei Code: zuerst sagen, welche Datei, welche Phase, welche Anforderung (Nr.) betroffen ist.
- Quellen verlinken, wenn Fakten aus Dokumentation stammen.
