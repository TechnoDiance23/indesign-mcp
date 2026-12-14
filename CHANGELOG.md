# Changelog

All notable changes to this project are documented in this file. The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html). Each release also has a short Turkish summary (Türkçe özet).

## [Unreleased]

## [0.4.0] - 2026-12-13

First release after 0.2.0. Version 0.3.0 was prepared on 2026-12-04 but never tagged or published, and the planned 0.3.1 bug-fix release was folded into this one; their changes are listed here. This is a minor release because it adds the UXP document tools, five COM tools, and a diagnostics tool alongside the fixes.

### Changed

- The npm package name is now `@turquastra/indesign-mcp`, and `server.json` points the MCP Registry at it. The unscoped name `indesign-mcp` on npm belongs to an unrelated project, so the previous metadata would have referred to someone else's package. The MCPB bundle and the `indesign-mcp` command keep their names.

### Added

- `indesign_diagnose`, a read-only MCP tool, and `npm run doctor` (also installed as the `indesign-mcp-doctor` command), which share the same checks: Windows, Node.js version, PowerShell (which one, version, bitness), the bridge scripts, InDesign's COM ProgID registration, whether InDesign is running and reachable through a short connect-only status call, the InDesign version, `INDESIGN_TRUSTED_SCRIPT_DIR`, the UXP panel API (and, inside the server, whether a panel is connected), `INDESIGN_BRIDGE_TIMEOUT_MS`, and `INDESIGN_LAUNCH_IF_NEEDED`. Each check reports pass, warn, fail, or skip with a plain-English fix. They never start InDesign; the PowerShell side is a fixed, parameterless, read-only probe (`bridge/diagnose.ps1`). Off Windows the OS check fails and the rest are skipped.
- `npm run smoke` (`scripts/smoke-test.mjs`), a real-environment smoke test for Windows with InDesign open. It talks to the MCP server over stdio like a client, works only in a new `%TEMP%\indesign-mcp-smoke-<timestamp>` folder with a PNG it generates itself, runs status, diagnose, document creation, Turkish text, image placement, a paragraph style, save, PDF and PNG export, a layout with PDF, reopening, document info, and find/replace, verifies the files on disk, checks before each active-document step that the active document is its own, closes only its own documents without saving, and writes `smoke-report.json` and `smoke-report.md` with versions, git commit, timings, and file checks (profile folder shown as `%USERPROFILE%`). Off Windows it refuses with a clear message. It has not yet been run against real InDesign.
- COM tools `indesign_get_document_info` (read-only summary of the active or an indexed document: saved state, pages and page size in points, facing pages, text frames with page, bounds, an 80-character preview, overflow and lock state, placed graphics with link status, paragraph and character style paths, and fonts; capped lists with a `truncated` flag; scripting units are restored) and `indesign_find_replace_text` (plain-text find/change that only counts matches unless `dry_run=false`; `case_sensitive`, `whole_word`, `include_locked`; carets are escaped so text matches literally; InDesign's Find/Change fields are cleared before and after and its options restored). Both connect only to a running InDesign and are covered by the COM simulation and unit tests only.
- An ExtendScript (ES3) gate in the test suite: every COM tool's generated script, the bundled `.jsx` files, and the smoke test's cleanup script are parsed strictly as ECMAScript 3 with acorn and checked for ES5+ library calls that ExtendScript lacks (`Array.prototype.indexOf`/`forEach`/`map`/`filter`/`reduce`, `String.prototype.trim`, `JSON`, `Object.keys`, `Array.isArray`, `Date.now`, and others). `acorn` and `acorn-walk` are new development dependencies only.
- `indesign_status` also returns `activeDocumentName`.
- COM tools `indesign_place_image` (place a local PNG, JPEG, TIFF, PSD, AI, EPS, PDF, or SVG file in a new frame with proportional, fill, or no fitting), `indesign_export_page_images` (export all pages or a 1-based range to numbered PNG or JPEG files at 72–600 ppi; refuses to overwrite without `overwrite=true` and restores InDesign's export preferences), and `indesign_apply_paragraph_style` (apply an existing paragraph style, optionally given as `Group/Style`, to all paragraphs of a text frame found by id; never creates styles). They are covered by the COM simulation and unit tests only and have not been run in real InDesign.
- Opt-in UXP MCP tools for bridge status, document/page/text-frame inspection and link health, capped frame text reads, whole-frame text replacement, text-frame creation, and paragraph-style listing and application. They use fixed allowlisted actions and require the loaded UXP panel; they do not use COM or launch InDesign.
- An optional per-call UXP wait timeout (`timeout_ms`); write timeouts warn that the panel may still have completed the action.
- `INDESIGN_BRIDGE_TIMEOUT_MS` (default 10 minutes) for COM calls.
- `install.cmd`, an English counterpart of the Turkish `Kurulum.cmd` install helper.
- npm and MCP Registry package metadata and automated MCPB validation and release packaging.
- Automated tests: a simulation of the full UXP path (queue, panel HTTP API, unmodified `panel.js` and `shell.js`, simulated message bridge, mock InDesign DOM), COM bridge timeout and cancellation tests, UXP queue unit tests, and PowerShell transport tests against every available shell. None of these replace testing in a real InDesign host.
- CI coverage for Node.js 22, 24, and 26, a `windows-latest` CI job, Dependabot configuration, a Contributor Covenant 2.1 Code of Conduct, and project brand assets in `docs/brand/` (not covered by the MIT License).

### Fixed

- `indesign_status` could start InDesign when `INDESIGN_LAUNCH_IF_NEEDED=true`, although its description says it connects only to a running instance. It is now connect-only, like the other read-only tools.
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
- The COM bridge (script generation, PowerShell process handling, and the call queue) moved from `src/index.js` into `src/com-bridge.js`, so the doctor command and the smoke test reuse it; behaviour is unchanged.
- Release metadata checks moved to `scripts/check-release-metadata.mjs` (`npm run check:metadata`) and now also require a changelog entry for the release.
- GitHub Actions are pinned to full commit SHAs, checkouts no longer persist credentials, and the MCPB CLI used in CI is pinned to one version. The release workflow tests and builds in a read-only job; a separate job with write access only publishes the built package, now with a `.sha256` checksum file.

### Türkçe özet

- 0.2.0'dan sonraki ilk sürüm. 2026-12-04'te hazırlanan 0.3.0 hiç etiketlenmedi ve yayımlanmadı; planlanan 0.3.1 düzeltme sürümü de bu sürüme katıldı. Yeni UXP belge araçları, beş COM aracı ve bir tanılama aracı eklendiği için küçük (minor) sürüm olarak yayımlanır.
- Eklendi: Salt okunur `indesign_diagnose` MCP aracı ve aynı denetimleri terminalde yapan `npm run doctor` (`indesign-mcp-doctor` komutu): Windows, Node.js, PowerShell, köprü betikleri, InDesign COM kaydı, InDesign'ın çalışıp kısa bir yalnız-bağlan durum çağrısıyla erişilebilmesi, InDesign sürümü, güvenilen betik klasörü, UXP panel API'si, köprü zaman aşımı ve başlatma ayarı; her denetim geçti/uyarı/başarısız/atlandı sonucunu ve sade bir çözüm önerisini verir, InDesign'ı asla başlatmaz. Kurulu InDesign ile Windows'ta tüm COM iş akışını MCP istemcisi gibi stdio üzerinden sınayan, yalnızca yeni bir `%TEMP%` klasöründe çalışan, yalnız kendi belgelerini kaydetmeden kapatan ve `smoke-report.json` ile `smoke-report.md` yazan `npm run smoke` (henüz gerçek InDesign'da çalıştırılmadı). Belge özetini okuyan `indesign_get_document_info` ve varsayılan olarak yalnızca eşleşmeleri sayan düz metin bulma/değiştirme aracı `indesign_find_replace_text` COM araçları (yalnızca simülasyon ve birim testleriyle doğrulandı). Üretilen her ExtendScript'i katı ECMAScript 3 olarak ayrıştıran ve ExtendScript'te olmayan ES5+ çağrılarını yakalayan test kapısı (`acorn` ve `acorn-walk` yalnızca geliştirme bağımlılığıdır). `indesign_status` artık `activeDocumentName` alanını da döndürür.
- Eklendi: Yerel görseli sayfaya yerleştiren `indesign_place_image`, sayfaları numaralı PNG veya JPEG dosyalarına aktaran `indesign_export_page_images` (üzerine yazmak için `overwrite=true` gerekir, dışa aktarma tercihleri geri yüklenir) ve mevcut bir paragraf stilini kimliğiyle belirtilen metin çerçevesine uygulayan `indesign_apply_paragraph_style` COM araçları (yalnızca simülasyon ve birim testleriyle doğrulandı, gerçek InDesign'da çalıştırılmadı); isteğe bağlı UXP belge araçları, UXP çağrıları için `timeout_ms`, COM çağrıları için `INDESIGN_BRIDGE_TIMEOUT_MS`, İngilizce `install.cmd`, npm ve MCP Registry paket bilgileri ile otomatik MCPB doğrulama ve sürüm paketi oluşturma, tam UXP yolunu ve COM köprüsünü simüle eden otomatik testler, Node 22, 24 ve 26 ile Windows CI işleri, Dependabot, Davranış Kuralları ve `docs/brand/` altındaki marka dosyaları (MIT lisansı kapsamında değildir).
- Düzeltildi: `indesign_status`, açıklamasının aksine `INDESIGN_LAUNCH_IF_NEEDED=true` iken InDesign'ı başlatabiliyordu; artık diğer salt okunur araçlar gibi yalnız çalışan InDesign'a bağlanır. COM verisi artık komut satırı yerine standart giriş üzerinden gönderilir; `panel.js` sözdizimi hatası giderildi; dönmeyen COM çağrıları artık sonraki çağrıları sonsuza dek engellemez; istemcinin iptal ettiği istekler sonradan çalışmaz; panel dosyası okuma hatası sunucuyu kapatmaz; okunamayan bir alt klasör diğer güvenilen betikleri gizlemez; hata mesajlarındaki Türkçe etiketler İngilizceye çevrildi.
- Değişti: COM köprüsü kodu, doctor komutu ve smoke testi de kullanabilsin diye `src/index.js` içinden `src/com-bridge.js` dosyasına taşındı (davranış değişmedi); desteklenen en düşük Node.js sürümü 22 oldu; isteğe bağlı panel API'si, EOF ve sonlandırma sinyalleri dahil, stdio bağlantısıyla birlikte kapanır; UXP paneli ve sunucu mesajları İngilizce oldu; istemci kurulum kılavuzu güncel resmî belgelere göre yeniden yazıldı; GitHub Actions adımları tam commit SHA'larına, CI'daki MCPB aracı tek bir sürüme sabitlendi; sürüm iş akışı testi ve paketlemeyi salt okunur bir işte yapar, yazma yetkili ayrı iş yalnızca paketi `.sha256` sağlama dosyasıyla yayımlar.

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
