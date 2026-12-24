# 07 – Risiken und offene Entscheidungen

## Risiken

| Risiko | Wirkung | Gegenmaßnahme |
| --- | --- | --- |
| **Fokusverlust / Scope Creep** | Projekt wird nie fertig | Leitfrage als Filter; Später-Liste; festes Zeitbudget; Abbruchkriterien vorab |
| Nutzen bei sauberer Aufgabenteilung klein | Bau lohnt sich nicht | Phase 0 misst gegen GitHub Projects + MCP + CLAUDE.md-Regeln |
| Channels ändern sich oder verschwinden (Preview) | Push und Freigabe-Relay fallen weg | Hook-Pull und `PermissionRequest`-Hook als Rückfallebene; Channels erst Phase 4 fest |
| Hooks bremsen jeden Werkzeugaufruf | Agenten spürbar langsamer | Spike 2 misst; Senden ohne Warten; Pull gedrosselt (10–20 s) |
| Agent hält sich nicht an `publish_decision` | Warum fehlt im Protokoll | Regel in `CLAUDE.md`; Fehlen sichtbar machen statt erzwingen; Zusammenfassung per Stop-Hook erzwingen |
| Hinweise auf Überschneidungen werden ignoriert oder nerven | Merge-Konflikte wie bisher, Rauschen | Pro Sitzung und Datei nur ein Hinweis; Hinweise und Merge-Konflikte messen (ADR 0004) |
| Eingriffe in fremde Agenten | Missbrauch oder Fehlbedienung | Rechte-Stufen, Protokoll mit Namen, Standard „Nachrichten“ |
| Daten auf dem Server | Code-Ausschnitte und Befehle liegen dort | HTTPS, Login nur für freigeschaltete GitHub-Konten, gekürzte Payloads, Secrets entfernen, Aufbewahrung begrenzen |
| **Server öffentlich erreichbar und übernommen** | Prompt Injection in alle Agenten, gefälschte Freigaben, Datenabfluss | Connector nimmt nur Einschränkungen an; signierte Freigaben (E16); lokale Verbote; Tokens gehasht und sperrbar; Rate-Limits; frischer Login für Freigaben; Webhook-Signaturen; Updates, Backups; keine Updates vom Server |
| Gefühl von Überwachung im Team | Einzelne machen nicht mit, Übersicht lückenhaft | Freiwillig, transparent, keine Prompt-Texte, nur Team-Auswertungen, keine Ranglisten |
| Einrichtung zu aufwendig | Nicht alle 8 installieren es | Ein Befehl; Einladung per Link; GitHub-Login |
| Falsche Issue-Zuordnung | Übersicht zeigt Falsches, verliert Vertrauen | Korrektur mit einem Klick; Zuordnungsquote als Kennzahl |
| Token-Mehrverbrauch durch Koordination | Abo-Kontingent schneller aufgebraucht | Kurze typisierte Meldungen, Filter, Obergrenzen (A5), messen |
| Große Anbieter bauen es ein | Eigenes Tool überflüssig | Als Lern-/Forschungsprojekt verstehen; Produktentscheidung erst nach Messung |
| Nutzungsbedingungen | Konto-Sperre bei Abo-Missbrauch | Nie fremdes Abo nutzen; Server nur mit API-Key (E12) |

## Offen – vor dem Go zu klären

- [ ] Katrin stimmt den Rechte-Stufen (E7) zu.
- [ ] Forschungsfrage (geschärfte Fassung) und Hypothese mit dem Team bestätigen.
- [ ] Zeitbudget für Spikes bis Phase 3 festlegen.
- [ ] Alle 8 stimmen der Teilnahme und der Messung zu.
- [x] VPS auswählen: Hetzner, Relay läuft seit 12.12.2026.
- [x] Aufbewahrungsdauer der Ereignisse: 90 Tage (ADR 0002, D11).
- [x] Vor dem Probelauf: Transkript-Fehlererkennung mit aktueller Claude-Code-Version prüfen (ADR 0002, D4; Issue #3). Geprüft am 20.12.2026 mit 2.1.351, Subagenten-Lücke behoben (Nachtrag in ADR 0002).
- [x] Dashboard-Design überarbeiten (Issue #5); 04 verlangt gutes Aussehen für die Akzeptanz. Umgesetzt mit PR #35.
- [x] Domain für das Dashboard festlegen und eine GitHub-OAuth-App anlegen (12.12.2026).
- [x] Wer stellt den GitHub-Token (nur Leserechte, nur dieses Repo) aus? Kevin (12.12.2026).
- [ ] E16 (signierte Freigaben) annehmen oder ablehnen.
- [ ] Subagents: melden unter der Identität des Hauptagenten, mit `agent_id` aus den Hook-Daten (Vorschlag bestätigen).
- [ ] Verhalten bei Relay-Ausfall: Dateiänderungen laufen immer weiter (ADR 0004). Für Phase 3 noch zu bestätigen: Eingriffe sind dann gesperrt (Katrins Vorschlag).
- [ ] Arbeitsvertrag/Uni-Regeln zu Nebenprojekten und Rechten am Code prüfen, falls relevant.
- [ ] Repo zunächst privat (Organisation von Anfang an empfohlen); Lizenz erst beim Veröffentlichen wählen (MIT für Lern-/Lebenslaufprojekt; AGPL oder FSL, falls Produkt denkbar). Bei Basis auf AgentPulse: MIT-Hinweis erhalten; ein über den Fork-Knopf erstellter Fork eines öffentlichen Repos kann nicht privat sein.
