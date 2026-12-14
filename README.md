<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-horizontal-dark.svg">
    <img src="docs/brand/logo-horizontal.svg" alt="InDesign MCP" width="305" height="64">
  </picture>
</p>

# InDesign MCP

**Turn a design brief into an editable InDesign document.**

InDesign MCP is an independent, unofficial, local [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) server for Adobe InDesign on Windows. Connect a compatible AI client, describe the layout you want, and InDesign builds a real document that you can keep editing.

> This project is not affiliated with, sponsored by, or endorsed by Adobe. Adobe and InDesign are trademarks of Adobe; the name is used only to describe compatibility.

[English](README.md) · [Türkçe](README.tr.md)

![Sample A4 coffee poster created in Adobe InDesign through this MCP server](docs/images/demo-poster.png)

## Why it is open

Turquastra projects are published in the open so that anyone can use, study, change and build on them, whether they are people doing the work by hand or AI agents working on their behalf. The aim is useful software and data that helps both people and AI systems do good work.

InDesign MCP serves that aim directly: it gives AI clients a documented, testable way to produce real, editable InDesign files, so designers keep full control of the result instead of receiving a flat image. Issues, bug reports, pull requests and forks are welcome under the MIT licence.

## What it can do

- Turn a structured design request into a new, editable INDD document.
- Create single-page or multi-page layouts with text, colored backgrounds, rectangles, and ellipses.
- Place images from files already on your computer.
- Save the INDD document and optionally export a PDF in the same request.
- Open an existing document, add text to the active document, save it, or export it to PDF.
- Place a local image on a page of an open document, export pages as PNG or JPEG images, and apply an existing paragraph style to a text frame.
- Read a summary of an open document (pages, text frames, placed images and their links, styles, fonts) and find or replace plain text, counting matches first by default.
- Check the machine for everything the tools need (`indesign_diagnose`, or `npm run doctor` in a terminal) and prove the whole COM workflow against your own InDesign with one command (`npm run smoke`).
- Optionally, through the InDesign UXP panel: inspect documents, read and replace text-frame contents, create text frames, and apply paragraph styles.

The server exposes fixed document tools and does not accept inline code. An optional trusted-script tool can run a user-approved `.jsx` file from one explicitly configured folder.

## How it works

1. Describe the design in your AI client, including content, size, style, and output location.
2. The AI client turns the brief into page measurements, colors, text, and element positions.
3. The local MCP server validates the request and sends it to the InDesign desktop application through Windows COM automation (a PowerShell bridge).
4. InDesign creates the document. The server saves an editable INDD file and can also export a PDF.
5. The optional dockable UXP panel exposes document inspection and text-frame tools through a fixed local action queue, and can run an approved JSX file through the local panel API.

Coordinates in the COM layout tools are in points, measured from each page's top-left corner. The server sets the document's measurement units and ruler origin before placing objects, so these layouts do not depend on the user's ruler preferences. `indesign_place_image` and `indesign_get_document_info` instead switch only the scripting measurement unit to points for the duration of the call and restore it, leaving the document's ruler settings unchanged. UXP frame creation passes point bounds directly to InDesign relative to its current ruler zero point, as described in Adobe's [measurements guide](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/).

## Tested status

**Real InDesign.** The COM workflow was verified once by the maintainer on Windows with Adobe InDesign 2027 (22.0.0.104): a live MCP client queried InDesign, created a one-page document, exported a PDF, and confirmed that the saved document was open in InDesign. That check predates the 0.4.0 changes, including the switch to sending COM payloads over standard input. No other InDesign version has been verified.

