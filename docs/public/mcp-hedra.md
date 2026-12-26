# Proxying the Hedra MCP server through Sikto

Sikto can sit between Claude Desktop (or Cursor) and the remote Hedra MCP
server, so paid Hedra generation jobs from your agent are staged for review
instead of submitted immediately.

## Approach: stdio bridge, not a native HTTP client

The Hedra MCP server is remote and uses Hedra sign-in
(`https://mcp.hedra.com`), while `@sikto/mcp-proxy` speaks MCP over stdio.
Rather than write a native OAuth-capable HTTP MCP client, Sikto wraps the
existing `mcp-remote` stdio-to-HTTP bridge as the upstream command:

```
sikto proxy -- npx -y mcp-remote https://mcp.hedra.com
```

`mcp-remote` opens a browser window for the Hedra sign-in on first use and
then exposes the remote Hedra tools as a local stdio MCP server. Sikto's proxy
stages every write tool in front of it. `sikto proxy` also starts the local
Business PR inbox on `http://localhost:4321`.

## What the proxy does with Hedra tools

The proxy loads the Hedra connector manifest (`@sikto/registry/hedra`) by
default:

- **Bound generate tools** (`generate_video`, `generate_image`,
  `generate_audio` → `hedra.video.generate`, `hedra.image.generate`,
  `hedra.audio.generate`) are staged into the copy-on-write overlay with a
  semantic diff and `IRREVERSIBLE_OUTBOX` tier. They are **never forwarded** to
  Hedra until a human approves and commits.
- **Bound read tools** (`estimate` → `hedra.models.estimate`, `READ`) pass
  through to the upstream.
- **Unbound tools** pass through only when the tool name itself is a `READ`
  action in a loaded manifest. Once a Hedra upstream is detected (from its
  `tools/list` or a Hedra tool call), every other unbound tool is **blocked**
  with a tool error instead of being staged through the fail-safe default.
- Call `sikto_request_review` to flush the staged session (`DRAFTING -> OPEN`)
  immediately; otherwise the 5 second idle debounce flushes it.

The Hedra MCP server's public documentation confirms the interactive tools
`list_models`, `get_model` and `estimate`. The generate tool names are kept in
one table (`HEDRA_MCP_TOOL_BINDINGS` in
`packages/registry/src/connectors/hedra.ts`) with a `// unverified` note until
they can be confirmed against the server's live tool list.

## Prerequisites

Build the CLI from the repository (the `sikto` npm package is not published
yet):

```bash
pnpm install
pnpm --filter sikto build
```

This produces `packages/cli/dist/cli.js`. Use its absolute path in the client
configuration below.

Test the proxy path locally:

```bash
node packages/cli/dist/cli.js proxy -- npx -y mcp-remote https://mcp.hedra.com
```

## Claude Desktop

Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS)
or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "hedra": {
      "command": "node",
      "args": [
        "/ABSOLUTE/PATH/TO/sikto/packages/cli/dist/cli.js",
        "proxy",
        "--",
        "npx",
        "-y",
        "mcp-remote",
        "https://mcp.hedra.com"
      ]
    }
  }
}
```

Restart Claude Desktop. The first connection triggers the Hedra sign-in in
your browser through `mcp-remote`.

## Cursor

Edit `~/.cursor/mcp.json`:

```json
{
  "mcpServers": {
    "hedra": {
      "command": "node",
      "args": [
        "/ABSOLUTE/PATH/TO/sikto/packages/cli/dist/cli.js",
        "proxy",
        "--",
        "npx",
        "-y",
        "mcp-remote",
        "https://mcp.hedra.com"
      ]
    }
  }
}
```

Reload MCP servers in Cursor, then approve the Hedra sign-in when prompted.

## Reviewing staged jobs

1. Ask the client to generate a Hedra video, image, or audio job.
2. The tool call returns a staged response (`status: "staged"`, a
   `staged://hedra/...` handle, and the commit barrier tier) without calling
   Hedra.
3. Open `http://localhost:4321` to review the semantic diff, edit arguments,
   and approve the commit. Or call `sikto_request_review` from the client to
   open the Business PR immediately.

## Verification

```bash
pnpm --filter @sikto/mcp-proxy test
```

The test suite uses a fixture upstream (`packages/mcp-proxy/src/__tests__/fixtures/hedra-upstream-server.mjs`)
that exposes `generate_video`: the call is staged and not forwarded, bound
`estimate` and unbound manifest `READ` actions pass through, and other unbound
tools are blocked.

The manual Claude Desktop check (listing Hedra tools through the proxy with a
real Hedra sign-in) is **`unverified-live`** in this environment: there is no
Hedra sign-in session or Claude Desktop available to complete the OAuth flow.

## Limits

- The bridge depends on `mcp-remote` and its OAuth flow; a dropped Hedra session
  must be re-authenticated by the bridge.
- The generate MCP tool names are unverified against the live server; if Hedra
  uses different names, update `HEDRA_MCP_TOOL_BINDINGS` only.
- Timeboxed for Build Break Week 2: if the bridge cannot complete Hedra sign-in
  or list tools, the issue should be marked `wontfix` per its timebox rather
  than replaced with a native HTTP client.
