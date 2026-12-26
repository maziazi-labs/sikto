#!/usr/bin/env node
/**
 * Writes design/html/ from design/app.figcraft: one page per screen, with the
 * class names of packages/ui/src/tokens.css. Never changes the design file.
 *
 * Usage: node scripts/build-design-html.mjs
 * Needs figcraft-cli (set FIGCRAFT_CLI when it is not on the PATH).
 */
import { execFileSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const DESIGN = join(ROOT, "design/app.figcraft");
const OUT = join(ROOT, "design/html");
const CLI = process.env.FIGCRAFT_CLI ?? "figcraft-cli";
const TMP = mkdtempSync(join(tmpdir(), "sikto-design-"));

const cli = (...args) =>
  execFileSync(CLI, args, { encoding: "utf8", maxBuffer: 1 << 29, stdio: ["ignore", "pipe", "inherit"] });

/* ---------- the design file ---------- */

cli("convert", DESIGN, join(TMP, "doc.json"));
const { nodes } = JSON.parse(readFileSync(join(TMP, "doc.json"), "utf8"));
const node = (id) => nodes[String(id)];
const source = (n) => (n?.mirror && n.source != null ? node(n.source) : undefined);

/** A copy of a component stores only what differs, so look it up in the original. */
function inherited(n, key) {
  for (let at = n; at; at = source(at)) if (at[key] !== undefined) return at[key];
  return undefined;
}

function componentOf(n) {
  const id = n.kind?.type === "instance" ? n.kind.component : inherited(n, "kind")?.component;
  const main = id == null ? undefined : node(id);
  if (!main) return undefined;
  const set = node(main.parent);
  if (set?.type !== "componentSet") return { name: main.name, variant: "" };
  return { name: set.name, variant: main.name };
}

/** Where a click leads. Conditional actions can lead to several screens. */
function clicks(n) {
  const found = [];
  const walk = (actions = []) => {
    for (const a of actions) {
      if (a.type === "navigate") found.push(a.dest);
      for (const b of a.blocks ?? []) walk(b.actions);
    }
  };
  const list = (inherited(n, "interactions") ?? []).filter((i) => i.trigger?.type === "onClick");
  for (const i of list) walk(i.actions);
  return { on: list.length > 0, to: [...new Set(found)] };
}

/* ---------- screens ---------- */

const slug = (s) => s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const page = Object.values(nodes).find((n) => n.type === "page" && n.name.includes("Screens"));
const screens = new Map();
const fileOf = new Map();
for (const sectionId of page.children) {
  for (const id of node(sectionId).children ?? []) {
    const parts = node(id).name.split(" / ");
    const size = parts.pop();
    const name = parts.join(" / ");
    if (!screens.has(name)) screens.set(name, { name, section: node(sectionId).name, file: `${slug(name)}.html` });
    screens.get(name)[size === "390" ? "phone" : "desktop"] = id;
    fileOf.set(id, `${slug(name)}.html`);
  }
}

const frames = [...fileOf.keys()];
writeFileSync(
  join(TMP, "run.json"),
  JSON.stringify(frames.map((id) => ({ command: "inspect.code", params: { id, language: "tailwind" } }))),
);
const code = new Map();
cli("run", join(TMP, "run.json"), "--in", DESIGN)
  .trim()
  .split("\n")
  .forEach((line, i) => code.set(frames[i], JSON.parse(line).result.code));

/* ---------- class names of the repository ---------- */

const COLOR = {
  canvas: "surface-canvas", raised: "surface-raised", hover: "surface-hover", scrim: "surface-scrim",
  hairline: "line-hairline", control: "line-control",
  primary: "ink-primary", body: "ink-body", muted: "ink-muted", "on-slab": "ink-on-slab",
  agent: "role-agent", production: "role-production", permanent: "role-permanent",
};
const SIZE = { 14: "support", 15: "review", 16: "body", 26: "title", 32: "headline-phone", 40: "value-phone", 64: "headline", 72: "value", 120: "value-hero" };
const unknown = new Set();

function className(c) {
  const color = c.match(/^(bg|text|border(?:-[trblxy])?)-([a-z-]+)$/);
  if (color && COLOR[color[2]]) return `${color[1]}-${COLOR[color[2]]}`;
  const size = c.match(/^text-\[(\d+)px\]$/);
  if (size) return SIZE[size[1]] ? `text-${SIZE[size[1]]}` : (unknown.add(c), c);
  if (c === "font-['IBM_Plex_Sans']") return "";
  if (c === "font-['IBM_Plex_Mono']") return "font-mono";
  if (/#[0-9a-f]{3,8}/i.test(c)) unknown.add(c);
  return c;
}
const classes = (s) => s.split(/\s+/).map(className).filter(Boolean).join(" ");

const tokens = JSON.parse(readFileSync(join(ROOT, "design/tokens.json"), "utf8"));
const hexToVar = new Map();
for (const group of ["surface", "line", "ink", "role"])
  for (const [k, v] of Object.entries(tokens[group])) if (v?.$value) hexToVar.set(v.$value.toUpperCase(), `var(--ds-${group}-${k})`);

function icon(uri, cls) {
  const svg = Buffer.from(uri.split(",")[1], "base64").toString("utf8").trim();
  return svg
    .replace(/#[0-9a-f]{6}\b/gi, (h) => hexToVar.get(h.toUpperCase()) ?? (unknown.add(h), h))
    .replace(' xmlns="http://www.w3.org/2000/svg"', "")
    .replace("<svg ", `<svg aria-hidden="true" class="${cls}" `);
}

/* ---------- markup ---------- */

/** FigCraft writes one element per line shape: div, p, br and img. */
function parse(jsx) {
  const body = jsx.slice(jsx.indexOf("return (") + 8, jsx.lastIndexOf(");"));
  const root = { children: [] };
  const stack = [root];
  const re = /<\/(\w+)>|<(\w+)((?:\s+[\w-]+="[^"]*")*)\s*(\/?)>|\{"((?:[^"\\]|\\.)*)"\}|([^<{]+)/g;
  let end = 0;
  for (const m of body.matchAll(re)) {
    if (m.index !== end) throw new Error(`Cannot read: ${body.slice(end, end + 80)}`);
    end = m.index + m[0].length;
    const top = stack.at(-1);
    if (m[1]) stack.pop();
    else if (m[2]) {
      const el = { tag: m[2], children: [] };
      for (const [, k, v] of m[3].matchAll(/([\w-]+)="([^"]*)"/g)) el[k] = v;
      top.children.push(el);
      if (!m[4]) stack.push(el);
    } else if (m[5] !== undefined) top.children.push(JSON.parse(`"${m[5]}"`));
    else if (top.tag === "p") top.children.push(m[6]);
  }
  return root.children[0];
}

const problems = [];

/** The layers the code shows, in the same order as its elements. */
function layers(el, n) {
  const elements = el.children.filter((c) => typeof c !== "string" && c.tag !== "br");
  const all = (inherited(n, "children") ?? []).map(node);
  if (elements.length === 0 || elements.every((c) => c.tag === "img")) return [];
  if (all.length === elements.length) return all;
  const shown = all.filter((c) => c.shown !== false && inherited(c, "visible") !== false);
  if (shown.length === elements.length) return shown;
  const list = [];
  let from = 0;
  for (const e of elements) {
    const type = (c) => inherited(c, "type") ?? inherited(c, "kind")?.type;
    const at = all.findIndex((c, i) => i >= from && (e.tag === "p") === (type(c) === "text"));
    list.push(at < 0 ? undefined : all[at]);
    from = at < 0 ? from : at + 1;
  }
  problems.push(`${n.name ?? n.id}: ${elements.length} of ${all.length} layers`);
  return list;
}

const attr = (s) => s.replaceAll("&", "&amp;").replaceAll('"', "&quot;").replaceAll("<", "&lt;");
const textOf = (el) => (typeof el === "string" ? el : el.tag === "br" ? " " : el.children.map(textOf).join(" ")).replace(/\s+/g, " ").trim();

function html(el, n, depth, ctx) {
  const pad = "  ".repeat(depth);
  let cls = classes(el.className ?? "");
  if (el.tag === "img") return `${pad}${icon(el.src, cls)}\n`;

  // What the generated code leaves out: clipping, dashes, the box that holds a floating layer.
  if (n && inherited(n, "clip") && ctx.depth > 0) cls += " overflow-hidden";
  if (n && inherited(n, "stroke")?.dashes?.length && /\bborder\b/.test(cls)) cls += " border-dashed";
  if (!/\b(relative|absolute)\b/.test(cls) && el.children.some((c) => /\babsolute\b/.test(c.className ?? ""))) cls += " relative";

  // A panel over the page: the page behind it ends where the screen ends.
  if (ctx.depth === 0 && el.children.some((c) => /\babsolute\b/.test(c.className ?? ""))) cls += ` h-[${n.height}px] overflow-hidden`;

  const component = n && componentOf(n);
  const isText = el.tag === "p";
  if (isText && n) {
    // "height" is a text with a set width. Every other text is as wide as its words.
    const mono = /\bfont-mono\b/.test(cls);
    if (inherited(n, "auto_resize") !== "height") cls += mono ? " whitespace-pre" : " whitespace-nowrap";
    else if (mono) cls += " min-w-0 wrap-anywhere";
  }
  const click = n ? clicks(n) : { on: false, to: [] };
  const attrs = [];
  let tag = isText ? (ctx.inline ? "span" : "p") : ctx.inline ? "span" : "div";
  const name = n && inherited(n, "name");

  if (click.on && !ctx.inline) {
    const files = [...new Set(click.to.map((id) => fileOf.get(id)).filter(Boolean))];
    const link = ctx.header && files.length > 0;
    tag = link ? "a" : "button";
    if (link) attrs.push(`href="${files[0]}"`);
    else {
      attrs.push('type="button"');
      if (files.length) attrs.push(`data-goto="${files.join(" ")}"`);
      cls += isText ? "" : " text-left";
    }
    if (component?.variant.includes("State=Disabled")) attrs.push("aria-disabled=\"true\"");
  } else if (component?.name === "Header") tag = "header";
  else if (isText && !ctx.inline && !ctx.slab && /\btext-(title|headline|headline-phone)\b/.test(cls) && /^[A-Z]/.test(textOf(el))) {
    tag = ctx.state.h1 ? "h2" : "h1";
    ctx.state.h1 = true;
  }
  if (tag === "span") cls = /\b(flex|hidden|block|inline)\b/.test(cls) ? cls : `block ${cls}`;

  if (component) {
    attrs.push(`data-component="${attr(component.name)}"`);
    if (component.variant) attrs.push(`data-variant="${attr(component.variant)}"`);
  }
  if (name && !isText && name !== component?.name) attrs.push(`data-name="${attr(name)}"`);
  if (/dialog$/i.test(name ?? "") && !component) attrs.push('role="dialog"', `aria-label="${attr(textOf(el).slice(0, 60))}"`);

  const open = `${pad}<${tag}${attrs.map((a) => ` ${a}`).join("")} class="${cls}">`;
  const next = {
    ...ctx,
    depth: ctx.depth + 1,
    inline: ctx.inline || tag === "button" || tag === "a",
    header: ctx.header || component?.name === "Header",
    slab: ctx.slab || component?.name === "Slab",
  };
  if (el.children.every((c) => typeof c === "string" || c.tag === "br")) {
    const text = el.children
      .map((c) => (typeof c === "string" ? c.replaceAll("<", "&lt;").replace(/&(?!\w+;)/g, "&amp;") : "<br>"))
      .join("")
      .trimEnd();
    return `${open}${isText && !text.trim() ? "&nbsp;" : text}</${tag}>\n`;
  }
  const match = n ? layers(el, n) : [];
  let i = 0;
  const inner = el.children
    .map((c) => (typeof c === "string" ? (c.trim() ? `${pad}  ${c.trim()}\n` : "") : c.tag === "br" ? "" : html(c, match[i++], depth + 1, next)))
    .join("");
  return `${open}\n${inner}${pad}</${tag}>\n`;
}

/** Route and issue of a screen, as written in design/DATA_MAP.md. */
function routeOf(name) {
  const [area, state = ""] = name.split(" / ");
  if (area === "Production") return "/production/$sessionId";
  if (area === "Sign in") return state === "Your account" ? "/account" : "/sign-in";
  return { Start: "/", Review: "/review", Audit: "/audit", Docs: "/docs" }[area] ?? "every page";
}

rmSync(OUT, { recursive: true, force: true });
mkdirSync(OUT, { recursive: true });
const note = "Generated from design/app.figcraft by scripts/build-design-html.mjs. Do not edit by hand.";
const head = (title) =>
  `<!doctype html>\n<!-- ${note} -->\n<html lang="en" class="dark">\n<head>\n<meta charset="utf-8">\n<meta name="viewport" content="width=device-width, initial-scale=1">\n<title>${title}</title>\n<link rel="stylesheet" href="screens.css">\n</head>\n`;

for (const s of screens.values()) {
  let out = head(attr(s.name));
  out += `<!--\n  Screen: ${s.name}\n  Route: ${routeOf(s.name)}\n  Live data for every value: design/DATA_MAP.md\n  The desktop and phone blocks are one page at two widths. Build them as one component.\n-->\n<body>\n`;
  for (const view of ["desktop", "phone"]) {
    if (!s[view]) continue;
    const alone = !(s.desktop && s.phone);
    const cls = alone ? "" : view === "desktop" ? "hidden lg:block" : "lg:hidden";
    out += `<main data-view="${view}"${cls ? ` class="${cls}"` : ""}>\n`;
    out += html(parse(code.get(s[view])), node(s[view]), 1, { depth: 0, state: {} });
    out += "</main>\n";
  }
  out += '<script src="screens.js"></script>\n</body>\n</html>\n';
  writeFileSync(join(OUT, s.file), out);
}

const groups = new Map();
for (const s of screens.values()) {
  const area = s.name.split(" / ")[0];
  groups.set(area, [...(groups.get(area) ?? []), s]);
}
let index = `${head("Sikto screens")}<body class="p-6 lg:p-12">\n<h1 class="text-title font-medium text-ink-primary">Sikto screens</h1>\n<p class="max-w-[640px] text-body text-ink-body">Every state of every page, at both widths. Resize the window to see the phone layout.</p>\n<ul class="mt-4 max-w-[640px] list-disc pl-6 text-review text-ink-body">\n  <li>Class names are the ones in packages/ui/src/tokens.css, so they can be copied into a component.</li>\n  <li>data-component and data-variant name the design component. Use the one in packages/ui when it exists.</li>\n  <li>data-goto lists the screens a click can lead to. Which one depends on the state.</li>\n  <li>Values are the recorded demo case. design/DATA_MAP.md says which live field replaces each one.</li>\n  <li>Spacing here is exact. Focus order, labels for screen readers and motion follow DESIGN.md.</li>\n</ul>\n`;
for (const [area, list] of groups) {
  index += `<h2 class="mt-8 text-body font-semibold text-ink-primary">${area}</h2>\n<ul class="lg:columns-3">\n`;
  for (const s of list) index += `  <li><a class="block py-1 text-review text-ink-body underline" href="${s.file}">${attr(s.name.split(" / ").slice(1).join(" / "))}</a></li>\n`;
  index += "</ul>\n";
}
writeFileSync(join(OUT, "index.html"), `${index}</body>\n</html>\n`);

writeFileSync(
  join(OUT, "screens.js"),
  `// ${note}\n// Lets a reader click through the screens. Not part of the design.\ndocument.addEventListener("click", (event) => {\n  const target = event.target.closest("[data-goto]");\n  if (target) location.href = target.dataset.goto.split(" ")[0];\n});\n`,
);

/* ---------- stylesheet ---------- */

const ui = join(ROOT, "packages/ui");
const face = (family, weight) => {
  const file = `${family.toLowerCase().replaceAll(" ", "-")}`;
  return `@font-face { font-family: "${family}"; font-weight: ${weight}; src: url("../../packages/ui/node_modules/@fontsource/${file}/files/${file}-latin-${weight}-normal.woff2") format("woff2"); }\n`;
};
const fonts = [400, 500, 600].map((w) => face("IBM Plex Sans", w)).join("") + face("IBM Plex Mono", 400);
writeFileSync(
  join(TMP, "in.css"),
  `@import "${createRequire(join(ui, "package.json")).resolve("tailwindcss/index.css")}" source(none);\n@import "${join(ui, "src/tokens.css")}";\n@source "${OUT}/*.html";\n@layer base { body { background: var(--ds-surface-canvas); color: var(--ds-ink-body); font-family: var(--ds-font-sans); } button { cursor: pointer; } }\n`,
);
execFileSync(join(ui, "node_modules/.bin/tailwindcss"), ["-i", join(TMP, "in.css"), "-o", join(OUT, "screens.css")], { stdio: "pipe" });
writeFileSync(join(OUT, "screens.css"), `/* ${note} */\n${fonts}${readFileSync(join(OUT, "screens.css"), "utf8")}`);
rmSync(TMP, { recursive: true, force: true });

console.log(`${screens.size} screens, ${frames.length} layouts`);
if (problems.length) console.log(`${problems.length} layers matched by order:`, [...new Set(problems)].slice(0, 12));
if (unknown.size) {
  console.error("Values without a token:", [...unknown]);
  process.exit(1);
}
