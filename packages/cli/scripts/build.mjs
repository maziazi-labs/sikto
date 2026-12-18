import {
  chmodSync,
  copyFileSync,
  existsSync,
  mkdirSync,
  rmSync,
  writeFileSync,
} from "node:fs";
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

// Static SPA for `sikto demo`: bundles the shared `@sikto/ui` React
// components with a LocalHttpSseTransport (no mock data).
const uiOut = fileURLToPath(new URL("../dist/ui", import.meta.url));
rmSync(uiOut, { recursive: true, force: true });
mkdirSync(uiOut, { recursive: true });
await build({
  entryPoints: ["src/ui/main.tsx"],
  outfile: fileURLToPath(new URL("../dist/ui/app.js", import.meta.url)),
  bundle: true,
  platform: "browser",
  format: "esm",
  target: "es2022",
  jsx: "automatic",
  legalComments: "none",
  logLevel: "info",
  define: { "process.env.NODE_ENV": '"production"' },
});

const builtUiCss = fileURLToPath(
  new URL("../../ui/dist/styles.css", import.meta.url),
);
const uiCssOut = fileURLToPath(new URL("../dist/ui/styles.css", import.meta.url));
if (existsSync(builtUiCss)) {
  copyFileSync(builtUiCss, uiCssOut);
} else {
  copyFileSync(
    fileURLToPath(new URL("../src/ui/fallback.css", import.meta.url)),
    uiCssOut,
  );
}

writeFileSync(
  fileURLToPath(new URL("../dist/ui/index.html", import.meta.url)),
  `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <title>Sikto — Double-Billing Incident</title>
    <link rel="stylesheet" href="/styles.css" />
  </head>
  <body>
    <div id="root"></div>
    <script type="module" src="/app.js"></script>
  </body>
</html>
`,
);
