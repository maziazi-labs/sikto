#!/usr/bin/env node
/**
 * Inlines the self-hosted IBM Plex font files referenced by `dist/styles.css`.
 *
 * `tailwindcss` writes `@font-face` rules with `url(./files/...)` but does not
 * copy the files into `dist`, and `sikto demo` copies only `dist/styles.css`.
 * Replacing the URLs with data URIs keeps the packaged stylesheet self-contained
 * so the demo works offline.
 */
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const cssPath = join(packageRoot, "dist", "styles.css");
const fontDirs = ["ibm-plex-sans", "ibm-plex-mono"].map((name) =>
  join(packageRoot, "node_modules", "@fontsource", name, "files"),
);

let inlined = 0;
const css = readFileSync(cssPath, "utf8");
const next = css.replace(
  /url\(\s*["']?\.?\/?files\/([^"')]+)["']?\s*\)/g,
  (match, file) => {
    const fontPath = fontDirs.map((dir) => join(dir, file)).find(existsSync);
    if (!fontPath) return match;
    inlined += 1;
    const base64 = readFileSync(fontPath).toString("base64");
    return `url(data:font/woff2;base64,${base64})`;
  },
);

if (inlined === 0) {
  console.error("No @fontsource font URLs found in dist/styles.css.");
  process.exit(1);
}

writeFileSync(cssPath, next, "utf8");
console.log(`Inlined ${inlined} font files into dist/styles.css.`);
