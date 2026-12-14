# Client setup

InDesign MCP is a **local stdio MCP server**. The AI client starts `node src/index.js` as a child process on the same Windows computer as InDesign and talks to it over standard input and output. There is no hosted or remote endpoint, and no single setting connects it to every AI product: each client has its own configuration.

[Türkçe](client-setup.tr.md)

> **Tested status.** The COM workflow was verified once with a live MCP client on Windows with Adobe InDesign 2027 (22.0.0.104). The individual client integrations below have **not** each been verified end to end. The configuration formats come from each vendor's documentation, checked on 2026-12-13; follow the linked official pages if a format has changed.

## Before you start

1. Install Node.js 22 or newer and run `npm ci` in the repository (or run `install.cmd`).
2. Note two absolute paths. The examples below use placeholders; replace them with your own:
   - Node.js: `C:\Program Files\nodejs\node.exe`
   - Server entry point: `C:\path\to\indesign-mcp\src\index.js`
3. Decide which optional settings you need:

| Variable | Default | Effect |
| --- | --- | --- |
| `INDESIGN_LAUNCH_IF_NEEDED` | unset (off) | `true` lets COM tools start InDesign when no running instance is found. |
| `INDESIGN_PROGID` | auto-detect | Pins a registered COM ProgID such as `InDesign.Application.2027`. |
| `INDESIGN_BRIDGE_TIMEOUT_MS` | `600000` (10 min) | Stops a COM call that has not returned (for example while InDesign shows a dialog) so later calls are not blocked. Accepted range: 1,000 to 3,600,000. |
| `INDESIGN_TRUSTED_SCRIPT_DIR` | unset (off) | Enables the trusted JSX tool for `.jsx` files inside this folder only. |
| `INDESIGN_PANEL_HTTP_ENABLED` | unset (off) | `true` starts the loopback panel API used by the UXP panel and the `indesign_uxp_*` tools. |
| `POWERSHELL_EXE` | `powershell.exe` | PowerShell executable used for the COM bridge. |

Generic command line, run from the repository folder:

    "C:\Program Files\nodejs\node.exe" "C:\path\to\indesign-mcp\src\index.js"

The server writes only MCP messages to standard output; diagnostics go to standard error.

## Claude Desktop

Claude Desktop supports two methods. Use one, not both, so the server is not started twice.

### Option A: Desktop Extension (MCPB package)

Build the package from the repository:

    npm ci
    npx --yes @anthropic-ai/mcpb pack . indesign-mcp.mcpb

In Claude Desktop, open **Settings → Desktop app**, select **Manage** next to Extensions (older layouts: **Settings → Extensions**), then under **Advanced settings → Extension Developer** choose **Install Extension…** and select `indesign-mcp.mcpb`. The extension settings expose the trusted JSX folder, the local panel API, and whether InDesign may be started through COM. On Team and Enterprise plans, owners can restrict desktop extensions.

