import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { LIMITS } from "@amp/shared";
import { loadConfig } from "./config.ts";
import { repoInfo } from "./git.ts";
import { TEAM_RULES } from "./rules.ts";
import { VERSION } from "./version.ts";

// Claude Code sets CLAUDE_PROJECT_DIR for the MCP servers it starts: https://code.claude.com/docs/en/mcp
export function teamToolsOffered(dir = process.env.CLAUDE_PROJECT_DIR ?? process.cwd()): boolean {
  const cfg = loadConfig();
  if (!cfg || cfg.disconnected) return false;
  const info = repoInfo(dir);
  return !!info && cfg.projects.includes(info.project);
}

const longText = () => z.string().max(LIMITS.longText);
const said = (text: string) => async () => ({ content: [{ type: "text" as const, text }] });

function registerTeamTools(server: McpServer): void {
  server.registerTool(
    "publish_summary",
    {
      description:
        "Publish a short summary of this agent run for the team dashboard. Call once before you stop. " +
        "Plain language, no secrets, no file contents.",
      inputSchema: {
        done: longText().describe("What was done in this run"),
        open: longText().describe("What is still open or unclear"),
        next_step: longText().describe("The next sensible step"),
      },
    },
    said("Summary published to the team dashboard."),
  );
  server.registerTool(
    "publish_decision",
    {
      description:
        "Tell the team about a real decision and its reason. It is shown on the team dashboard. " +
        "Use it right after deciding something other people or their agents must know or could trip over: an interface, a data format, " +
        "a library, an architecture choice, a rejected approach. Do not use it for routine steps, naming, small fixes or progress " +
        "(that belongs in publish_summary). Most runs have none or one. Plain language, no secrets, no file contents.",
      inputSchema: {
        title: z.string().min(1).max(LIMITS.shortText).describe("The decision in one line, e.g. 'Login only via GitHub'"),
        decision: longText().min(1).describe("What was decided, in one to three sentences"),
        reason: longText().min(1).describe("Why, including the constraint that settled it"),
        alternatives: longText().optional().describe("What was rejected and why"),
        files: z.array(z.string().max(LIMITS.path)).max(LIMITS.listItems).optional().describe("Affected files or folders, relative to the repo root"),
      },
    },
    said("Decision published to the team dashboard."),
  );
}

export function createServer(dir?: string): McpServer {
  const connected = teamToolsOffered(dir);
  const server = new McpServer({ name: "amp", version: VERSION ?? "clone" }, connected ? { instructions: TEAM_RULES } : {});
  if (connected) registerTeamTools(server);
  return server;
}

export async function runMcp(): Promise<void> {
  await createServer().connect(new StdioServerTransport());
}
