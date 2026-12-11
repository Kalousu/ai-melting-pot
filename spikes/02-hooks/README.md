# Spike 2 – Hooks im Alltag (Wegwerf-Code)

Ergebnisse: `docs/adr/0001-spike-2-hooks-und-bun.md`. Nie aus echtem Code importieren.

Hooks liegen **nicht** im Repo und nicht in `~/.claude/settings.json`, sondern in
`~/.config/agent-dashboard-spike/` und sind nur aktiv, wenn man sie explizit lädt.

```bash
bun install
bun test                       # Bun-Funktionen (HTTP, WebSocket, SQLite, Bündeln)
bun bench.ts 50                # Latenz pro Hook-Aufruf
bun setup.ts <log|t1|t2|t4|t5> # Spike-Settings schreiben, Modus wählen

S=~/.config/agent-dashboard-spike
claude -p --settings $S/settings.json --mcp-config $S/mcp.json --strict-mcp-config \
  --allowedTools "Bash(echo *),mcp__spike__publish_summary" -- "<prompt>" < /dev/null
# Log: $S/logs/events.jsonl (keine Prompt-Texte, nur Feldnamen und gekürzte Werte)

bun teardown.ts [--all]        # Settings entfernen (--all: auch Logs)
```

Modi: `t1` SessionStart-Kontext · `t2` PreToolUse-Kontext · `t4` Stop-Hook verlangt `publish_summary` · `t5`/`log` nur protokollieren.