Sources: [Getting started with local MCP servers on Claude Desktop](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) and the [MCPB format](https://github.com/modelcontextprotocol/mcpb).

### Option B: JSON configuration

Open Claude Desktop **Settings → Developer → Edit Config**. On Windows the file is `%APPDATA%\Claude\claude_desktop_config.json`. Add the server under `mcpServers`:

```json
{
  "mcpServers": {
    "indesign": {
      "command": "C:\\Program Files\\nodejs\\node.exe",
      "args": ["C:\\path\\to\\indesign-mcp\\src\\index.js"],
      "env": {
        "INDESIGN_LAUNCH_IF_NEEDED": "true"
      }
    }
  }
}
```

Backslashes must be doubled in JSON. Quit Claude Desktop completely and start it again. MCP logs are in `%APPDATA%\Claude\logs` (`mcp.log` and `mcp-server-indesign.log`).

Source: [Connect to local MCP servers](https://modelcontextprotocol.io/docs/develop/connect-local-servers).

Claude in a web browser (claude.ai) cannot start a local stdio server, and this project provides no remote endpoint.

## Claude Code

Add the server with the CLI. Everything after `--` is the command that starts the server. Keep another option, such as `--transport stdio`, between `--env` and the server name; otherwise the CLI reads the name as another environment pair.

    claude mcp add --env INDESIGN_LAUNCH_IF_NEEDED=true --transport stdio --scope user indesign -- "C:\Program Files\nodejs\node.exe" "C:\path\to\indesign-mcp\src\index.js"

Scopes: `local` (default; you, in the current project), `project` (shared through `.mcp.json` in the repository), and `user` (you, in every project). Check the connection with `claude mcp list` or `claude mcp get indesign`, or run `/mcp` inside a session.

Source: [Claude Code MCP documentation](https://code.claude.com/docs/en/mcp).

## OpenAI Codex (CLI and IDE extension)

Codex reads MCP servers from `~/.codex/config.toml` (on Windows, `%USERPROFILE%\.codex\config.toml`). A project-level `.codex/config.toml` applies only to trusted projects. OpenAI's documentation states that the Codex CLI, the Codex IDE extension, and the ChatGPT desktop app share this configuration for the same Codex host.

```toml
[mcp_servers.indesign]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\path\to\indesign-mcp\src\index.js']
cwd = 'C:\path\to\indesign-mcp'
startup_timeout_sec = 20
# Large layouts and PDF export can take longer than the 60-second default.
tool_timeout_sec = 300

[mcp_servers.indesign.env]
INDESIGN_LAUNCH_IF_NEEDED = "true"
```

Single-quoted TOML strings are literal, so Windows backslashes need no escaping; in double-quoted strings write `\\`. Use a separate `[mcp_servers.indesign.env]` table rather than a multi-line inline `env = { ... }`. Set `enabled = false` to keep the entry without starting the server.

Alternatively, add it from the command line:

    codex mcp add indesign --env INDESIGN_LAUNCH_IF_NEEDED=true -- "C:\Program Files\nodejs\node.exe" "C:\path\to\indesign-mcp\src\index.js"

Start a new Codex session after editing the file.

Source: [Codex: Model Context Protocol](https://developers.openai.com/codex/mcp) (currently redirects to `learn.chatgpt.com/docs/extend/mcp`).

## ChatGPT

ChatGPT itself does not start local stdio servers. Its custom MCP servers are added by **Server URL** and use the SSE or streaming HTTP transports ([Add custom MCP server](https://developers.openai.com/api/docs/guides/developer-mode)). This project only provides a local stdio server, so there are no direct ChatGPT setup steps.

OpenAI also documents a [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels): a `tunnel-client` that runs inside your network can connect ChatGPT to a private stdio or HTTP MCP server. It requires OpenAI Platform tunnel permissions and, in a workspace, the workspace admin's permission to use custom MCP servers. This route has **not** been tried with InDesign MCP. If you evaluate it, remember that the tools can open, create, and overwrite files on your Windows computer and that tool results (such as document names and paths) are sent to ChatGPT.

The Codex features of the ChatGPT desktop app use the Codex configuration described above.

## Other MCP clients

Any client that can launch a local stdio MCP server should work, but only the workflow described under Tested status has been verified. Most clients need the same four pieces of information:

- **command**: the absolute path to `node.exe`
- **args**: the absolute path to `src/index.js`
- **cwd** (if supported): the repository folder
- **env**: any optional variables from the table above

Many JSON-based clients (for example Gemini CLI, Google Antigravity, and Windsurf) use an `mcpServers` object like the Claude Desktop example; Visual Studio Code uses a `servers` object in `mcp.json` with `"type": "stdio"`. Check your client's current MCP documentation for the exact file and keys.

## Optional: trusted JSX and the UXP panel

`INDESIGN_TRUSTED_SCRIPT_DIR` is unset by default, so the trusted JSX tool is unavailable until you configure a folder. Choose a folder containing only scripts you have reviewed. The tool accepts relative `.jsx` paths inside that folder and rejects absolute paths, traversal, and links that resolve outside it. It runs the selected file with InDesign's full local permissions; it is not a sandbox.

The UXP panel API is also off by default. With `INDESIGN_PANEL_HTTP_ENABLED=true` the server binds only to `127.0.0.1:4318` and creates a random 256-bit token in memory. The panel's WebView pairs with a POST from its exact `http://127.0.0.1:4318` origin, so no token needs to be copied into configuration. Status, script listing, and JSX execution require the bearer token, and execution also requires explicit approval in the panel. Other Host and Origin values are rejected. A port conflict is logged and leaves the stdio tools available.

Load `uxp-panel/manifest.json` with Adobe UXP Developer Tool for development. To distribute the panel, use UXP Developer Tool's `.ccx` packaging; do not rename or zip the source folder. The panel has not been loaded into a real InDesign host as part of this project's testing; its code is covered only by automated simulations. See the [UXP bridge guide](uxp-bridge.md).

Adobe references: [InDesign UXP manifest](https://developer.adobe.com/indesign/uxp/plugins/concepts/manifest/), [InDesign UXP plugins](https://developer.adobe.com/indesign/uxp/plugins/), [network permissions](https://developer.adobe.com/uxp/guides/how-to/recipes/network/), [WebView](https://developer.adobe.com/indesign/uxp/uxp/reference-js/Global%20Members/HTML%20Elements/HTMLWebViewElement/), and [plugin installation](https://developer.adobe.com/uxp/guides/how-to/distribution/install/).

## Verify the connection

1. Restart or reload the AI client.
2. Confirm that the client lists the `indesign_*` tools.
3. Call `indesign_status`.
4. Create a test layout in a disposable output folder.

A tool list proves only that the MCP connection works. A successful `indesign_status` call and a saved test document are needed to verify the COM bridge and export.

## Troubleshooting

- Ask the client to call `indesign_diagnose`. It is read-only, never starts InDesign, and reports each check as pass, warn, or fail with a plain-English fix: Windows, Node.js, PowerShell, the bridge scripts, InDesign's COM registration, whether InDesign is running and reachable, its version, the trusted script folder, the UXP panel connection, and the bridge timeout. It sees the server's own environment, so it reflects the settings in your client configuration.
- In a terminal, run `npm run doctor` in the repository folder for the same checks without an MCP client (add `-- --json` for JSON). It reads that terminal's environment, which may differ from the values your client passes to the server.
- To prove the whole COM workflow with your InDesign, open InDesign and run `npm run smoke`, then share the `smoke-report.md` it writes. See [Verify on your machine](../README.md#verify-on-your-machine).
- A common cause of "No running InDesign COM session" while InDesign is open: InDesign and the MCP client run as different Windows users, or one of them was started with "Run as administrator". Start both normally as the same user.
