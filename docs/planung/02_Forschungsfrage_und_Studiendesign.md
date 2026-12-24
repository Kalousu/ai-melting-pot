# 02 – Forschungsfrage und Studiendesign

## Forschungsfrage

**Ursprüngliche Formulierung (Kevin):**
> Kann man zwischen mehreren Nutzern aktiv an einem System arbeiten, ohne sich konstant absprechen zu müssen, und ist es möglich, den Agenten durch Auditing und Live-Monitoring ohne menschliche Absprache zu steuern?

**Geschärfte Fassung (Vorschlag, mit dem Team noch zu bestätigen):**

> **Hauptfrage:** Verringert eine automatische Live-Übersicht mit Protokoll den Absprachebedarf in einem Team von acht Personen, die gleichzeitig mit KI-Agenten an einem Repository arbeiten, ohne dass Konflikte und doppelte Arbeit zunehmen?
>
> **Teilfrage 1 (gleichzeitiges Arbeiten):** Wie verändern sich Absprachen, Konflikte und doppelte Arbeit gegenüber der Vergleichsbasis (GitHub Projects + GitHub-MCP-Server + Regeln in CLAUDE.md)?
>
> **Teilfrage 2 (Steuern über Monitoring):** Können Teammitglieder Probleme fremder Agenten anhand von Live-Ansicht und Protokoll erkennen und beheben, ohne vorher mit der Besitzerin oder dem Besitzer zu sprechen?

**Begriffsklärung:** „Ohne menschliche Absprache steuern“ heißt hier: Eine Person korrigiert oder unterstützt den Agenten einer anderen Person direkt über das Dashboard, ohne diese vorher zu fragen. Es heißt **nicht**, dass Agenten sich ganz ohne Menschen steuern.

## Hypothese (vorher festlegen, nicht nachträglich anpassen)

Vorschlag: *Koordinationsnachrichten pro Person und Tag sinken gegenüber Phase 0 um mindestens ein Drittel, ohne dass Merge-Konflikte oder doppelt bearbeitete Issues zunehmen.*

## Messgrößen

| Teilfrage | Kennzahl | Quelle |
| --- | --- | --- |
| Absprachebedarf | Koordinationsnachrichten pro Person und Tag („wer macht X?“, „bist du an Y dran?“) | Team-Chat, kurz kategorisiert |
| Absprachebedarf | Gefühlter Überblick („Wie gut wusstest du diese Woche, wer woran arbeitet?“), Skala 1–5 | Kurzbefragung aller 8, vorher und nachher |
| Konflikte | Merge-Konflikte, gemeldete Überschneidungen (ADR 0004), doppelt bearbeitete Issues | Git, Relay |
| Liegengebliebenes | Issues ohne Aktivität > X Tage, verwaiste PRs | GitHub |
| Steuern | Probleme, die ohne Rückfrage bei der Besitzerin gelöst wurden | Protokoll der Eingriffe |
| Steuern | Zeit vom Problem (z. B. Fehlerschwelle) bis zum Eingriff | Relay |
| Kosten | Tokens pro erledigtem Issue; Anteil der Tokens für Koordination | Claude Code `/cost` bzw. `/usage`, Relay |
| Rauschen | Benachrichtigungen pro Person und Tag; Anteil, der zu einer Handlung führte; Status-Kommentare pro Issue (Phase 0) | Relay, GitHub |
| Zuverlässigkeit | Anteil der Arbeit, die automatisch einem Issue zugeordnet wurde | Relay |
| Regeltreue (Phase 0) | Wie oft Agenten die CLAUDE.md-Regeln befolgt haben (zuweisen, kommentieren, verknüpfen) | GitHub |

## Studiendesign

- **Vorher-nachher-Vergleich mit einer Gruppe** (dieselben ca. 8 Personen, dasselbe Projekt).
- **Phase 0 (Vergleichsbasis, 2 Wochen):** Das Team arbeitet mit der stärksten günstigen Alternative:
  - GitHub Projects als Board,
  - GitHub-MCP-Server für die Agenten,
  - Regeln in der `CLAUDE.md`: Issue vor Beginn sich selbst zuweisen, Start und Ende kurz kommentieren, PR mit `Closes #<nr>` verknüpfen.
