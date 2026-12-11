// Spike 2 – throwaway. Writes spike-only settings + MCP config OUTSIDE the repo.
// Usage: bun setup.ts [mode]   (mode: log | t1 | t2 | t4, default log)
// Active only when claude is started with
//   --settings ~/.config/agent-dashboard-spike/settings.json
//   --mcp-config ~/.config/agent-dashboard-spike/mcp.json --strict-mcp-config
import { mkdirSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

const DIR = `${process.env.HOME}/.config/agent-dashboard-spike`;
const here = import.meta.dir;
const bun = process.execPath;
const hook = resolve(here, "hook.ts");
const mode = process.argv[2] ?? "log";

const events = [
  "SessionStart",
  "UserPromptSubmit",
  "PreToolUse",
  "PostToolUse",
  "PostToolUseFailure",
  "Stop",
  "SubagentStart",
  "SubagentStop",
  "SessionEnd",
  "PermissionDenied",
];

const hooks: Record<string, unknown> = {};
for (const e of events) {
  hooks[e] = [{ hooks: [{ type: "command", command: `${bun} ${hook} ${e}`, timeout: 10 }] }];
}

mkdirSync(`${DIR}/logs`, { recursive: true });
mkdirSync(`${DIR}/state`, { recursive: true });
writeFileSync(`${DIR}/settings.json`, JSON.stringify({ hooks }, null, 2));
writeFileSync(
  `${DIR}/mcp.json`,
  JSON.stringify(
    { mcpServers: { spike: { command: bun, args: [resolve(here, "stub-mcp.ts")] } } },
    null,
    2,
  ),
);
writeFileSync(`${DIR}/mode`, mode);
console.log(`spike settings written to ${DIR} (mode=${mode})`);
