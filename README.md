# InDesign MCP

**Turn a design brief into an editable InDesign document.**

An unofficial, local Model Context Protocol (MCP) server for Adobe InDesign on Windows. Connect a compatible AI client, describe the layout you want, and let InDesign build a real document you can continue editing.

[English](README.md) · [Türkçe](README.tr.md)

![Sample A4 coffee poster created in Adobe InDesign through this MCP](docs/images/demo-poster.png)

## What it can do

- Turn a structured design request into a new, editable INDD document.
- Create single-page or multi-page layouts with text, colored backgrounds, rectangles, and ellipses.
- Place images from files already on your computer.
- Save the INDD document and optionally export a PDF in the same request.
- Open an existing InDesign document, add text to the active document, save it, or export it to PDF.

The server exposes a fixed set of document tools. It does not expose a general-purpose script runner.

## How it works

1. Describe the design in your AI client, including its content, size, style, and output location.
2. The AI client turns that brief into page measurements, colors, text, and element positions.
3. The local MCP server validates the request and sends it to the InDesign desktop application through Windows COM automation.
4. InDesign creates the document. The server saves an editable INDD file and can also export a PDF.

Coordinates use points and are measured from each page's top-left corner. The server sets the document's measurement units and ruler origin before placing objects, so the layout does not depend on the user's ruler preferences.

## Tested status

The MCP-to-InDesign workflow has been verified on Windows with Adobe InDesign 2027 (version 22.0.0.104): a live MCP client queried InDesign, created a one-page document, exported a PDF, and confirmed that the saved document was open in InDesign.

Other InDesign versions and the individual AI client integrations have not been verified end to end. This is an early community project; review generated layouts before using them in production or for print.

## Requirements

- Windows 10 or 11
- Node.js 20 or newer and npm
- Windows PowerShell 5.1
- Adobe InDesign desktop for Windows with COM automation available

macOS, Linux, and InDesign Server are not supported by this implementation.

## Install

Clone the repository and install its locked dependencies:

    git clone https://github.com/TechnoDiance23/indesign-mcp.git
    cd indesign-mcp
    npm ci

Then add the local stdio server to your AI client's MCP settings and restart or reload the client. Client-specific examples are in [docs/client-setup.md](docs/client-setup.md).

Set INDESIGN_LAUNCH_IF_NEEDED to true in the MCP server's environment if you want the bridge to activate InDesign through COM when it cannot find an active COM object. This can start InDesign when a tool is first called. Leave the setting out to connect only to an already active COM object.

## Try it

Ask your AI client for something like:

> Create a one-page A4 coffee-event poster with a warm cream background, a deep green title, a short description, and the date and venue. Save a new editable INDD file and a PDF in a temporary folder. Do not overwrite existing files.

Choose an output folder you trust, then review the resulting INDD document in InDesign.

## Available tools

| Tool | What it does |
| --- | --- |
| indesign_status | Reports the InDesign version and metadata for open documents. |
| indesign_create_layout | Creates a new layout, saves an INDD file, and optionally exports a PDF. |
| indesign_open_document | Opens a document from a supplied Windows path. |
| indesign_create_document | Creates a new, unsaved document. |
| indesign_add_text_frame | Adds text to a page in the active document. |
| indesign_save_active_document | Saves the active document to its current or a new path. |
| indesign_export_pdf | Exports the active or selected document to PDF. |

## Limits

- A layout request supports up to 20 pages, 120 elements total, 30 elements per page, 5,000 text characters, and 12 local images.
- The current text controls are font size, color, and alignment. Tables, master pages, advanced typography, custom font selection, and print preflight are not implemented.
- Images must already exist as local files. The server does not download or generate images.
- PDF export uses InDesign's current export settings.
- Editing tools can change the active document. PDF overwrite requires an explicit option; review paths and overwrite settings before a tool call.

## Privacy and data flow

- The MCP server communicates with the AI client over local stdio and with InDesign through local Windows COM automation. This repository contains no project-operated remote service or document-upload endpoint.
- The AI client and its provider still process prompts and tool results under their own policies. This project cannot change those policies.
- indesign_status may return open document names, full local paths, and page counts. Other tools can open files or create and modify files at paths supplied in a request.
- The server runs with the Windows permissions of the account that starts it. Use it only with files you intend the AI client to handle.
- This server requires no API key. npm ci connects to the npm registry to install dependencies.

## AI client setup

The server uses local stdio, so each AI host needs its own configuration. There is no universal setting that connects every AI product. Setup instructions include a Claude Desktop extension package and local stdio examples for Codex, Claude Code, Google Antigravity, Gemini CLI, Visual Studio Code, OpenCode, and Windsurf/Devin Local. Other MCP hosts may also work if they support local stdio servers. These host integrations have not all been verified end to end.

To build the Claude Desktop extension from source, install the project dependencies and package the repository with the official MCPB tool:

    npm ci
    npx --yes @anthropic-ai/mcpb pack . indesign-mcp.mcpb

Then install the `.mcpb` file in Claude Desktop under **Settings → Desktop app → Manage extensions → Advanced settings → Extension Developer → Install Extension…**. The bundle can start InDesign through COM when needed; this behavior can be disabled in the extension settings. See the [client setup guide](docs/client-setup.md) and [Claude's Desktop Extensions guide](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop).

Claude.ai in a browser does not run a local stdio server; this project does not provide a remote MCP endpoint. See the [client setup guide](docs/client-setup.md) for configuration examples.

## Contributing

Issues and pull requests are welcome. Maintainers review contributions periodically; there is no guaranteed response time. Please keep reports reproducible and never include private documents, PDFs, credentials, personal screenshots, local config backups, or unredacted machine paths. See [CONTRIBUTING.md](CONTRIBUTING.md) and [SECURITY.md](SECURITY.md).

## License and references

Released under the MIT License; see [LICENSE](LICENSE).

- [Adobe InDesign developer resources](https://developer.adobe.com/indesign/)
- [Adobe measurements and positioning](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/)
- [Adobe document measurement settings](https://developer.adobe.com/indesign/uxp/resources/recipes/document-changes/)
- [Model Context Protocol](https://modelcontextprotocol.io/)
