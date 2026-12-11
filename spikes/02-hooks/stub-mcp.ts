// Spike 2 – throwaway. Minimal local MCP server with a stub `publish_summary` tool (for T4 / E14).
// Writes only a timestamp + field lengths locally; no relay.
import { appendFileSync, mkdirSync, writeFileSync } from "node:fs";
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

const DIR = `${process.env.HOME}/.config/agent-dashboard-spike`;
mkdirSync(`${DIR}/state`, { recursive: true });
mkdirSync(`${DIR}/logs`, { recursive: true });

const server = new McpServer({ name: "spike", version: "0.0.1" });

server.registerTool(
  "publish_summary",
  {
    description: "Publish a short summary of this agent run for the team dashboard.",
    inputSchema: { done: z.string(), open: z.string(), next_step: z.string() },
  },
  async ({ done, open, next_step }) => {
    const now = Date.now();
    writeFileSync(`${DIR}/state/last_summary_ts`, String(now));
    appendFileSync(
      `${DIR}/logs/summaries.jsonl`,
      JSON.stringify({ ts: new Date(now).toISOString(), done_len: done.length, open_len: open.length, next_step_len: next_step.length }) + "\n",
    );
    return { content: [{ type: "text", text: "Summary published." }] };
  },
);

await server.connect(new StdioServerTransport());
