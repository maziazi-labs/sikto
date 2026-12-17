#!/usr/bin/env node
/**
 * Purity guard for `@sikto/ui`.
 *
 * The package must stay bundleable into a browser-only bundle (TanStack Start
 * SSR, a static Vite SPA, and a Tauri v2 static bundle). Therefore the runtime
 * sources are forbidden from importing server/host-only entry points:
 *
 *   - `@tanstack/react-start`  (TanStack Start server runtime)
 *   - `convex/react`           (Convex React client)
 *   - `node:*`                 (Node built-ins)
 *
 * The check runs over `src/**` only; build tooling lives in `vite.*.ts` and
 * `scripts/**` where Node built-ins are expected.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceRoot = join(packageRoot, "src");

const FORBIDDEN = [
  { pattern: /from\s+["']@tanstack\/react-start["']/, label: "@tanstack/react-start" },
  { pattern: /from\s+["']convex\/react["']/, label: "convex/react" },
  { pattern: /from\s+["']node:/, label: "node:*" },
  { pattern: /require\(\s*["']node:/, label: "node:*" },
  { pattern: /from\s+["']@sikto\/core["']/, label: "@sikto/core (workspace coupling)" },
];

function collectFiles(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      out.push(...collectFiles(full));
    } else if (/\.(ts|tsx|css)$/.test(entry)) {
      out.push(full);
    }
  }
  return out;
}

const violations = [];
for (const file of collectFiles(sourceRoot)) {
  const contents = readFileSync(file, "utf8");
  for (const { pattern, label } of FORBIDDEN) {
    if (pattern.test(contents)) {
      violations.push(`${relative(packageRoot, file)} imports forbidden module ${label}`);
    }
  }
}

if (violations.length > 0) {
  console.error("Purity check failed:");
  for (const violation of violations) {
    console.error(`  - ${violation}`);
  }
  process.exit(1);
}

console.log(`Purity check passed: ${collectFiles(sourceRoot).length} source files import no host-only modules.`);
