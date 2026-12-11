// Spike 2 – throwaway. Measures wall-clock cost of one hook invocation (process start included).
// Usage: bun bench.ts [runs=50]
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { resolve } from "node:path";

const runs = Number(process.argv[2] ?? 50);
const bun = process.execPath;
const hook = resolve(import.meta.dir, "hook.ts");
const dir = mkdtempSync(`${tmpdir()}/spike-bench-`);
const port = 47811;
const stdin = JSON.stringify({
  session_id: "bench",
  hook_event_name: "PostToolUse",
  cwd: "/tmp",
  tool_name: "Bash",
  tool_input: { command: "echo hi" },
  tool_use_id: "toolu_bench",
});

async function time(cmd: string[], env: Record<string, string>): Promise<number[]> {
  const out: number[] = [];
  for (let i = 0; i < runs; i++) {
    const t = performance.now();
    const p = Bun.spawn(cmd, { stdin: new Blob([stdin]), stdout: "ignore", stderr: "inherit", env: { ...process.env, ...env } });
    await p.exited;
    out.push(performance.now() - t);
  }
  return out;
}
const pct = (xs: number[], p: number) => [...xs].sort((a, b) => a - b)[Math.min(xs.length - 1, Math.floor((p / 100) * xs.length))];
const fmt = (name: string, xs: number[]) =>
  console.log(`${name.padEnd(32)} p50 ${pct(xs, 50).toFixed(1).padStart(6)} ms   p95 ${pct(xs, 95).toFixed(1).padStart(6)} ms   max ${Math.max(...xs).toFixed(1).padStart(6)} ms`);

const base = { SPIKE_DIR: dir, SPIKE_LOG: "bench" };
console.log(`runs=${runs}, bun ${Bun.version}`);
fmt("baseline: /bin/true", await time(["/bin/true"], {}));
fmt("baseline: bun -e ''", await time([bun, "-e", ""], {}));
fmt("hook, log to file only", await time([bun, hook, "PostToolUse"], { ...base, SPIKE_MODE: "log" }));

let received = 0;
const server = Bun.serve({ port, fetch: async (req) => { await req.text(); received++; return new Response("ok"); } });
fmt("hook, POST to local relay", await time([bun, hook, "PostToolUse"], { ...base, SPIKE_MODE: "http", SPIKE_PORT: String(port) }));
server.stop(true);
console.log(`  relay received ${received} events`);

fmt("hook, relay down -> outbox", await time([bun, hook, "PostToolUse"], { ...base, SPIKE_MODE: "http-down", SPIKE_PORT: String(port) }));
const outbox = (await Bun.file(`${dir}/logs/outbox.jsonl`).text()).trim().split("\n").length;
console.log(`  outbox lines: ${outbox}`);
