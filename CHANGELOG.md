# Changelog

## Unreleased

### English

- Added opt-in UXP MCP tools for bridge status, document/page/text-frame inspection and link health, capped frame text reads, whole-frame text replacement, text-frame creation, and paragraph-style listing/application. These use fixed allowlisted actions and require the loaded UXP panel; they do not use COM or launch InDesign.
- Added an optional per-call UXP wait timeout; write timeouts warn that the panel may still have completed the action and should be inspected before retrying.
- Documented UXP runtime limits and InDesign's unnormalized ruler-zero coordinate behavior in English and Turkish.

### Türkçe

- Köprü durumu, belge/sayfa/metin çerçevesi incelemesi ve bağlantı sağlığı, sınırlandırılmış çerçeve metni okuma, çerçevenin tüm metnini değiştirme, metin çerçevesi oluşturma ve paragraf stili listeleme/uygulama için isteğe bağlı UXP MCP araçları eklendi. Sabit izin listesindeki işlemleri kullanır, yüklenmiş UXP panelini gerektirir; COM kullanmaz veya InDesign'ı başlatmaz.
- Araç çağrısı başına isteğe bağlı UXP bekleme zaman aşımı eklendi; yazma zaman aşımında işlemin panelde tamamlanmış olabileceği ve yeniden denemeden önce belgenin incelenmesi gerektiği bildirilir.
- UXP çalışma zamanı sınırları ve normalize edilmeyen cetvel-sıfır koordinat davranışı İngilizce ve Türkçe belgelendi.

## 0.3.0 — 2026-12-04

### English

- Added npm and MCP Registry package metadata and automated MCPB validation and release packaging.
- The optional panel API now closes with the stdio connection, including EOF and termination signals.
- Raised the minimum supported Node.js version to 22 and added CI coverage for Node 22, 24, and 26.

### Türkçe

- npm ve MCP Registry paket bilgileri ile otomatik MCPB doğrulama ve sürüm paketi oluşturma eklendi.
- İsteğe bağlı panel API'si, EOF ve sonlandırma sinyalleri dahil, stdio bağlantısıyla birlikte kapanır.
- Desteklenen en düşük Node.js sürümü 22'ye yükseltildi; CI, Node 22, 24 ve 26 sürümlerini kapsar.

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
