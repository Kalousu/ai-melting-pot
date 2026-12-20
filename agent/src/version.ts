// Which connector is running (ADR 0003): a bundled release (AMP_VERSION set at build time) or the source in a clone.
import { resolve } from "node:path";

declare const AMP_VERSION: string | undefined;

/** "0.1.0" or "dev-<sha>" in a bundle built by `install`; null when running from source (`bun agent/src/cli.ts`). */
export const VERSION: string | null = typeof AMP_VERSION === "string" ? AMP_VERSION : null;

/** The file to start this connector again (hooks, MCP server, background flush). In a bundle every module shares its path. */
export function selfEntry(): string {
  return VERSION ? import.meta.path : resolve(import.meta.dir, "cli.ts");
}

/** The clone this code runs from; null in a bundle (it has no sources to build from). */
export function sourceRepo(): string | null {
  return VERSION ? null : resolve(import.meta.dir, "..", "..");
}
