# 06 – Technische Fakten und Quellen (Stand 11.12.2026)

Diese Fakten wurden gegen offizielle Dokumentation oder Primärquellen geprüft. Claude Code und die Preise ändern sich schnell – **vor Umsetzung erneut prüfen**.

## Claude Code Hooks
Quelle: https://code.claude.com/docs/en/hooks

- Ereignisse u. a.: `SessionStart`, `UserPromptSubmit`, `PreToolUse`, `PermissionRequest`, `PermissionDenied`, `PostToolUse`, `PostToolUseFailure`, `Notification`, `SubagentStart`, `SubagentStop`, `Stop`, `PreCompact`, `PostCompact`, `SessionEnd` (und weitere).
- Hook-Typen: `command`, `http`, `mcp_tool`, `prompt`, `agent` (agent experimentell).
- `PreToolUse` mit **Exit-Code 2 blockiert** den Werkzeugaufruf (stderr = Begründung). JSON-Ausgabe: `permissionDecision` = `allow` | `deny` | `ask` | `defer` (defer nur mit `-p`); `permissionDecisionReason`; `updatedInput`; `additionalContext` (= Text, der Claudes Kontext neben dem Werkzeugergebnis hinzugefügt wird).
- `PostToolUse` feuert **nur bei Erfolg**; `PostToolUseFailure` feuert bei Fehlern, mit Feldern `error`, `is_interrupt`, `duration_ms`, und kann `additionalContext` liefern.
- `PermissionRequest`: Entscheidung über `hookSpecificOutput.decision.behavior` = `allow` | `deny` (Exit 2 wird hier nicht als Entscheidung gelesen).
- `Stop`: Exit 2 verhindert das Aufhören und setzt die Unterhaltung fort.
- `SessionStart`-Matcher: `startup`, `resume`, `clear`, `compact`, `fork`.
- Gemeinsame Eingabefelder: `session_id`, `transcript_path`, `cwd`, `permission_mode`, `hook_event_name`, ggf. `agent_id`, `agent_type`; bei Werkzeug-Hooks `tool_name`, `tool_input`, `tool_use_id`.
- Standard-Timeout für `command`/`http`/`mcp_tool`: 600 s. Hook-Ausgaben sind auf 10.000 Zeichen begrenzt.
- **In Spike 2 geprüft (Claude Code 2.1.346, ADR 0001):** `SessionStart` spielt `additionalContext` ein (auch bei `resume`); `PreToolUse.additionalContext` wirkt vor dem nächsten Werkzeugaufruf; Stop-Hook mit `decision: block` + Feld `stop_hook_active` hält den Agenten zuverlässig für `publish_summary` an; Bun-Hook kostet ca. 15–20 ms pro Aufruf; fehlgeschlagene `Edit`-Aufrufe und abgelehnte Berechtigungen lösen keinen Hook aus; `PostToolUse` enthält `tool_response` (volle Ausgabe); Subagenten-Hooks tragen `agent_id`/`agent_type`; Branch steht in keinem Hook-Input.
- **Geprüft am 24.12.2026 (Claude Code 2.1.358, Haiku, #46):** MCP-Werkzeuge werden erst bei Bedarf geladen, der Agent kennt ihre Beschreibung vorher nicht. `publish_decision` rief er deshalb von sich aus nicht auf (0 von 1). Mit einem Satz in der Begründung des Stop-Hooks: 2 von 2, am Ende des Laufs. Mit einer Regel in der `CLAUDE.md`: 2 von 2, direkt nach der Entscheidung. Reine Tippfehler-Aufträge meldeten nie eine Entscheidung (0 von 3). Kleine Stichprobe.
- **Nicht geprüft:** genaues Verhalten des Terminals, während ein `PermissionRequest`-Hook lange wartet; interaktive Abbrüche (`is_interrupt`); `async: true` im echten Lauf.

## Eigenheiten, auf die der Code Rücksicht nimmt

Der Code enthält keine Kommentare. Äußere Zwänge, die man ihm nicht ansieht, stehen hier; wo es geht, sichert ein Test sie ab.

| Eigenheit | Wo im Code | Test |
| --- | --- | --- |
| Git unter Windows legt mit `checkout-index --prefix` keine Ordner an, wenn der Pfad Backslashes enthält (#6) | `agent/src/build.ts`, `forwardSlashes` | nur unter Windows wirksam |
| Unter Windows kann `HOME` auf einen anderen Ordner zeigen als das Benutzerverzeichnis (#6) | `agent/src/hook.ts`, `userHome` | – |
| Windows-Pfade kommen in vielen Schreibweisen vor: `C:\x`, `C:/x`, `/c/x` (Git Bash), `/mnt/c/x` (WSL), Kurzname (`LONGNA~1`), Claudes Projektordner. Jede kann den Benutzernamen enthalten (#6) | `agent/src/map.ts`, `windowsPathPattern` | ja, läuft auch unter Linux |
| Claude Code startet MCP-Server im Ordner der Sitzung und setzt `CLAUDE_PROJECT_DIR` (geprüft mit 2.1.346) | `agent/src/mcp.ts`, `teamToolsOffered` | – |
| `SessionStart` mit `compact` läuft im selben Prozess weiter; ein neuer MCP-Server ist dann noch nicht geladen (#3) | `agent/src/map.ts`, `isNewProcess` | ja |
| Fehlertexte von `Bash` beginnen mit „Exit code 1“, die Aussage steht in der zweiten Zeile | `server/web/lib.ts`, `firstTellingLine` | ja |
| SQLite wählt ohne `CROSS JOIN` eine Reihenfolge, die alle Ereignisse durchläuft | `server/src/views.ts`, `ISSUE_SCOPE` | ja (Abfrageplan) |
| SQLite vergibt die höchste `seq` erneut, wenn die letzte Zeile gelöscht wird; das neueste Ereignis bleibt deshalb immer erhalten (ADR 0001, V5) | `server/src/maintenance.ts`, `prune` | ja |
| Die Issue-Abfrage von GitHub liefert auch PRs; `updated_at` ändert sich auch durch spätere Kommentare | `server/src/github/`, `closedIssues` | ja |

## Channels (Research Preview)
Quellen: https://code.claude.com/docs/en/channels · https://code.claude.com/docs/en/channels-reference

- Ein Channel ist ein MCP-Server (stdio), der Ereignisse in eine **laufende** Session pusht (`notifications/claude/channel`, Capability `experimental['claude/channel']`).
- Authentifizierung: **claude.ai-Konto oder Console-API-Key** (Katrins Annahme „kein API-Key“ ist falsch).
- Eigene Channels stehen während der Preview nicht auf der Allowlist → Start mit `claude --dangerously-load-development-channels server:<name>` (nur interaktiv; mit `-p` oder im Agent SDK wird das Flag ignoriert).
- Pro/Max/Ultra: ohne Admin-Freischaltung nutzbar; Team/Enterprise: Owner muss Channels aktivieren.
- Ereignisse kommen nur an, solange die Session offen ist. Ist der Server nicht als Channel geladen, **verwirft Claude Code Ereignisse ohne Fehler**; es gibt keine Empfangsbestätigung.
- **Permission Relay:** Mit Capability `claude/channel/permission` leitet Claude Code Freigabe-Dialoge an den Channel weiter (`request_id` aus 5 Buchstaben, `tool_name`, `description`, `input_preview`); Antwort `behavior: allow|deny`. Terminal-Dialog bleibt offen, die **erste Antwort gilt**. Nur mit Absender-Prüfung verwenden.

## Agent SDK, Abo vs. API-Key, Rechtliches
Quellen: https://code.claude.com/docs/en/agent-sdk/overview · https://code.claude.com/docs/en/legal-and-compliance

- Agent SDK = Claude Codes Harness als Bibliothek (TypeScript, Python): Tools, Hooks, Berechtigungen, Sessions, MCP.
- Drittentwickler dürfen keinen claude.ai-Login anbieten und keine Anfragen über Free/Pro/Max-Zugangsdaten im Namen ihrer Nutzer leiten; Produkte (auch mit Agent SDK) nutzen API-Key-Authentifizierung. Agent SDK unterliegt den Commercial Terms.
- Claude Code in eigenen Produkten/Diensten (z. B. gehostete Sandboxes) erfordert die Commercial Terms.
- Abo-Login (OAuth) ist für die normale Nutzung von Claude Code und nativen Anthropic-Apps gedacht.
- **Folge:** Lokale Sessions mit eigenem Abo sind ok. Alles, was auf dem Server läuft oder Agenten für andere ausführt, braucht einen API-Key. Fremdes Abo-Kontingent nutzen ist nicht erlaubt.

## Cloud-Sessions, selbst gehostete Umgebungen
Quellen: https://code.claude.com/docs/en/self-hosted-environments · https://support.claude.com/en/articles/17152539

- Cloud-Sessions laufen auf Anthropic-Infrastruktur, sind in Pro/Max enthalten und teilen das Kontingent (keine separate VM-Gebühr).
- Selbst gehostete Umgebungen: öffentliche Beta nur für Team/Enterprise; Nutzung zählt gegen das Claude-Code-Kontingent der Organisation.
- Remote Control: lokale Session von anderen Geräten steuern; auch in Pro/Max/Ultra.

## API-Guthaben in Plänen
Quellen: https://support.claude.com/en/articles/17154008 · https://platform.claude.com/docs/about-claude/api-credits-for-subscribers

- Monatliches API-Guthaben: **Max 100 $, Ultra 200 $, Team 20 $ pro Standard-Platz / 100 $ pro Premium-Platz** (Team-Pool max. 500 $). **Pro hat keins.**
- Deckt Claude API, Managed Agents, Agent SDK, Playground – **nicht Claude Code**. Verfällt am Ende jedes Abrechnungszeitraums. Einlösen durch Verknüpfen einer Console-Organisation.

## Kosten
Quellen: https://platform.claude.com/docs/en/about-claude/pricing · https://code.claude.com/docs/en/costs · https://developers.cloudflare.com/containers/pricing/

- Claude Sonnet 5.5: 2 $ / 10 $ pro Mio. Input-/Output-Tokens. Opus 5.5: 4 $ / 20 $. Cache-Lesen deutlich günstiger.
- Anthropic-Durchschnitt Claude Code: ca. 13 $ pro Entwickler und aktivem Tag (90 % unter 30 $), ca. 150–250 $ pro Monat.
- Sandboxes (Beispiel Cloudflare): 0,000020 $ pro vCPU-Sekunde aktiver CPU, 0,0000025 $ pro GiB-Sekunde Speicher, 5 $/Monat Workers Paid → eine 30-Minuten-Agentenaufgabe ca. 2–3 Cent. **Tokens sind der Hauptkostenpunkt.**

## Projekte und Teilen in claude.ai
Quellen: https://support.claude.com/en/articles/9519189 · https://support.claude.com/en/articles/16762496 · https://support.claude.com/en/articles/9519177

- Projekte mit anderen teilen: nur Team/Enterprise; Chats im Projekt bleiben privat, bis man sie teilt.
- Chat mit bestimmten Personen teilen: alle Tarife; Eingeladene sehen einen Schnappschuss, können nicht antworten.
- Chat in ein Projekt verschieben: Pfeil neben dem Chat-Namen → „Add to project“.

## Bestehende Tools (Marktbild)

| Tool | Was es tut | Relevanz |
| --- | --- | --- |
| AgentPulse (github.com/jstuart0/agentpulse) | Live-Ansicht von Claude Code, Codex, Copilot CLI, OpenCode; Start/Steuerung von Claude Code und Codex; Relay pro Rechner an ein Dashboard; „Team Mode“ nur teilweise dokumentiert; MIT | Referenz; für eine Person gebaut, keine PR-/Issue-Kennzahlen, Eingriffe über Personengrenzen ungeklärt |
| agents-observe (github.com/simple10/agents-observe) | Claude-Code-Hooks, Server, React-Dashboard mit Replay; MIT | Referenz |
| Thenvoi / Band (band.ai) | „Slack für Agenten“: Räume, Identität, Governance; SDK (MIT) für LangGraph, Claude Agent SDK, Codex u. a.; A2A-Adapter | Plattform-Quellcode nicht offen; Kommunikationsschicht, kein Projekt-Dashboard |
| CodeRabbit | KI-Review für PRs (GitHub, GitLab, Azure DevOps, Bitbucket); Self-Hosting nur Enterprise | Löst Review, nicht Koordination |
| agentmash, Switchman, reflectt, agent-comms | Koordination mehrerer Coding-Agenten auf einem Repo | Direkte Wettbewerber für die Koordinationsschicht |
| Linear (Agents, Coding Sessions, MCP-Server) | Agenten als Teammitglieder, Issues zuweisen, Fortschritt sehen | Mögliche Kontextschicht, aber auch Konkurrent |

## Forschung und Praxisberichte

- CooperBench (arXiv 2601.13295, https://arxiv.org/abs/2601.13295): >600 kollaborative Coding-Aufgaben; kooperierende Agenten im Schnitt ca. 30 % schlechter als ein Agent allein. Benchmark MIT, Modi solo/coop/team, Docker-Backend, „flash“-Teilmenge mit 50 Paaren.
- Anthropic Multi-Agent Research: Agenten ca. 4×, Multi-Agenten-Systeme ca. 15× so viele Tokens wie Chats.
- Eric Provencher (OpenAI Codex): mehr als zwei parallele Sub-Agenten meist ohne Qualitätsgewinn („coordination tax“).
- Praxisberichte (dev.to, Hacker News, Blogs, 2026): gleiche Dateien überschrieben, Konflikte erst beim Merge, „agentic drift“, doppelte Arbeit, Mensch wird zur Koordinationsschicht.

## Nicht geprüft (vor Umsetzung klären)

- Kostenlose Tarife von Tailscale/Cloudflare (aktuell nicht mehr relevant, da öffentlicher Server).
- Funktionsumfang des GitHub-MCP-Servers im Detail.
- Ob Codex CLI vergleichbare Hooks hat.
- Ob persönliche Abos erlauben, dass andere Personen den eigenen lokalen Agenten über Nachrichten/Freigaben mitsteuern (Nachhaken) – vermutlich unkritisch, da die Session selbst normal beim Besitzer läuft; im Zweifel Anthropic fragen.
