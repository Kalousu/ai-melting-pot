import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { LIMITS } from "@amp/shared";
import { loadConfig } from "./config.ts";
import { repoInfo } from "./git.ts";
import { TEAM_RULES } from "./rules.ts";
import { teamStateText } from "./team-state.ts";
import { VERSION } from "./version.ts";

// Claude Code sets CLAUDE_PROJECT_DIR for the MCP servers it starts: https://code.claude.com/docs/en/mcp
const projectDir = () => process.env.CLAUDE_PROJECT_DIR ?? process.cwd();

export function teamToolsOffered(dir = projectDir()): boolean {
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
  server.registerTool(
    "ask",
    {
      description:
        "Ask the team or one teammate a question. A person answers it on the team dashboard, maybe much later. " +
        "Use it for something only a teammate can know and that is not in the repo, the issue or get_state, for example why something was built that way. " +
        "Do not use it for what your own user decides, for permissions, or for progress. One question per call, understandable without this conversation. " +
        "Plain language, no secrets, no file contents.",
      inputSchema: {
        question: longText().min(1).describe("The question with the context needed to answer it"),
        to: z.string().max(LIMITS.shortText).optional().describe("Name of the teammate who knows it. Leave it out to ask the whole team"),
      },
    },
    said(
      "The question is on the team dashboard. The answer comes as a note at a later step of this session, or to the next session on this issue. " +
        "Go on with work that does not depend on it. If nothing is left, stop and tell the user what you are waiting for. Do not wait in a loop.",
    ),
  );
  server.registerTool(
    "get_state",
    {
      description:
        "Read the current state of the team from the team dashboard: who works on what, open questions, decisions with their reasons, and files that are also changed on other open branches. " +
        "Use it before planning a larger change or when a note named a decision only by its title. It changes nothing.",
      inputSchema: {
        scope: z.enum(["issue", "files", "team"]).describe("issue: everything about one issue. files: decisions and other open branches for these files. team: who works on what, all decisions and open questions"),
        issue: z.number().int().positive().optional().describe("Issue number for scope issue. Default: the issue of the current branch"),
        files: z.array(z.string().max(LIMITS.path)).max(LIMITS.listItems).optional().describe("Files or folders for scope files, relative to the repo root"),
      },
    },
    async (ask) => ({ content: [{ type: "text" as const, text: await teamStateText(projectDir(), ask) }] }),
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
