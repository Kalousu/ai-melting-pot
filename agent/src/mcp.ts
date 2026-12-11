// `amp mcp` – local MCP server (stdio). Phase 1: only publish_summary (E14).
// The tool itself does no network I/O: the PostToolUse hook sees its input and sends
// a sanitized summary.published event with the right session id.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";

export async function runMcp(): Promise<void> {
  const server = new McpServer({ name: "amp", version: "0.1.0" });
  server.registerTool(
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
