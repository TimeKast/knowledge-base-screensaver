// Bundles the standalone scenes into one classic script: file:// pages cannot load ES module chunks.
import { build } from "esbuild";
import { mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";

const here = path.dirname(fileURLToPath(import.meta.url));
const out = path.resolve(process.argv[2] ?? path.join(here, "../build/web"));
await mkdir(out, { recursive: true });

await build({
  entryPoints: [path.join(here, "main.ts")],
  outfile: path.join(out, "app.js"),
  bundle: true,
  format: "iife",
  platform: "browser",
  target: "safari17",
  minify: true,
  legalComments: "none",
  define: { "process.env.NODE_ENV": '"production"' },
  logLevel: "warning",
});

await writeFile(path.join(out, "index.html"), `<!doctype html>
<html lang="es">
<head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>Knowledge Base</title></head>
<body><script src="app.js"></script></body>
</html>
`);
console.log(`web bundle → ${out}`);
