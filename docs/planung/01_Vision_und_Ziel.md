# 01 – Vision und Ziel

## Das Problem

- Ein Team von ca. **8 Personen** arbeitet an einem gemeinsamen (Uni-)Projekt in einem Repository.
- Viele nutzen KI-Coding-Agenten (vor allem Claude Code), die selbstständig Code schreiben.
- **Niemand weiß zuverlässig, wer gerade woran arbeitet.** Die Übersicht geht verloren.
- Ursachen, die das Team selbst beobachtet:
  - Menschen pflegen Branch-Namen, Issue-Zuweisungen und Status schlecht.
  - Menschen sagen nicht genau, was ihr Agent gemacht hat.
  - Agenten kommunizieren nur indirekt über Commit-Nachrichten und PR-Kommentare.
  - Man sieht nicht live, woran ein Agent arbeitet, ob er feststeckt oder eine Entscheidung braucht.
- Folgen: doppelte Arbeit, liegengebliebene Issues, spät bemerkte Probleme, widersprüchliche Entscheidungen, Merge-Konflikte, viel Absprache-Aufwand.

## Die Kernidee

Ein **Dashboard für das Team**, das seine Daten **automatisch** erhebt statt sie von Menschen einzufordern:

1. **Auf einen Blick sehen, was sich geändert hat** – „Neu seit deinem letzten Besuch“, gruppiert nach Issue.
2. **Leute registrieren sich und ihre Agenten** – mit einem Befehl, freiwillig, transparent.
3. **Das Dashboard versorgt Agenten mit Kontext** – Issue-Text, relevante Entscheidungen anderer, wer an verwandten Issues arbeitet (knapp, begrenzt).
4. **Agenten melden automatisch, woran sie arbeiten** – überwiegend über Hooks (zwangsläufig), ergänzt um explizite Meldungen für Entscheidungen und eine Abschluss-Zusammenfassung.
5. **Menschen ohne Agenten sind auch sichtbar** – über Git- und GitHub-Aktivität.
6. **Ausnahmen fallen auf** – festhängende Agenten (Fehlerschwellen), Fragen, wartende Freigaben landen in „Action required“.
7. **Nachhaken bei fremden Agenten** – je nach erlaubter Stufe: Nachricht schicken, Freigabe erteilen, pausieren. Jeder Eingriff wird mit Namen protokolliert.

## Was das Projekt ausdrücklich NICHT ist

- **Kein autonomer Agenten-Schwarm.** Agenten verhandeln nicht selbstständig untereinander; Überschneidungen werden früh angezeigt (ADR 0004), Entscheidungen trifft im Zweifel ein Mensch. Begründung: Forschung (CooperBench) zeigt, dass Agenten untereinander schlecht koordinieren.
- **Kein Ersatz für GitHub.** Code, Issues und PRs bleiben in GitHub; das Dashboard ist eine Sicht und Koordinationsschicht darüber.
- **Keine eigene Agenten-Harness.** Agenten laufen weiter in Claude Code auf den Laptops der Personen, mit deren eigenem Abo.
- **Keine Chat-Plattform** (kein eigenes Discord/Slack).
- **Zunächst kein Produkt.** Es ist ein internes Werkzeug und Forschungs-/Lernprojekt. Ob daraus ein Produkt wird, entscheidet sich erst nach den Messungen und nur, wenn andere Teams aktiv danach fragen.
- **Keine Überwachung von Personen.** Keine Ranglisten, keine Einzelbewertungen; Auswertungen nur auf Team-Ebene.

## Leitprinzipien

1. **Automatisch statt Handarbeit** – was Menschen pflegen müssen, veraltet nach zwei Wochen.
2. **Wenig Rauschen** – das Dashboard zeigt Ausnahmen, nicht jeden Schritt (siehe `03_Anforderungen.md`).
3. **Erst messen, dann bauen** – Phase 0 vergleicht mit der stärksten günstigen Alternative.
4. **So einfach wie möglich** – eine Sprache, eine Laufzeit, wenige Abhängigkeiten.
5. **Der Server darf nie allein etwas erlauben** – Sicherheitsgrundsatz (siehe `04_Architektur.md`).
6. **Fokus** – jede neue Idee wird gegen die Leitfrage geprüft; alles andere kommt auf die Später-Liste.

## Erfolgsbild

Nach Phase 3 kann jede Person im Team in unter einer Minute beantworten „Wer arbeitet gerade woran, und wo hakt es?“, ohne jemanden zu fragen – und die Messung zeigt gegenüber Phase 0 weniger Koordinationsnachrichten, ohne mehr Konflikte oder doppelte Arbeit.

## Einordnung

- **Als Lern-, Lebenslauf- und Forschungsprojekt:** hoher Wert, unabhängig vom Ergebnis.
- **Als Produkt:** unsicher. Es gibt mehrere ähnliche Tools (Thenvoi/Band, agentmash, Switchman, reflectt, Cursor Multiplayer, Linear Agents). Der mögliche Unterschied: automatische Erfassung über Personen und Agenten hinweg plus Nachhaken über Personengrenzen.
