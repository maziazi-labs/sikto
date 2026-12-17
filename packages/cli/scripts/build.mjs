import { chmodSync, cpSync, existsSync, rmSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const common = {
  bundle: true,
  platform: "node",
  format: "esm",
  target: "node22",
  sourcemap: false,
  legalComments: "none",
  logLevel: "info",
};

const requireShim =
  "import { createRequire as __siktoCreateRequire } from \"node:module\";\nconst require = __siktoCreateRequire(import.meta.url);";

await build({
  ...common,
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  banner: { js: `#!/usr/bin/env node\n${requireShim}` },
});
chmodSync("dist/cli.js", 0o755);

await build({
  ...common,
  entryPoints: ["src/index.ts"],
  outfile: "dist/index.js",
  banner: { js: requireShim },
});

// Bundle the already-built static `@sikto/ui` demo SPA when present so a
// packaged CLI can serve `dist/ui/` directly (falls back to the inline SPA).
const uiDemo = fileURLToPath(new URL("../../ui/build/demo", import.meta.url));
if (existsSync(uiDemo)) {
  const target = fileURLToPath(new URL("../dist/ui", import.meta.url));
  rmSync(target, { recursive: true, force: true });
  cpSync(uiDemo, target, { recursive: true });
  console.log(`Copied static @sikto/ui SPA to ${target}`);
}
