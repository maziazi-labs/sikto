// Smoke check for the deployed web app.
// Usage: SMOKE_URL=https://sikto-web.maziazi.workers.dev pnpm smoke
// Exits non-zero when SMOKE_URL is invalid or any route is not 200.

const paths = ["/", "/review", "/docs", "/audit"];
const rawUrl = process.env.SMOKE_URL?.trim() || "https://sikto-web.maziazi.workers.dev";

let baseUrl;
try {
  baseUrl = new URL(rawUrl);
} catch {
  console.error(`SMOKE_URL is not a valid URL: ${rawUrl}`);
  process.exit(1);
}

let failed = false;

for (const path of paths) {
  const url = new URL(path, baseUrl).toString();
  try {
    const response = await fetch(url, {
      redirect: "follow",
      signal: AbortSignal.timeout(20_000),
    });
    const landedPath = new URL(response.url).pathname;
    const ok = response.status === 200 && landedPath === path;
    console.log(
      `${ok ? "PASS" : "FAIL"} ${response.status} ${url}${
        landedPath === path ? "" : ` -> ${response.url}`
      }`,
    );
    if (!ok) failed = true;
  } catch (error) {
    console.log(`FAIL ${url} ${error instanceof Error ? error.message : String(error)}`);
    failed = true;
  }
}

process.exit(failed ? 1 : 0);
