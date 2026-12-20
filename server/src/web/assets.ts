// Bundles the React dashboard in memory at startup (Bun.build, no Vite – E10).
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import type { StaticAssets } from "./routes.ts";

const WEB_DIR = resolve(import.meta.dir, "../../web");

export const INDEX_HTML = `<!doctype html>
<html lang="de">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="dark">
<title>AI Melting Pot – Team-Dashboard</title>
<link rel="preload" href="/fonts/hanken-grotesk.woff2" as="font" type="font/woff2" crossorigin>
<link rel="stylesheet" href="/app.css">
</head>
<body>
<div id="root"></div>
<script type="module" src="/app.js"></script>
</body>
</html>`;

/** Self-hosted fonts (#5, SIL OFL, licenses next to them): the dashboard loads nothing from other hosts. */
export const FONT_FILES = ["hanken-grotesk.woff2", "jetbrains-mono.woff2"] as const;

export async function buildAssets(): Promise<StaticAssets> {
  const result = await Bun.build({
    entrypoints: [resolve(WEB_DIR, "main.tsx")],
    minify: true,
    target: "browser",
    define: { "process.env.NODE_ENV": '"production"' },
  });
  if (!result.success) throw new Error("dashboard build failed: " + result.logs.map((l) => l.message).join("; "));
  const fonts = Object.fromEntries(FONT_FILES.map((f) => [f, new Uint8Array(readFileSync(resolve(WEB_DIR, "fonts", f)))]));
  return { html: INDEX_HTML, js: await result.outputs[0]!.text(), css: readFileSync(resolve(WEB_DIR, "app.css"), "utf8"), fonts };
}
