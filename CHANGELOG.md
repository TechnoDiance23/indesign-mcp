# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Each release also has a short Turkish summary (Türkçe özet).

## [Unreleased]

## [0.4.0] - 2026-12-13

First release after 0.2.0. Version 0.3.0 was prepared on 2026-12-04 but never tagged or published, and the planned 0.3.1 bug-fix release was folded into this one; their changes are listed here. This is a minor release because it adds the UXP document tools and three COM tools alongside the fixes.

### Changed

- The npm package name is now `@turquastra/indesign-mcp`, and `server.json` points the MCP Registry at it. The unscoped name `indesign-mcp` on npm belongs to an unrelated project, so the previous metadata would have referred to someone else's package. The MCPB bundle and the `indesign-mcp` command keep their names.

### Added

- COM tools `indesign_place_image` (place a local PNG, JPEG, TIFF, PSD, AI, EPS, PDF, or SVG file in a new frame with proportional, fill, or no fitting), `indesign_export_page_images` (export all pages or a 1-based range to numbered PNG or JPEG files at 72–600 ppi; refuses to overwrite without `overwrite=true` and restores InDesign's export preferences), and `indesign_apply_paragraph_style` (apply an existing paragraph style, optionally given as `Group/Style`, to all paragraphs of a text frame found by id; never creates styles). They are covered by the COM simulation and unit tests only and have not been run in real InDesign.
- Opt-in UXP MCP tools for bridge status, document/page/text-frame inspection and link health, capped frame text reads, whole-frame text replacement, text-frame creation, and paragraph-style listing and application. They use fixed allowlisted actions and require the loaded UXP panel; they do not use COM or launch InDesign.
- An optional per-call UXP wait timeout (`timeout_ms`); write timeouts warn that the panel may still have completed the action.
- `INDESIGN_BRIDGE_TIMEOUT_MS` (default 10 minutes) for COM calls.
- `install.cmd`, an English counterpart of the Turkish `Kurulum.cmd` install helper.
- npm and MCP Registry package metadata and automated MCPB validation and release packaging.
- Automated tests: a simulation of the full UXP path (queue, panel HTTP API, unmodified `panel.js` and `shell.js`, simulated message bridge, mock InDesign DOM), COM bridge timeout and cancellation tests, UXP queue unit tests, and PowerShell transport tests against every available shell. None of these replace testing in a real InDesign host.
- CI coverage for Node.js 22, 24, and 26, a `windows-latest` CI job, Dependabot configuration, a Contributor Covenant 2.1 Code of Conduct, and project brand assets in `docs/brand/` (not covered by the MIT License).

### Fixed

- COM payloads are sent to the PowerShell bridge over standard input instead of the command line. Before, schema-valid requests above about 24,000 encoded characters were rejected by the Windows command-line length limit.
- The UXP panel WebView script (`panel.js`) contained a syntax error, so the panel could not pair, poll, or run scripts and every `indesign_uxp_*` tool was unusable. This affected only unreleased code; no published release contained it.
- A COM call that never returned (for example while InDesign shows a modal dialog) blocked every later COM tool until restart. Hung bridge processes are now stopped after `INDESIGN_BRIDGE_TIMEOUT_MS`.
- Requests cancelled by the MCP client could still run later: queued COM calls are now skipped and queued UXP commands are withdrawn before the panel receives them.
- A read error while serving a panel asset could terminate the whole MCP server through an unhandled stream error; the panel API now answers 503 or 500 instead.
- One unreadable subfolder in `INDESIGN_TRUSTED_SCRIPT_DIR` hid every other trusted script from the panel listing.
- Error messages for missing output folders contained Turkish labels.

### Changed

- The minimum supported Node.js version is now 22.
- The optional panel API now closes with the stdio connection, including EOF and termination signals.
- The UXP panel user interface, server messages, and source comments are now in English.
- The client setup guide was rewritten against current vendor documentation (Claude Desktop, Claude Code, OpenAI Codex, ChatGPT) and corrected: the Claude Code example placed the server name directly after `--env`, and the Codex example used a multi-line inline TOML table, which is invalid TOML 1.0.
- Release metadata checks moved to `scripts/check-release-metadata.mjs` (`npm run check:metadata`) and now also require a changelog entry for the release.
- GitHub Actions are pinned to full commit SHAs, checkouts no longer persist credentials, and the MCPB CLI used in CI is pinned to one version. The release workflow tests and builds in a read-only job; a separate job with write access only publishes the built package, now with a `.sha256` checksum file.

### Türkçe özet

- 0.2.0'dan sonraki ilk sürüm. 2026-12-04'te hazırlanan 0.3.0 hiç etiketlenmedi ve yayımlanmadı; planlanan 0.3.1 düzeltme sürümü de bu sürüme katıldı. Yeni UXP belge araçları ve üç COM aracı eklendiği için küçük (minor) sürüm olarak yayımlanır.
- Eklendi: Yerel görseli sayfaya yerleştiren `indesign_place_image`, sayfaları numaralı PNG veya JPEG dosyalarına aktaran `indesign_export_page_images` (üzerine yazmak için `overwrite=true` gerekir, dışa aktarma tercihleri geri yüklenir) ve mevcut bir paragraf stilini kimliğiyle belirtilen metin çerçevesine uygulayan `indesign_apply_paragraph_style` COM araçları (yalnızca simülasyon ve birim testleriyle doğrulandı, gerçek InDesign'da çalıştırılmadı); isteğe bağlı UXP belge araçları, UXP çağrıları için `timeout_ms`, COM çağrıları için `INDESIGN_BRIDGE_TIMEOUT_MS`, İngilizce `install.cmd`, npm ve MCP Registry paket bilgileri ile otomatik MCPB doğrulama ve sürüm paketi oluşturma, tam UXP yolunu ve COM köprüsünü simüle eden otomatik testler, Node 22, 24 ve 26 ile Windows CI işleri, Dependabot, Davranış Kuralları ve `docs/brand/` altındaki marka dosyaları (MIT lisansı kapsamında değildir).
- Düzeltildi: COM verisi artık komut satırı yerine standart giriş üzerinden gönderilir; `panel.js` sözdizimi hatası giderildi; dönmeyen COM çağrıları artık sonraki çağrıları sonsuza dek engellemez; istemcinin iptal ettiği istekler sonradan çalışmaz; panel dosyası okuma hatası sunucuyu kapatmaz; okunamayan bir alt klasör diğer güvenilen betikleri gizlemez; hata mesajlarındaki Türkçe etiketler İngilizceye çevrildi.
- Değişti: Desteklenen en düşük Node.js sürümü 22 oldu; isteğe bağlı panel API'si, EOF ve sonlandırma sinyalleri dahil, stdio bağlantısıyla birlikte kapanır; UXP paneli ve sunucu mesajları İngilizce oldu; istemci kurulum kılavuzu güncel resmî belgelere göre yeniden yazıldı; GitHub Actions adımları tam commit SHA'larına, CI'daki MCPB aracı tek bir sürüme sabitlendi; sürüm iş akışı testi ve paketlemeyi salt okunur bir işte yapar, yazma yetkili ayrı iş yalnızca paketi `.sha256` sağlama dosyasıyla yayımlar.

## [0.2.0] - 2026-12-04

### Added

- An optional trusted-folder JSX tool. It accepts relative `.jsx` paths only, resolves canonical paths, rejects traversal and outside symlinks, requires explicit approval, and never starts a new InDesign instance.
- An opt-in UXP panel with active-document status and a local script picker.
- A loopback-only HTTP API with exact Host/Origin validation, same-origin pairing, an in-memory 256-bit bearer token, and a confirmation gate for script execution. The stdio MCP tools remain available if the optional panel API cannot start.
- English and Turkish setup and security guidance for trusted scripts, the UXP manifest, local network permissions, and panel installation.

The panel was not loaded into InDesign during this release work.

### Türkçe özet

- Yalnızca açıkça yapılandırılmış klasördeki göreli `.jsx` yollarını kabul eden güvenilen-betik aracı eklendi. Kanonik yol kontrolü, dizin geçişi ve dış bağlantı reddi, açık onay ve yeni InDesign örneği başlatmama davranışı var.
- Etkin belge durumunu ve yerel betik seçiciyi gösteren isteğe bağlı UXP paneli eklendi.
- Tam Host/Origin kontrolü, aynı-kaynak eşleştirmesi, bellekte 256 bit bearer token ve çalıştırma onayı kullanan loopback HTTP API'si eklendi.
- Güvenilen betikler, UXP manifesti, yerel ağ izinleri ve panel kurulumu için İngilizce ve Türkçe belgeler eklendi.

[Unreleased]: https://github.com/TechnoDiance23/indesign-mcp/compare/v0.4.0...HEAD
[0.4.0]: https://github.com/TechnoDiance23/indesign-mcp/compare/v0.2.0...v0.4.0
[0.2.0]: https://github.com/TechnoDiance23/indesign-mcp/releases/tag/v0.2.0
