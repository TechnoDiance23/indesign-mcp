# Contributing

Issues and pull requests are welcome. Maintainers review contributions periodically; there is no guaranteed response time. Everyone taking part is expected to follow the [Code of Conduct](CODE_OF_CONDUCT.md).

## Development setup

    npm ci
    npm test
    npm run check:metadata

- Node.js 22 or newer is required.
- The PowerShell bridge tests run when `pwsh` (or, on Windows, `powershell.exe`) is on `PATH` and are skipped otherwise. CI requires them.
- The COM simulation tests use a POSIX test double and run on Linux and macOS. No test talks to a real InDesign; if you verify a change in InDesign, say which version and what you checked.
- Every script sent to InDesign must be ExtendScript (ECMAScript 3). `test/extendscript-es3.test.js` calls every COM tool and rejects ES5+ syntax and library calls; give a new COM tool a success-path input there.
- On Windows with InDesign open, `npm run doctor` checks the environment and `npm run smoke` runs the COM tools end to end in a temporary folder. Attach the resulting `smoke-report.md` to a pull request that changes COM behaviour.
- `npx --yes @anthropic-ai/mcpb validate manifest.json` checks the Desktop Extension manifest.

## Pull requests

- Describe the user problem and the change, and explain how it was verified. Do not describe simulated or untested behaviour as tested in InDesign.
- Keep changes focused. Add or update tests for bug fixes.
- Write code, comments, messages, and English documentation in English. Keep `README.tr.md` and `docs/client-setup.tr.md` consistent when you change their English counterparts, or note that the translation needs an update.
- Use [Conventional Commits](https://www.conventionalcommits.org/) (`fix:`, `feat:`, `docs:`, `chore:` …).
- When a change is user-visible, add it to the `Unreleased` section of `CHANGELOG.md`.
- Never include private InDesign documents, PDFs, personal screenshots, credentials, API keys, local configuration backups, or absolute paths from your computer. Use a disposable sample document and redact usernames and file paths from logs.
- Do not add arbitrary script-execution tools or send document data to a third-party service without a design discussion first.

By submitting a contribution, you agree that it may be distributed under this project's MIT License. The files in `docs/brand/` are not MIT-licensed; do not modify them in unrelated pull requests.
