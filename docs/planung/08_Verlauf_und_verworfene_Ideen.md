# 08 – Verlauf und verworfene Ideen (nur Hintergrund, nicht verbindlich)

Diese Datei erklärt, wie die Idee entstanden ist und warum vieles bewusst verworfen oder verschoben wurde. **Nichts davon umsetzen, solange es nicht ausdrücklich wieder aufgenommen wird.** Sie soll verhindern, dass verworfene Ideen versehentlich zurückkommen.

## Chronologie (10.–11.12.2026)

1. **Ausgangsfrage:** Gibt es ein Framework, mit dem zwei Claude-Agenten an verschiedenen Standorten sich auf einem Repo koordinieren? → Erkenntnis: Zwei Instanzen haben keinen direkten Draht; Koordination braucht immer ein gemeinsames Medium (Git-Repo, Issue-Tracker, Chat, Server).
2. **Marktlücke „Orchestrator as a Service“?** → Nein, Markt bereits besetzt (Thenvoi/Band, Pentagon, Cursor Multiplayer, Cognition, Microsoft, Augment, Open Source). Größerer Engpass ist menschliches Review.
3. **Thenvoi und CodeRabbit angesehen:** Thenvoi = Kommunikationsschicht für Agenten verschiedener Frameworks; nur das SDK ist MIT, die Plattform nicht → Forken bringt nichts. CodeRabbit = KI-Review, löst Koordination nicht.
4. **Eigenes Dashboard mit Assistent** für Kevin und Katrin, Steuerung per Discord, Agenten mit Persönlichkeit („wie ein Pokémon“), Grok-Companions als Vergleich.
5. **Sokratische Klärung der Idee:** Kern ist Monitoring und Überblick, technische Entscheidungen beim Agenten, Produktentscheidungen beim Menschen; feste Fehlerschwellen statt KI-Urteil; erst nur beobachten; Dashboard als Hülle (Harness), die Kontext liefert.
6. **Bestehende Beobachter gefunden:** AgentPulse, agents-observe, Mohano, ObservAgent – meist für eine Person. Entscheidung später: selbst bauen (E1).
7. **Ausleihen von Agenten, Team-Agenten, Remote-Agenten, API-Guthaben, Nutzungsbedingungen** geklärt (siehe unten).
8. **Katrins Findings** (Live-Kontextschicht: Relay, Channel-MCP, Claims, Sequenznummern) eingearbeitet, teils korrigiert.
9. **Architekturentscheidung V1** erstellt; Tech-Stack auf Bun/TypeScript reduziert.
10. **Kontext geschärft:** eigentlicher Schmerz ist ein **8-Personen-Uni-Team ohne Überblick** → Übersicht und Issue-Bezug nach vorn, automatische Zuordnung statt Branch-Disziplin, wenig Rauschen.
11. **Tailscale → öffentlicher HTTPS-Server**, Bedrohungsmodell, Forschungsfrage formuliert.

## Verworfen oder verschoben – mit Grund

