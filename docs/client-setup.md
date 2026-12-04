# Client setup

This project uses a local stdio MCP server. Each host has its own configuration format; there is no single setting that connects it to every AI product. Claude Desktop currently supports a packaged `.mcpb` Desktop Extension; the other examples below use local stdio settings. Follow each host's current official documentation if its format changes.

Replace the example paths below with the real paths on your computer. Use an absolute path to node.exe and to this repository's src/index.js. The environment setting enables COM activation and may start InDesign when a tool is first called.

## Generic command

    C:\Program Files\nodejs\node.exe C:\path\to\indesign-mcp\src\index.js

Set the working directory to the repository folder. The server scans registered InDesign ProgIDs automatically. Set INDESIGN_PROGID only if you need to pin a specific registered version.

## Optional trusted JSX and UXP panel

`INDESIGN_TRUSTED_SCRIPT_DIR` is unset by default, so the trusted JSX tool is unavailable until you explicitly configure a folder. Choose a folder containing only scripts you have reviewed. The tool accepts relative `.jsx` paths within that folder and rejects absolute paths, traversal, and links that resolve outside it. It runs the selected file with InDesign's full local permissions; it is not a sandbox.

The InDesign UXP panel API is also off by default. To opt in, set `INDESIGN_PANEL_HTTP_ENABLED` to `true` in your MCP server environment. The server then binds only to `127.0.0.1:4318` and creates a random 256-bit token in memory. The UXP WebView pairs with a POST from its exact `http://127.0.0.1:4318` origin; it does not require copying a token into config. Status, script listing, and JSX execution require the bearer token, and execution also requires explicit panel approval. The API rejects other Host and Origin values. A port conflict logs a panel error and leaves the stdio MCP tools available.

Example values are placeholders; replace the trusted folder only on your own machine:

    INDESIGN_TRUSTED_SCRIPT_DIR=C:\\path\\to\\trusted-jsx
    INDESIGN_PANEL_HTTP_ENABLED=true

For Codex, add those keys to the existing `env` table only when opting in:

    env = {
      INDESIGN_LAUNCH_IF_NEEDED = "true",
      INDESIGN_TRUSTED_SCRIPT_DIR = "C:\\path\\to\\trusted-jsx",
      INDESIGN_PANEL_HTTP_ENABLED = "true"
    }

Load `uxp-panel/manifest.json` with UXP Developer Tool for development. To distribute the panel, use UXP Developer Tool's `.ccx` packaging flow; do not create a `.ccx` by renaming or zipping the source directory. Install the resulting package through Creative Cloud Desktop or UPIA. This repository's panel source has not been loaded into InDesign during this implementation.

