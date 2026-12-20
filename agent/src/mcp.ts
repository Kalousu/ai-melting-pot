// `amp mcp` – local MCP server (stdio). Phase 1: only publish_summary (E14).
// The tool itself does no network I/O: the PostToolUse hook sees its input and sends
// a sanitized summary.published event with the right session id.
// The tool is offered only in team repos listed at install (D3), so other projects never see it.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { loadConfig } from "./config.ts";
import { repoInfo } from "./git.ts";
import { VERSION } from "./version.ts";

/** Claude Code starts MCP servers in the session directory and sets CLAUDE_PROJECT_DIR (checked with 2.1.346). */
export function summaryToolOffered(dir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd()): boolean {
  const cfg = loadConfig();
  if (!cfg || cfg.disconnected) return false;
  const info = repoInfo(dir);
  return !!info && cfg.projects.includes(info.project);
}

export async function runMcp(): Promise<void> {
  const server = new McpServer({ name: "amp", version: VERSION ?? "clone" });
  if (summaryToolOffered()) server.registerTool(
    "publish_summary",
    {
      description:
        "Publish a short summary of this agent run for the team dashboard. Call once before you stop. " +
        "Plain language, no secrets, no file contents.",
      inputSchema: {
        done: z.string().max(2000).describe("What was done in this run"),
        open: z.string().max(2000).describe("What is still open or unclear"),
        next_step: z.string().max(2000).describe("The next sensible step"),
      },
    },
    async () => ({ content: [{ type: "text", text: "Summary published to the team dashboard." }] }),
  );
  await server.connect(new StdioServerTransport());
}
