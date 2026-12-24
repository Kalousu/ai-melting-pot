// V3 (ADR 0001): some tool failures reach no hook (e.g. Edit "String to replace not found",
// permission denials). They do appear in the transcript as tool_result with is_error=true.
// Reads the transcript incrementally from a byte offset; only error text is extracted.
import { openSync, readSync, closeSync, fstatSync } from "node:fs";

export type TranscriptFailure = { tool_use_id: string; tool: string; error: string };

const MAX_CHUNK = 4 * 1024 * 1024;
const USER_ABORT = /doesn't want to proceed|Request interrupted|interrupted by user/i;

export function scanTranscript(
  path: string,
  offset: number,
  toolNames: Record<string, string>,
): { failures: TranscriptFailure[]; offset: number } {
  let fd: number;
  try {
    fd = openSync(path, "r");
  } catch {
    return { failures: [], offset };
  }
  try {
    const size = fstatSync(fd).size;
    const wasRewritten = offset > size;
    if (wasRewritten) offset = 0;
    const len = Math.min(size - offset, MAX_CHUNK);
    if (len <= 0) return { failures: [], offset };
    const buf = Buffer.alloc(len);
    readSync(fd, buf, 0, len, offset);
    const lastNl = buf.lastIndexOf(0x0a);
    if (lastNl < 0) return { failures: [], offset: len === MAX_CHUNK ? offset + len : offset };
    const text = buf.subarray(0, lastNl).toString("utf8");
    const failures: TranscriptFailure[] = [];

    for (const line of text.split("\n")) {
      const mayHoldToolBlock = line.includes('"tool_');
      if (!mayHoldToolBlock) continue;
      let d: { type?: string; message?: { content?: unknown } };
      try {
        d = JSON.parse(line);
      } catch {
        continue;
      }
      if (d.type !== "assistant" && d.type !== "user") continue;
      const content = d.message?.content;
      if (!Array.isArray(content)) continue;
      for (const c of content as Record<string, unknown>[]) {
        if (c.type === "tool_use" && typeof c.id === "string" && typeof c.name === "string") {
          toolNames[c.id] = c.name;
        } else if (c.type === "tool_result" && c.is_error === true && typeof c.tool_use_id === "string") {
          const error = resultText(c.content).replace(/<\/?tool_use_error>/g, "").trim();
          if (!error || USER_ABORT.test(error)) continue;
          failures.push({ tool_use_id: c.tool_use_id, tool: toolNames[c.tool_use_id] ?? "unknown", error });
        }
      }
    }
    return { failures, offset: offset + lastNl + 1 };
  } finally {
    closeSync(fd);
  }
}

function resultText(content: unknown): string {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((x) => (x && typeof x === "object" && (x as { type?: string }).type === "text" ? String((x as { text?: unknown }).text ?? "") : ""))
      .join("\n");
  }
  return "";
}

const MAX_SUBAGENT_BYTES = 32 * 1024 * 1024;

/** Whole transcript of a finished subagent (SubagentStop, #3): its hookless failures are only there. */
export function scanSubagentTranscript(path: string): TranscriptFailure[] {
  const names: Record<string, string> = {};
  const failures: TranscriptFailure[] = [];
  let offset = 0;
  while (offset < MAX_SUBAGENT_BYTES) {
    const r = scanTranscript(path, offset, names);
    failures.push(...r.failures);
    if (r.offset === offset) break;
    offset = r.offset;
  }
  return failures;
}