Adobe reference: [InDesign UXP manifest](https://developer.adobe.com/indesign/uxp/plugins/concepts/manifest/), [InDesign UXP plugins](https://developer.adobe.com/indesign/uxp/plugins/), [network permissions](https://developer.adobe.com/uxp/guides/how-to/recipes/network/), [WebView](https://developer.adobe.com/indesign/uxp/uxp/reference-js/Global%20Members/HTML%20Elements/HTMLWebViewElement/), and [plugin installation](https://developer.adobe.com/uxp/guides/how-to/distribution/install/).

## Codex

Add this to Codex config.toml:

    [mcp_servers.indesign]
    command = "C:\\Program Files\\nodejs\\node.exe"
    args = ["C:\\path\\to\\indesign-mcp\\src\\index.js"]
    cwd = "C:\\path\\to\\indesign-mcp"
    env = { INDESIGN_LAUNCH_IF_NEEDED = "true" }
    tool_timeout_sec = 120

Restart Codex after editing. See the [Codex MCP documentation](https://developers.openai.com/codex/mcp/).

## Claude Desktop

Build the Desktop Extension package from the repository:

    npm ci
    npx --yes @anthropic-ai/mcpb pack . indesign-mcp.mcpb

In Claude Desktop, go to **Settings → Desktop app → Manage extensions → Advanced settings → Extension Developer → Install Extension…** and select `indesign-mcp.mcpb`. Review the extension's setting for starting InDesign through COM. The package includes this project's runtime dependencies. See [Claude's Desktop Extensions guide](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) and the [MCPB format](https://github.com/modelcontextprotocol/mcpb).

## Claude Code

Add a user-scoped stdio server:

    claude mcp add --scope user --transport stdio --env INDESIGN_LAUNCH_IF_NEEDED=true indesign -- "C:\Program Files\nodejs\node.exe" "C:\path\to\indesign-mcp\src\index.js"

Start a new Claude Code session. See the [Claude Code MCP documentation](https://docs.anthropic.com/en/docs/claude-code/mcp).

Claude.ai in a browser does not run this local stdio server. This project does not provide a remote MCP service.

## Google Antigravity

Add an stdio server entry to Antigravity's MCP configuration:

    {
      "mcpServers": {
        "indesign": {
          "command": "C:\\Program Files\\nodejs\\node.exe",
          "args": ["C:\\path\\to\\indesign-mcp\\src\\index.js"],
          "cwd": "C:\\path\\to\\indesign-mcp",
          "env": {
            "INDESIGN_LAUNCH_IF_NEEDED": "true"
          }
        }
      }
    }

Reload the MCP server list. See [Antigravity MCP documentation](https://antigravity.google/docs/mcp).

## Gemini CLI

Add a local server under mcpServers in Gemini CLI's settings.json:

    {
      "mcpServers": {
        "indesign": {
          "command": "C:\\Program Files\\nodejs\\node.exe",
          "args": ["C:\\path\\to\\indesign-mcp\\src\\index.js"],
          "cwd": "C:\\path\\to\\indesign-mcp",
          "env": {
            "INDESIGN_LAUNCH_IF_NEEDED": "true"
          }
        }
      }
    }

Reload the MCP list or start a new session. See [Gemini CLI MCP documentation](https://github.com/google-gemini/gemini-cli/blob/main/docs/tools/mcp-server.md).

## Visual Studio Code

Use an MCP server entry in VS Code's mcp.json:

    {
      "servers": {
        "indesign": {
          "type": "stdio",
          "command": "C:\\Program Files\\nodejs\\node.exe",
          "args": ["C:\\path\\to\\indesign-mcp\\src\\index.js"],
          "cwd": "C:\\path\\to\\indesign-mcp",
          "env": {
            "INDESIGN_LAUNCH_IF_NEEDED": "true"
          }
        }
      }
    }

See [VS Code MCP configuration](https://code.visualstudio.com/docs/agents/reference/mcp-configuration).

## OpenCode

Add a local server under mcp.servers in OpenCode's opencode.json:

    {
      "mcp": {
        "servers": {
          "indesign": {
            "type": "local",
            "command": [
              "C:\\Program Files\\nodejs\\node.exe",
              "C:\\path\\to\\indesign-mcp\\src\\index.js"
            ],
            "cwd": "C:\\path\\to\\indesign-mcp",
            "environment": {
              "INDESIGN_LAUNCH_IF_NEEDED": "true"
            }
          }
        }
      }
    }

See [OpenCode MCP documentation](https://opencode.ai/docs/mcp-servers/).

## Windsurf / Devin Local

Windsurf's current MCP configuration may be managed through Devin Local. Open the agent's **Customize → MCPs** page and use its option to open the configuration file. Add this server under `mcpServers`:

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

Restart the agent or refresh the MCP list. Current configuration details are in the [Devin Local customization guide](https://docs.devin.ai/desktop/devin-local/customizations) and [MCP configuration reference](https://docs.devin.ai/cli/extensibility/mcp/configuration). Older Windsurf Cascade versions may keep their configuration in a different location; open the MCP settings from the application to find the active file.

## Verify

1. Restart or reload the AI client.
2. Confirm that the client lists the InDesign tools.
3. Call indesign_status.
4. Create a test layout in a disposable output folder.

Tool listing verifies only the MCP connection. A successful InDesign status and saved test document are needed to verify the COM bridge and document export.