| Idee | Status | Grund |
| --- | --- | --- |
| Orchestrator-Plattform als Produkt | Verworfen (vorerst) | Markt besetzt, leicht kopierbar; erst Nutzen im eigenen Team belegen |
| Thenvoi/Band forken | Verworfen | Nur SDK offen, Plattform nicht; Fork ohne Backend nutzlos |
| AgentPulse oder agents-observe forken | Verworfen (Referenz bleibt) | Für eine Person gebaut; Datenmodell für Identitäten, Claims, Rechte fehlt (E1) |
| Discord als Steuerung | Später | Kein Kernnutzen; Präsenz-Ansicht im Dashboard deckt „wer macht was“ ab |
| Agenten mit Persönlichkeit („Pokémon“) | Später | Unterhaltsam, aber kein Beitrag zur Leitfrage |
| Eigener Chat zwischen Menschen | Verworfen | Normaler Team-Chat reicht |
| Agent-zu-Agent-Verhandlung, Schiedsrichter-Agent | Später (Phase 4) | Agenten koordinieren untereinander schlecht (CooperBench); Schiedsrichter braucht API-Key; bis dahin entscheidet ein Mensch |
| Channel-Push als Hauptweg (Katrin) | Später (Phase 4) | Research Preview, nur mit Entwickler-Flag, nicht im Agent SDK; Hook-Pull reicht |
| Nachhaken nur als Nachricht (Katrin) | Ersetzt durch Rechte-Stufen (E7) | Kompromiss zwischen Katrin (nur Nachricht) und Kevin (direkte Freigaben) |
| Datei-Sperren (Claims mit 10 Minuten Lease) | Ersetzt durch Hinweis (E5, ADR 0004, 24.12.2026) | Jeder arbeitet auf einem eigenen Branch, Konflikte entstehen erst beim Merge. Eine kurze Sperre schützt davor nicht, eine lange hält alle auf |
| Hooks im Repo (`.claude/`) | Verworfen | Führt Code auf fremden Rechnern aus (E3) |
| Tailscale | Ersetzt durch öffentlichen HTTPS-Server (E11) | Nutzer sollen nichts installieren müssen; Webhooks möglich |
| Cloudflare Tunnel + Access | Nicht gewählt | Gute Alternative, aber Kevin bevorzugt öffentlichen Server |
| Rust für Backend oder Web-App | Verworfen | Zwei Sprachen, doppeltes Schema, wenig Nutzen bei geringer Last; höchstens später Connector in Rust |
| Hono, Drizzle, Vite, Docker | Weggelassen | Bun bringt das Nötige mit; Einfachheit |
| Desktop-App | Später (Phase 4) | Gute Ergänzung (Menüleiste, Benachrichtigungen, Connector eingebaut), aber Signieren/Updates kosten Arbeit |
| Eigene Agenten-Harness von Grund auf | Verworfen | Konkurrenz zu Claude Code/Codex; wenn nötig, Agent SDK nutzen |
| Ausleihen von Agenten | Später (Phase 4) | Nur mit API-Key erlaubt, nicht mit fremdem Abo. Prinzip: Agent-Konfiguration und Bezahlung trennen, „wer die Aufgabe stellt, zahlt“. Erlaubte Alternative ohne API-Key: „Aufgabe anbieten“ – die Besitzerin startet ihren Agenten selbst |
| Team-Agenten auf gemeinsamem Server | Später | Brauchen API-Key, eigenes Bot-Git-Konto, Sandbox |
| Remote-Agenten in Sandboxes | Später | Technisch Standard (Container, GitHub-App-Token, Branch, PR), Sandboxes kosten Cent-Beträge, Tokens sind teuer; anbieterneutral über eigene Sandbox (z. B. Cloudflare) statt Anbieter-Clouds |
| Multi-Agenten-Pool mit automatischer Verteilung | Später | Hohe Kosten, Konflikt- und Vertrauensprobleme; Datenmodell trennt Aufgabe/Agent/Person bereits |
| Andere Projektarten (Research) | Später | Kern ist neutral; Kennzahlen pro Projektart als Modul |
| Linear als Kontextschicht | Nicht gewählt | Abhängigkeit von Anbieter, der selbst in diese Richtung baut; austauschbare Kontextquelle vorziehen |
| Fremdes Abo-Kontingent nutzen | Verboten | Verstößt gegen Anthropics Bedingungen |
| Werbung „schönere UI, schneller“ als Hauptargument | Verworfen als Positionierung | Leicht kopierbar; Nutzen vorne, Qualität dahinter. Gutes Design bleibt wichtig für Akzeptanz |

## Wichtige Einsichten aus dem Gespräch

- „Gemeinsamer Kontext“ heißt nicht geteilte Kontextfenster, sondern ein gemeinsamer Speicher außerhalb der Agenten.
- Getrennte Branches/Worktrees verhindern Dateikollisionen, koordinieren aber nicht; Konflikte und Entscheidungs-Drift zeigen sich erst beim Merge.
- Der Wert des Systems bei 8 Personen liegt in **automatischer Erfassung** – klassische Boards scheitern an Handarbeit.
- Bei zwei Personen ist der Nutzen wahrscheinlich klein; bei 8 Personen plausibel, aber unbewiesen → messen.
- Was Menschen von Hand pflegen müssen (Branch-Namen, Status), funktioniert nicht zuverlässig – Agenten halten Regeln zuverlässiger ein, Hooks erfassen zwangsläufig.
- Lebenslauf: öffentlicher Code mit guter README und Demo wirkt stark; privat geht über Demo-Video, Projektseite, Artikel, Code auf Nachfrage. Ehrlich sagen, worauf man aufbaut.
