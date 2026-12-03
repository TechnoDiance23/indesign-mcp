# Client setup

This project uses a local stdio MCP server. Each host has its own configuration format; there is no single setting that connects it to every AI product. Claude Desktop currently supports a packaged `.mcpb` Desktop Extension; the other examples below use local stdio settings. Follow each host's current official documentation if its format changes.

Replace the example paths below with the real paths on your computer. Use an absolute path to node.exe and to this repository's src/index.js. The environment setting enables COM activation and may start InDesign when a tool is first called.

## Generic command

    C:\Program Files\nodejs\node.exe C:\path\to\indesign-mcp\src\index.js

Set the working directory to the repository folder. The server scans registered InDesign ProgIDs automatically. Set INDESIGN_PROGID only if you need to pin a specific registered version.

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
