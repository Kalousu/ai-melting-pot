// Spike 2 – throwaway. Removes the spike settings (keeps logs unless --all).
import { rmSync } from "node:fs";

const DIR = `${process.env.HOME}/.config/agent-dashboard-spike`;
if (process.argv.includes("--all")) {
  rmSync(DIR, { recursive: true, force: true });
} else {
  for (const f of ["settings.json", "mcp.json", "mode", "state"]) rmSync(`${DIR}/${f}`, { recursive: true, force: true });
}
console.log(`spike settings removed from ${DIR}`);
