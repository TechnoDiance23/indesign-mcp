# Changelog

## 0.2.0 — 2026-12-04

### English

- Added an optional trusted-folder JSX tool. It accepts relative `.jsx` paths only, resolves canonical paths, rejects traversal and outside symlinks, requires explicit approval, and never starts a new InDesign instance.
- Added an opt-in UXP panel with active-document status and a local script picker.
- Added a loopback-only HTTP API with exact Host/Origin validation, same-origin pairing, an in-memory 256-bit bearer token, and a confirmation gate for script execution. The existing stdio MCP tools remain available if the optional panel API cannot start.
- Added English and Turkish setup and security guidance for trusted scripts, the UXP manifest, local network permissions, and panel installation.

### Türkçe

- Yalnızca açıkça yapılandırılmış klasördeki göreli `.jsx` yollarını kabul eden güvenilen-betik aracı eklendi. Kanonik yol kontrolü, dizin geçişi ve dış bağlantı reddi, açık onay ve yeni InDesign örneği başlatmama davranışı var.
- Etkin belge durumunu ve yerel betik seçiciyi gösteren isteğe bağlı UXP paneli eklendi.
- Tam Host/Origin kontrolü, aynı-kaynak eşleştirmesi, bellekte 256 bit bearer token ve çalıştırma onayı kullanan loopback HTTP API'si eklendi. İsteğe bağlı panel API'si başlayamazsa stdio MCP araçları kullanılabilir kalır.
- Güvenilen betikler, UXP manifesti, yerel ağ izinleri ve panel kurulumu için İngilizce ve Türkçe kurulum/güvenlik belgeleri eklendi.

The panel has not been loaded into InDesign during this release work. Package and host loading should be verified with Adobe UXP Developer Tool before distribution.
