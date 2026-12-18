#!/usr/bin/env node
/**
 * `packages/cli` must stay zero-native-dependency (no node-gyp builds), so
 * `npx sikto demo` works on any Node 22 install.
 */
import { readdirSync, readFileSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const packageRoot = fileURLToPath(new URL("..", import.meta.url));
const sourceRoot = join(packageRoot, "src");
const FORBIDDEN_MODULES = [
  "better-sqlite3",
  "sqlite3",
  "node-sqlite3",
  "node-gyp",
  "node-gyp-build",
  "bindings",
  "ffi-napi",
  "ref-napi",
  "keytar",
];
const FORBIDDEN_PATTERNS = [
  ...FORBIDDEN_MODULES.map((name) => ({
    label: name,
    pattern: new RegExp(`(?:from\\s+|require\\(\\s*)["']${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}["']`),
  })),
  { label: "node:sqlite", pattern: /from\s+["']node:sqlite["']|require\(\s*["']node:sqlite["']/ },
];

function walk(dir) {
  const out = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) out.push(...walk(full));
    else if (entry.endsWith(".ts") || entry.endsWith(".tsx")) out.push(full);
  }
  return out;
}

const violations = [];
for (const file of walk(sourceRoot)) {
  const contents = readFileSync(file, "utf8");
  for (const { label, pattern } of FORBIDDEN_PATTERNS) {
    if (pattern.test(contents)) {
      violations.push(`${relative(packageRoot, file)} imports forbidden native module ${label}`);
    }
  }
}

const manifest = JSON.parse(readFileSync(join(packageRoot, "package.json"), "utf8"));
for (const name of Object.keys(manifest.dependencies ?? {})) {
  if (FORBIDDEN_MODULES.includes(name)) {
    violations.push(`package.json declares native dependency ${name}`);
  }
}
if (manifest.gypfile === true) {
  violations.push("package.json must not declare a gypfile build");
}

if (violations.length > 0) {
  console.error("Zero-native check failed:");
  for (const violation of violations) console.error(`  - ${violation}`);
  process.exit(1);
}

console.log(
  `Zero-native check passed: ${walk(sourceRoot).length} CLI source files import only pure JS/Node built-ins.`,
);
