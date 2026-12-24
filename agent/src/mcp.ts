// `amp mcp` – local MCP server (stdio): publish_summary (E14) and publish_decision (E6).
// The tools do no network I/O: the PostToolUse hook sees their input and sends a sanitized
// summary.published or decision.published event with the right session id (ADR 0002, D1).
// They are offered only in team repos listed at install (D3, D18), so other projects never see them.
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { LIMITS } from "@amp/shared";
import { loadConfig } from "./config.ts";
import { repoInfo } from "./git.ts";
import { VERSION } from "./version.ts";

/** Claude Code starts MCP servers in the session directory and sets CLAUDE_PROJECT_DIR (checked with 2.1.346). */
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

export async function runMcp(): Promise<void> {
  const server = new McpServer({ name: "amp", version: VERSION ?? "clone" });
  if (teamToolsOffered()) registerTeamTools(server);
  await server.connect(new StdioServerTransport());
}