- **Danach:** eigenes System (Phase 1 und 2, später Phase 3), dieselben Kennzahlen, je 2–4 Wochen.
- **Messzeitpunkte:** Ende Phase 0, Ende Phase 2, Ende Phase 3. Ursprünglich war auch das Ende von Phase 1 geplant; Kevin hat den Probelauf am 24.12.2026 verschoben (#45). Folge: Die Messung zeigt nur, ob Phase 1 und 2 **zusammen** helfen, nicht welche von beiden.
- **Aussagekraft:** Bei 8 Personen nicht statistisch beweiskräftig, aber ausreichend für klare Tendenzen. Ergebnisse ehrlich als Tendenzen formulieren.
- **Ethik / Einverständnis:** Alle Teilnehmenden wissen von der Messung und stimmen zu. Keine Einzelauswertungen, keine Ranglisten.

## Optional: CooperBench als objektiver Test (ab Phase 2)

- Öffentlicher Benchmark (arXiv 2601.13295, MIT-Lizenz): zwei Agenten bauen je ein Feature im selben Repo; Modi `solo`, `coop` (mit/ohne Nachrichten, optional gemeinsames Git-Remote) und `team`; lokal per Docker lauffähig; „flash“-Auswahl mit 50 Aufgabenpaaren.
- Mögliche Varianten: Solo · Coop ohne Nachrichten · Coop mit Redis-Nachrichten · Coop mit unserer Schicht.
- Einschränkungen: Eigene Agenten (Claude Code mit Hooks) einzubinden ist nicht dokumentiert → eigener Adapter nötig. Bewertung erfolgt pro Agenten-Patch; ob Patches für die Bewertung zusammengeführt werden, ist unklar. Kein Mensch im Spiel → misst nur die Agenten-Koordination, nicht das Dashboard. Kostet API-Tokens.
- Priorität: niedriger als die Feldstudie.

## Abbruch- und Entscheidungskriterien

- Zeitbudget für Spikes bis Phase 3 wird vor dem Start festgelegt (noch offen).
- Wenn Phase 0 zeigt, dass die Vergleichsbasis den Überblick bereits ausreichend verbessert → nur eine schlanke Ansicht bauen oder gar nicht.
- Wenn nach Phase 2 bzw. 3 keine Verbesserung messbar ist oder das Team Nachhaken und Hinweise kaum nutzt → nicht weiter ausbauen.
- Jedes Ergebnis ist ein gültiges Forschungsergebnis („hilft“ oder „für kleine Teams nicht nötig“).

## Forschungskontext (Kurz)

- **CooperBench:** Kooperierende Agenten erreichen im Schnitt rund 30 % niedrigere Erfolgsraten, als wenn ein Agent beide Aufgaben allein erledigt („curse of coordination“).
- **Anthropic (Multi-Agent-Research):** Agenten verbrauchen etwa 4× so viele Tokens wie Chats, Multi-Agenten-Systeme etwa 15×; Coding ist weniger parallelisierbar als Recherche.
- **OpenAI Codex (Eric Provencher):** Mehr als zwei parallele Sub-Agenten verbrennen meist Tokens ohne Qualitätsgewinn („coordination tax“).
- **Praxisberichte (dev.to, Hacker News, Blogs):** Häufigste Probleme sind gleichzeitige Änderungen an denselben Dateien, Kontext-Drift zwischen Sessions („agentic drift“), doppelte Arbeit und dass der Mensch zur Koordinationsschicht wird. Worktrees/Branches verhindern Dateikollisionen, verschieben Konflikte aber nur auf den Merge.
- **Konsequenz für unser Design:** Überschneidungen früh per Hook anzeigen (ADR 0004, ursprünglich: hart sperren), Widersprüche an Menschen eskalieren, Koordinations-Tokens klein halten und messen.

Quellen: siehe `06_Technische_Fakten_und_Quellen.md`.
