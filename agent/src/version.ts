import { resolve } from "node:path";

declare const AMP_VERSION: string | undefined;

export const VERSION: string | null = typeof AMP_VERSION === "string" ? AMP_VERSION : null;

export function selfEntry(): string {
  return VERSION ? import.meta.path : resolve(import.meta.dir, "cli.ts");
}

export function sourceRepo(): string | null {
  return VERSION ? null : resolve(import.meta.dir, "..", "..");
}
