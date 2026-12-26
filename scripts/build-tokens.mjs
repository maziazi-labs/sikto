#!/usr/bin/env node
/**
 * Generates `packages/ui/src/tokens.css` from `design/tokens.json`.
 *
 * The design tokens are W3C DTCG: nested groups whose leaves carry `$type`
 * and `$value`. Every leaf becomes a `--ds-<group>-<name>` CSS variable inside
 * Tailwind v4's `@theme` block, plus a namespaced alias so Tailwind can build
 * utilities (`bg-surface-canvas`, `text-body`, `rounded-control`, ...).
 *
 * Usage:
 *   node scripts/build-tokens.mjs           # write packages/ui/src/tokens.css
 *   node scripts/build-tokens.mjs --check   # exit 1 if the file is out of date
 */
import { readFileSync, writeFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

const repoRoot = fileURLToPath(new URL("..", import.meta.url));
const tokensFile = `${repoRoot}design/tokens.json`;
const outputFile = `${repoRoot}packages/ui/src/tokens.css`;

/** Top-level token group → Tailwind v4 theme namespace. */
const THEME_NAMESPACE = {
  surface: "color",
  line: "color",
  ink: "color",
  role: "color",
  font: "font",
  text: "text",
  radius: "radius",
  spacing: "spacing",
  duration: "duration",
  easing: "ease",
};

const COLOR_GROUPS = new Set(["surface", "line", "ink", "role"]);

function aliasFor(path) {
  const [group, ...rest] = path;
  const namespace = THEME_NAMESPACE[group];
  if (!namespace) return undefined;
  return (
    COLOR_GROUPS.has(group)
      ? [namespace, group, ...rest]
      : [namespace, ...rest]
  ).join("-");
}

function flatten(node, path = []) {
  const leaves = [];
  for (const [key, value] of Object.entries(node)) {
    if (key.startsWith("$")) continue;
    const next = [...path, key];
    if (value && typeof value === "object" && "$value" in value) {
      leaves.push({ path: next, type: value.$type, value: value.$value });
    } else if (value && typeof value === "object") {
      leaves.push(...flatten(value, next));
    }
  }
  return leaves;
}

function formatValue({ path, type, value }) {
  if (type === "fontFamily" && Array.isArray(value)) {
    return value
      .map((family) => (/\s/.test(family) ? `"${family}"` : family))
      .join(", ");
  }
  if (type === "cubicBezier" && Array.isArray(value)) {
    return `cubic-bezier(${value.join(", ")})`;
  }
  if (value && typeof value === "object" && "value" in value && "unit" in value) {
    return `${value.value}${value.unit}`;
  }
  if (typeof value === "string" || typeof value === "number") {
    return String(value);
  }
  throw new Error(
    `Unsupported token value at ${path.join(".")}: ${JSON.stringify(value)}`,
  );
}

function generate(tokens) {
  const leaves = flatten(tokens);
  const lines = [
    "/* Generated from design/tokens.json by scripts/build-tokens.mjs. Do not edit by hand. */",
    "/* Run `node scripts/build-tokens.mjs` after changing design/tokens.json. */",
    "@theme static {",
  ];

  let lastGroup = "";
  for (const leaf of leaves) {
    const [group] = leaf.path;
    if (group !== lastGroup) {
      lines.push(`  /* ${group} */`);
      lastGroup = group;
    }
    lines.push(`  --ds-${leaf.path.join("-")}: ${formatValue(leaf)};`);
  }

  lines.push("", "  /* Tailwind v4 namespace aliases */");
  for (const leaf of leaves) {
    const alias = aliasFor(leaf.path);
    if (!alias) continue;
    const token = leaf.path.join("-");
    lines.push(`  --${alias}: var(--ds-${token});`);
  }

  lines.push("}");
  return `${lines.join("\n")}\n`;
}

const tokens = JSON.parse(readFileSync(tokensFile, "utf8"));
const expected = generate(tokens);

if (process.argv.includes("--check")) {
  let current = "";
  try {
    current = readFileSync(outputFile, "utf8");
  } catch {
    current = "";
  }
  if (current !== expected) {
    console.error(
      "packages/ui/src/tokens.css is out of date. Run `node scripts/build-tokens.mjs`.",
    );
    process.exit(1);
  }
  console.log("packages/ui/src/tokens.css is up to date.");
  process.exit(0);
}

writeFileSync(outputFile, expected, "utf8");
console.log(`Wrote packages/ui/src/tokens.css.`);