**Not verified in a real host.** `indesign_place_image`, `indesign_export_page_images`, `indesign_apply_paragraph_style`, `indesign_get_document_info`, `indesign_find_replace_text`, and `indesign_diagnose` (added in 0.4.0) are tested only against the simulated COM bridge and have never been run in real InDesign; in particular, the PNG/JPEG export preference names, page-range handling, and the Find/Change option names have not been checked on any InDesign version. `npm run smoke` and `npm run doctor` were written to close this gap but have not yet been run on a Windows PC with InDesign; the diagnose probe `bridge/diagnose.ps1` runs in CI with pwsh and Windows PowerShell 5.1, but on runners without InDesign. See [Verify on your machine](#verify-on-your-machine). The UXP panel and the `indesign_uxp_*` tools have never been loaded into or run inside InDesign. Visually confirm new-frame placement, because the UXP path does not normalize InDesign's ruler zero point. The individual AI client integrations in the [client setup guide](docs/client-setup.md) have not each been verified end to end.

**Automated tests (no InDesign involved).** `npm test` runs in CI on Ubuntu (Node 22, 24, and 26) and Windows (Node 22 and 24). The tests cover:

| Area | What is exercised | What it does not prove |
| --- | --- | --- |
| COM tools | Real MCP JSON-RPC over stdio to `src/index.js`, with PowerShell replaced by a test double that runs the generated ExtendScript against a mock InDesign DOM; input validation; large payloads over stdin; hung-bridge timeout; cancellation of queued calls. Runs on Ubuntu only. | That InDesign accepts the scripts or produces the expected layout. |
| ExtendScript (ES3) gate | Every COM tool is called with valid input and each generated script is parsed strictly as ECMAScript 3 (acorn) and checked for ES5+ calls that ExtendScript lacks, such as `Array.prototype.indexOf`/`forEach`/`map`, `String.prototype.trim`, `JSON`, `Object.keys`, and `Date.now`. The same check runs on every script in the simulation, on the bundled `.jsx` files, and on the smoke test's cleanup script. | Runtime behaviour of InDesign's DOM, which a parser cannot see. |
| Diagnostics and smoke test | Every `indesign_diagnose` / `npm run doctor` check with injected machine states; the tool over MCP on Linux and through the simulated bridge; the smoke test's PNG generator, file checks, report rendering, refusal off Windows, and every tool argument it sends against the server's real input schemas. | That the checks and the smoke test behave correctly on a real Windows PC with InDesign. |
| PowerShell bridge | `bridge/indesign.ps1` and the read-only probe `bridge/diagnose.ps1` with every available real PowerShell (pwsh on Ubuntu and Windows, Windows PowerShell 5.1 on Windows): stdin and argument payloads, non-ASCII data, error encoding, probe output. | The COM connection to InDesign (there is no InDesign on CI). |
| UXP panel | The unmodified `panel.js` and `shell.js` loaded with a fake DOM, a simulated WebView/UXP message bridge, and a mock InDesign DOM, driven through the real command queue and loopback HTTP API; MCP cancellation of queued UXP commands. | Behaviour of the UXP runtime, WebView, or InDesign DOM. |
| Panel API and trusted JSX | Host/Origin checks, pairing, bearer token, request limits, command state handling, path traversal and symlink rejection, error handling. | Protection against malicious processes running as the same Windows user (out of scope). |

A simulation passing is not the same as working in InDesign. This is an early community project; review generated layouts before using them in production or for print.

## Requirements

- Windows 10 or 11
- Node.js 22 or newer and npm
- Windows PowerShell 5.1 (included with Windows)
- Adobe InDesign desktop for Windows with COM automation available

macOS, Linux, and InDesign Server are not supported.

## Install

Clone the repository and install its locked dependencies:

    git clone https://github.com/TechnoDiance23/indesign-mcp.git
    cd indesign-mcp
    npm ci

On Windows you can run `install.cmd` instead of `npm ci`; it checks the Node.js version first.

Then add the local stdio server to your AI client and restart or reload the client. The [client setup guide](docs/client-setup.md) covers Claude Desktop (MCPB extension or JSON config), Claude Code, OpenAI Codex, ChatGPT, and other MCP clients.

Set `INDESIGN_LAUNCH_IF_NEEDED=true` in the server environment if the bridge may start InDesign when no running instance is found. Without it, the tools connect only to an InDesign instance that is already running. `INDESIGN_BRIDGE_TIMEOUT_MS` (default 600,000 ms) stops a COM call that does not return, for example while InDesign shows a dialog, so that later calls are not blocked.

## Verify on your machine

Two commands prove whether the server works with your own InDesign. Neither sends anything anywhere; you decide what to share.

1. Open InDesign and wait until it has finished starting. Close any open dialog.
2. In the repository folder, install the locked dependencies:

       npm ci

3. Check the environment. This is read-only and never starts InDesign:

       npm run doctor

   Every check prints PASS, WARN, FAIL, or SKIP, and every warning or failure comes with a plain-English fix. It checks Windows, Node.js, PowerShell, the bridge scripts, InDesign's COM registration, whether InDesign is running and reachable, its version, `INDESIGN_TRUSTED_SCRIPT_DIR`, the UXP panel port, and `INDESIGN_BRIDGE_TIMEOUT_MS`. Add `-- --json` for machine-readable output. The command reads its own terminal's environment; your MCP client may set different values, so ask the client to run the `indesign_diagnose` tool to see the server's own view, including whether the UXP panel is connected.
4. Run the end-to-end smoke test:

       npm run smoke

   It starts the MCP server and talks to it over stdio exactly like an MCP client. It works only inside a new folder, `%TEMP%\indesign-mcp-smoke-<timestamp>`, generates its own small PNG (no downloads), and runs, in order: status, diagnose, create a document, add a text frame with Turkish characters (ğüşıöç İĞÜŞÖÇ), place the PNG, apply the built-in `[Basic Paragraph]` style, save, export a PDF, export the pages as PNG files, create a layout with a PDF, reopen the saved document, read its information back, and find and replace text. It checks every output file on disk (non-empty, `%PDF` header, PNG signature) and that the Turkish text and image link survive the round trip, and records timings.

   It connects only to an InDesign that is already open (pass `-- --launch` to let it start InDesign). Before each step that works on the active document it checks that the active document is its own, and it stops rather than touch one of yours; leave InDesign alone while it runs. At the end it closes only the documents it created, without saving. To also test a paragraph style created inside a style group, copy [`scripts/smoke/create-smoke-style.jsx`](scripts/smoke/create-smoke-style.jsx) into your `INDESIGN_TRUSTED_SCRIPT_DIR` and run `npm run smoke -- --style-script create-smoke-style.jsx`; passing that option is your approval to run that script.
5. Share the report. The smoke test prints the path of `smoke-report.md` (and `smoke-report.json`) in its folder. They contain the InDesign, Windows, Node.js, and package versions, the git commit, each step's result and timing, and the output file checks, but none of your document names; your profile folder appears as `%USERPROFILE%`. Attach `smoke-report.md` to an issue or pull request.

## Trusted JSX and the InDesign panel

JSX execution is disabled unless `INDESIGN_TRUSTED_SCRIPT_DIR` points to a folder you have chosen. The tool accepts only relative `.jsx` paths inside that folder and rejects absolute paths, traversal, and links that resolve outside it. The file is run with a fixed `$.evalFile` wrapper; a request cannot include inline JavaScript. The JSX tool never starts a new InDesign instance, even when `INDESIGN_LAUNCH_IF_NEEDED=true` is set.

JSX is full InDesign code, not a sandbox. It can change documents, files, and preferences or show dialogs. Inspect a script and have the user approve that specific script before running it. The MCP tool requires explicit confirmation; the UXP panel also requires the user to tick its approval box.

The dockable UXP panel is optional and off by default. Set `INDESIGN_PANEL_HTTP_ENABLED=true` to opt in. The panel API listens only on `127.0.0.1:4318` and creates a random 256-bit bearer token in memory when it starts. Pairing requires a POST from the exact panel origin with the exact Host header; status, script listing, execution, and the UXP command queue require the bearer token. The panel keeps the token in memory only. A port conflict or panel error is logged and does not stop the stdio MCP server.

The panel's UXP WebView and network permissions allow only `http://127.0.0.1:4318`. Load `uxp-panel/manifest.json` with Adobe UXP Developer Tool to develop or install the panel. The UXP document tools require the panel to be loaded and connected; they never fall back to COM or launch InDesign. See the [UXP bridge guide](docs/uxp-bridge.md) for actions, limits, timeouts, and the coordinate caveat.

## Try it

Ask your AI client for something like:

> Create a one-page A4 coffee-event poster with a warm cream background, a deep green title, a short description, and the date and venue. Save a new editable INDD file and a PDF in a temporary folder. Do not overwrite existing files.

Choose an output folder you trust, then review the resulting document in InDesign.

## Available tools

| Tool | What it does |
| --- | --- |
| `indesign_status` | Reports the InDesign version, the active document's name, and metadata for open documents. Connects only to a running InDesign. |
| `indesign_diagnose` | Read-only environment check with a pass/warn/fail result and a fix for each problem (same checks as `npm run doctor`, plus the UXP panel connection). Never starts InDesign and works on any platform. Simulation-tested only. |
| `indesign_create_layout` | Creates a new layout, saves an INDD file, and optionally exports a PDF. |
| `indesign_open_document` | Opens a document from an absolute Windows path. |
| `indesign_create_document` | Creates a new, unsaved document. |
| `indesign_add_text_frame` | Adds text to a page in the active document. |
| `indesign_save_active_document` | Saves the active document to its current path or a new path. |
| `indesign_export_pdf` | Exports the active or selected document to PDF. |
| `indesign_place_image` | Places a local PNG, JPEG, TIFF, PSD, AI, EPS, PDF, or SVG file in a new frame on a page of the active or selected document, fitted proportionally (default), filling the frame, or not at all. Returns the frame id and bounds. Simulation-tested only. |
| `indesign_export_page_images` | Exports all pages or a 1-based range such as `1-3,5` of the active or selected document to `<prefix>_001.png` (or `.jpg`) files in an existing folder at 72–600 ppi (default 150), with a JPEG quality option. Refuses to replace existing files unless `overwrite=true` and restores InDesign's export preferences afterwards. Simulation-tested only. |
| `indesign_apply_paragraph_style` | Applies an existing paragraph style, by name or `Group/Style` path, to every paragraph of a text frame identified by id (for example `frameId` from `indesign_add_text_frame`) in the active document. Keeps local overrides unless `clear_overrides=true`; never creates styles. Simulation-tested only. |
| `indesign_get_document_info` | Read-only summary of the active or selected document: name, saved and modified state, page count and size in points, facing pages, text frames (id, page index, bounds relative to the page, first 80 characters, overflow and lock state), placed graphics with file name and link status, paragraph and character style paths, and fonts. Lists are capped and marked `truncated`. Simulation-tested only. |
| `indesign_find_replace_text` | Plain-text (not GREP) find and change in the active or selected document. Counts matches only unless `dry_run=false` and `replace` are given; options `case_sensitive`, `whole_word`, and `include_locked` (default false). Clears InDesign's Find/Change fields before and after and restores its options. Simulation-tested only. |
| `indesign_run_trusted_script` | Runs a user-approved relative `.jsx` file in the configured trusted folder. |
| `indesign_uxp_status` | Reports UXP API and panel connection state and, when connected, active-document metadata. |
| `indesign_uxp_inspect_document` | Reads document, page, and text-frame metadata, overflow and locked state, and link health. |
| `indesign_uxp_read_text_frame` | Reads text from an explicitly identified frame, up to 50,000 characters. |
| `indesign_uxp_set_text_frame` | Replaces the full contents of an explicitly identified, unlocked frame. |
| `indesign_uxp_create_text_frame` | Creates a frame on an explicitly identified page using point bounds. |
| `indesign_uxp_list_paragraph_styles` | Lists paragraph styles and group paths for an identified document. |
| `indesign_uxp_apply_paragraph_style` | Applies a listed paragraph style to a frame or one paragraph, preserving overrides. |

## Limits

- A layout request supports up to 20 pages, 120 elements in total, 30 elements per page, 5,000 text characters, and 12 local images.
- Text controls are font size, color, and alignment. Tables, master pages, advanced typography, font selection, and print preflight are not implemented.
- Images must already exist as local files. The server does not download or generate images.
- PDF export uses InDesign's current export settings. Page image export sets only resolution, page range, single pages instead of spreads, and JPEG quality; other PNG/JPEG settings (color space, anti-aliasing, bleed, transparency) come from InDesign's current preferences.
- Page images are numbered by page position in the document, not by the page numbers shown in InDesign. SVG placement needs InDesign 2020 or later; PDF and AI files place their first page or artboard with InDesign's current place settings.
- `indesign_find_replace_text` matches plain text only, up to 255 characters for the find and the replacement text; a caret (`^`) matches literally, a line break matches a paragraph break, and a tab matches a tab. Hidden layers and master pages are not searched. It resets InDesign's Find/Change dialog fields when it finishes. Count first (the default), then replace.
- `indesign_get_document_info` lists at most 200 text frames, 200 graphics, 300 paragraph styles, 300 character styles, and 100 fonts.
- Editing tools change the active document. Overwriting a PDF or existing page images requires an explicit option; review paths before a tool call.
- UXP tools accept `timeout_ms` from 1,000 to 120,000 (default 30,000). A timed-out write may still complete, so inspect the document before retrying; retrying frame creation can create a duplicate.

## Privacy and data flow

- The server talks to the AI client over local stdio. COM tools use local Windows COM automation; the opt-in UXP tools use the local InDesign panel over loopback HTTP. This repository contains no project-operated remote service or upload endpoint.
- The panel API is disabled by default, binds only to IPv4 loopback, and requires exact-origin pairing plus a bearer token. These controls do not protect against a malicious process running as the same Windows user; treat same-user local processes as trusted.
- Trusted scripts run with InDesign's full local permissions and are not sandboxed.
- The AI client and its provider process prompts and tool results under their own policies. `indesign_status` can return open document names, full local paths, and page counts; `indesign_get_document_info` also returns the first 80 characters of each text frame, linked file names, style names, and font names.
- `npm run doctor` and `npm run smoke` run locally and send nothing anywhere. The smoke test's reports leave out your document names and show your profile folder as `%USERPROFILE%`; read them before you share them.
- The server runs with the Windows permissions of the account that starts it. It requires no API key; `npm ci` contacts the npm registry.

## Contributing

Issues and pull requests are welcome; there is no guaranteed response time. Keep reports reproducible and never include private documents, PDFs, credentials, personal screenshots, local configuration backups, or unredacted machine paths. See [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md), and the [Code of Conduct](CODE_OF_CONDUCT.md). Changes are listed in the [changelog](CHANGELOG.md).

## Credits

Developed by Mehmet Timur AKGÜL with AI-assisted tooling, including Claude (Anthropic) and OpenAI Codex.

**Part of the Turquastra Open Source portfolio**, together with [turquastra-atlas](https://github.com/TechnoDiance23/turquastra-atlas), [turquastra-world-data](https://github.com/TechnoDiance23/turquastra-world-data), and [league-of-nations-bot](https://github.com/TechnoDiance23/league-of-nations-bot).

## License and references

The source code is released under the [MIT License](LICENSE). The logo and other files in [`docs/brand/`](docs/brand/README.md) are © 2026 Mehmet Timur AKGÜL, all rights reserved, and are not covered by the MIT License.

- [Adobe InDesign developer resources](https://developer.adobe.com/indesign/)
- [Adobe measurements and positioning](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/)
- [Adobe document measurement settings](https://developer.adobe.com/indesign/uxp/resources/recipes/document-changes/)
- [Model Context Protocol](https://modelcontextprotocol.io/)
