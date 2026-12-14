# UXP bridge tools

## English

The UXP bridge adds a fixed set of MCP tools that call InDesign through the optional UXP panel. It does not accept or evaluate code supplied in a tool request. The only actions are `status`, `inspect_document`, `read_text_frame`, `set_text_frame`, `create_text_frame`, `list_paragraph_styles`, and `apply_paragraph_style`.

### Enable and connect

1. Set `INDESIGN_PANEL_HTTP_ENABLED=true` in the MCP server environment and restart the server.
2. Install or load `uxp-panel/manifest.json` in InDesign with UXP Developer Tool.
3. Open the InDesign MCP panel and leave it connected to the local API.
4. Call `indesign_uxp_status` to check the API and panel connection.

The bridge needs both the local MCP panel API and a live UXP panel poller. These tools do not fall back to COM and do not launch InDesign. If the panel is not connected, the status tool reports that state and other tools return a connection error. Every UXP tool accepts an optional `timeout_ms` from 1,000 to 120,000 milliseconds; the default is 30,000 milliseconds. The in-memory queue supports at most 128 pending commands and has a 120-second maximum timeout ceiling. Queue state and pending commands are not persisted across server restarts.

A timeout ends the MCP server's wait; it does not cancel a UXP action already delivered to the panel. If the MCP client cancels a request before the panel has picked it up, the command is withdrawn from the queue and never runs; once delivered, it can no longer be stopped. A write may still complete after the tool reports a timeout. Inspect the target document before retrying and do not retry blindly, especially for frame creation, which could create a duplicate. An MCP client may also stop waiting independently of `timeout_ms`.

### Tools

| Tool | Input and behavior |
| --- | --- |
| `indesign_uxp_status` | No input. Reports whether the opt-in API is enabled/listening and whether the UXP poller is connected. When connected, also returns document count and active-document metadata. Read-only and idempotent. |
| `indesign_uxp_inspect_document` | Optional `document_id`; omitting it inspects the active document. Returns document metadata, pages, text-frame metadata, IDs, locked state, per-frame overflow state, link-health summary/issues, and truncation flags. It examines at most 1,000 pages, 2,000 text frames, and 2,000 links per call. Does not return frame text. Read-only and idempotent. |
| `indesign_uxp_read_text_frame` | Requires `document_id` and `text_frame_id`, positive numeric DOM IDs from inspection. Reads one frame's text, with a 50,000-character cap and a truncation flag. Read-only and idempotent. |
| `indesign_uxp_set_text_frame` | Requires `document_id`, `text_frame_id`, and `text`. Replaces the entire contents of that explicitly identified frame; locked frames are rejected. Text is capped at 50,000 characters. This modifies the document. Marked destructive and idempotent because repeating the same set operation leaves the same contents. If it times out, inspect before retrying. |
| `indesign_uxp_create_text_frame` | Requires `document_id`, `page_id`, `bounds_pt`, and `text`. IDs are positive safe-integer DOM IDs from inspection. Bounds are `[top, left, bottom, right]` in points relative to InDesign's current ruler zero point, with positive width/height and each coordinate within ±200,000 points. Text is capped at 50,000 characters. This creates a new frame and is marked destructive. If it times out, inspect before retrying to avoid duplicates. |
| `indesign_uxp_list_paragraph_styles` | Requires `document_id`. Lists up to 1,000 paragraph-style IDs, names, and group paths for that document; results may be truncated. Read-only and idempotent. |
| `indesign_uxp_apply_paragraph_style` | Requires `document_id`, `text_frame_id`, and `paragraph_style_id` from the style list. Applies the style to every paragraph in the frame, or only the zero-based `paragraph_index` when supplied. Formatting overrides are preserved. This modifies the document and is marked destructive/idempotent. If it times out, inspect before retrying. |

All seven tools also accept the optional `timeout_ms` field described above.

The inspection result supplies document, page, and frame IDs for later calls. IDs identify InDesign DOM objects in the running session; inspect again if the target document or frame has changed. The paragraph-style list supplies style IDs for `indesign_uxp_apply_paragraph_style`.

### Runtime limits and coordinate handling

- The panel must be loaded in InDesign and actively polling the local API. Merely setting the environment variable does not load the panel.
- UXP tool results and actions depend on the installed InDesign UXP runtime and current document state. The bridge actions have not been verified end to end in an InDesign host. Automated tests load the unmodified panel scripts with a simulated WebView, message bridge, and InDesign DOM; they verify the queue, HTTP API, and command validation, not real InDesign behaviour. Existing COM verification does not verify these actions.
- Encoded queue inputs and UXP command results are capped at 512 KiB; text tools apply the stricter 50,000-character cap before queueing.
- `bounds_pt` numbers are passed to InDesign as point values in `geometricBounds` order. Adobe documents coordinates as relative to the current ruler zero point; this tool does not set or normalize that zero point. Coordinate behavior has not been host-verified, so visually check new frame placement in InDesign before saving or relying on it. See [Adobe's measurements and positioning guide](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/).
- Inspection examines at most 1,000 pages, 2,000 text frames, and 2,000 links per call; its `truncated` flags indicate when it reaches those caps. It reports each frame's UXP `overflows` state and character count, plus link counts for missing, inaccessible, out-of-date, embedded, normal, and unknown statuses. Link issues include names and IDs for non-normal/non-embedded statuses. It does not extract all stories, threaded-frame chains, formatting, or layout details. Text read responses may be truncated at 50,000 characters.
- `set_text_frame` replaces all frame contents and does not preserve the previous text. It does not offer partial replacement, formatting, or frame deletion. `create_text_frame` does not provide styling or automatic threading controls.
- Paragraph-style application changes the paragraph style of a whole frame or one paragraph and preserves local formatting overrides (the UXP API's `clearingOverrides` argument is false). See [Adobe's Paragraph API](https://developer.adobe.com/indesign/uxp/dom/api/p/paragraph/). Character styles and direct character formatting are not exposed by these tools.
- Existing COM tools such as `indesign_status`, `indesign_add_text_frame`, save, and PDF export remain available under their existing behavior. UXP tools do not route through those COM tools.
- `indesign_apply_paragraph_style` is a separate COM tool: it needs no panel, works on the active document, and takes a style name or `Group/Style` path instead of a style ID. `indesign_uxp_apply_paragraph_style` remains the UXP way to apply a style by ID.

The fixed document-action queue is separate from the trusted-folder JSX runner. The JSX runner continues to require an explicitly configured trusted directory and per-script confirmation; JSX has InDesign's full local permissions. The fixed UXP actions never evaluate request-supplied code.

The local queue and panel API use loopback HTTP. The API remains opt-in and uses the existing panel pairing and bearer-token controls. These controls limit remote and cross-origin browser exposure; they do not authenticate against a malicious process running as the same Windows user. Such a process can reach loopback and spoof request headers, so treat processes under that account as trusted. See [the client setup guide](client-setup.md) for panel installation context.

## Türkçe

UXP köprüsü, isteğe bağlı UXP paneli üzerinden InDesign'a ulaşan sabit MCP araçları ekler. Araç isteğinden gelen kodu kabul etmez veya değerlendirmez. İzin verilen tek işlemler `status`, `inspect_document`, `read_text_frame`, `set_text_frame`, `create_text_frame`, `list_paragraph_styles` ve `apply_paragraph_style` olarak sabitlenmiştir.

### Etkinleştirme ve bağlanma

1. MCP sunucusunun ortamında `INDESIGN_PANEL_HTTP_ENABLED=true` ayarla ve sunucuyu yeniden başlat.
2. `uxp-panel/manifest.json` dosyasını UXP Developer Tool ile InDesign'a yükle veya InDesign içinde aç.
3. InDesign MCP panelini aç ve yerel API'ye bağlı tut.
4. API ve panel bağlantısını denetlemek için `indesign_uxp_status` çağır.

Köprü hem yerel MCP panel API'sini hem de çalışan UXP panel yoklayıcısını gerektirir. Bu araçlar COM'a geri dönmez ve InDesign'ı başlatmaz. Panel bağlı değilse durum aracı bunu bildirir, diğer araçlar bağlantı hatası döndürür. Her UXP aracı 1.000–120.000 milisaniye aralığında isteğe bağlı `timeout_ms` kabul eder; varsayılan 30.000 milisaniyedir. Bellek içi kuyruk en fazla 128 bekleyen komutu tutar ve zaman aşımı için 120 saniyelik üst sınırı destekler. Kuyruk durumu ve bekleyen komutlar sunucu yeniden başlatılınca saklanmaz.

Zaman aşımı MCP sunucusunun beklemesini bitirir; panele teslim edilmiş UXP işlemini iptal etmez. MCP istemcisi isteği panel almadan önce iptal ederse komut kuyruktan çıkarılır ve hiç çalışmaz; teslim edildikten sonra durdurulamaz. Araç zaman aşımı bildirdikten sonra da yazma işlemi tamamlanabilir. Yeniden denemeden önce hedef belgeyi incele ve körlemesine yeniden deneme; özellikle çerçeve oluşturma yinelenen bir çerçeve yaratabilir. MCP istemcisi `timeout_ms` değerinden bağımsız olarak beklemeyi bırakabilir.

### Araçlar

| Araç | Girdi ve davranış |
| --- | --- |
| `indesign_uxp_status` | Girdi almaz. İsteğe bağlı API'nin etkin/dinliyor olma ve UXP yoklayıcı bağlantı durumunu bildirir. Bağlantı varsa belge sayısını ve etkin belge metaverisini de döndürür. Salt okunur ve idempotent. |
| `indesign_uxp_inspect_document` | İsteğe bağlı `document_id`; belirtilmezse etkin belgeyi inceler. Belge ve sayfa metaverisini, metin çerçevesi metaverisini/kimliklerini, kilit durumunu, çerçeve başına taşma durumunu, bağlantı sağlığı özeti/sorunlarını ve kesilme bilgisini döndürür. Her çağrıda en fazla 1.000 sayfa, 2.000 metin çerçevesi ve 2.000 bağlantı inceler. Çerçeve metnini döndürmez. Salt okunur ve idempotent. |
| `indesign_uxp_read_text_frame` | İnceleme sonucundan pozitif sayısal DOM kimlikleri olan `document_id` ve `text_frame_id` gerekir. Tek çerçevenin metnini en fazla 50.000 karakterle okur ve kesilme bilgisini döndürür. Salt okunur ve idempotent. |
| `indesign_uxp_set_text_frame` | `document_id`, `text_frame_id` ve `text` gerekir. Açıkça kimliği belirtilen çerçevenin tüm içeriğini değiştirir; kilitli çerçeveler reddedilir. Metin en fazla 50.000 karakter olabilir. Belgeyi değiştirir. Yıkıcı ve idempotent olarak işaretlidir; aynı içeriği yeniden atamak aynı sonucu verir. Zaman aşımında yeniden denemeden önce incele. |
| `indesign_uxp_create_text_frame` | `document_id`, `page_id`, `bounds_pt` ve `text` gerekir. Kimlikler inceleme sonucundan alınan pozitif güvenli-tamsayı DOM kimlikleridir. Sınırlar `[üst, sol, alt, sağ]` sırasıyla InDesign'ın mevcut cetvel sıfır noktasına göre punto cinsindendir; genişlik/yükseklik pozitif, her koordinat ±200.000 punto aralığında olmalıdır. Metin en fazla 50.000 karakter olabilir. Yeni bir çerçeve oluşturur ve yıkıcı olarak işaretlidir. Yinelenen çerçeveyi önlemek için zaman aşımında yeniden denemeden önce incele. |
| `indesign_uxp_list_paragraph_styles` | `document_id` gerekir. Belgedeki en fazla 1.000 paragraf stili kimliğini, adını ve grup yolunu listeler; sonuç kesilebilir. Salt okunur ve idempotent. |
| `indesign_uxp_apply_paragraph_style` | Stil listesinden `document_id`, `text_frame_id` ve `paragraph_style_id` gerekir. Stil çerçevedeki tüm paragraflara, `paragraph_index` verilirse yalnız sıfır tabanlı o paragrafa uygulanır. Biçimlendirme override'ları korunur. Belgeyi değiştirir ve yıkıcı/idempotent işaretlidir. Zaman aşımında yeniden denemeden önce incele. |

Yedi aracın tümü yukarıda açıklanan isteğe bağlı `timeout_ms` alanını da kabul eder.

İnceleme sonucu sonraki araç çağrıları için belge, sayfa ve çerçeve kimliklerini verir. Kimlikler çalışan oturumdaki InDesign DOM nesnelerini tanımlar; hedef belge veya çerçeve değiştiyse yeniden incele. Paragraf stili listesi `indesign_uxp_apply_paragraph_style` için stil kimlikleri sağlar.

### Çalışma zamanı sınırları ve koordinatlar

- InDesign'da panel yüklenmiş ve yerel API'yi etkin biçimde yokluyor olmalıdır. Ortam değişkenini ayarlamak paneli kendiliğinden yüklemez.
- UXP araçlarının sonucu ve işlemleri kurulu InDesign UXP çalışma zamanına ve belge durumuna bağlıdır. Araç işlemleri InDesign içinde uçtan uca doğrulanmadı. Otomatik testler değiştirilmemiş panel betiklerini simüle edilmiş WebView, mesaj köprüsü ve InDesign DOM ile yükler; kuyruğu, HTTP API'sini ve komut doğrulamasını sınar, gerçek InDesign davranışını sınamaz. Mevcut COM doğrulaması bu işlemleri doğrulamaz.
- Kuyruk girdileri ve UXP komut sonuçlarının kodlanmış JSON boyutu 512 KiB ile sınırlıdır; metin araçlarının kuyruğa göndermeden önce uyguladığı daha düşük sınır 50.000 karakterdir.
- `bounds_pt` sayıları InDesign'a `geometricBounds` sırasıyla punto olarak iletilir. Adobe, koordinatları mevcut cetvel sıfır noktasına göre tanımlar; bu araç sıfır noktasını ayarlamaz veya normalize etmez. Koordinat davranışı InDesign içinde doğrulanmadı; kaydetmeden veya sonuca güvenmeden önce yeni çerçevenin yerini görsel olarak denetle. Ayrıntılar için [Adobe ölçü ve konumlandırma kılavuzuna](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/) bak.
- İnceleme her çağrıda en fazla 1.000 sayfayı, 2.000 metin çerçevesini ve 2.000 bağlantıyı tarar; sınıra ulaşıldığında `truncated` alanı bunu bildirir. Her çerçevenin UXP `overflows` durumunu ve karakter sayısını, ayrıca eksik, erişilemeyen, güncel olmayan, gömülü, normal ve bilinmeyen bağlantı durumlarının sayılarını verir. Normal olmayan/gömülü olmayan bağlantı sorunlarında ad ve kimlik bulunur. Tüm hikâyeleri, bağlı çerçeve zincirlerini, biçimlendirmeyi veya yerleşim ayrıntılarını çıkarmaz. Metin okuma sonucu 50.000 karakterde kesilebilir.
- `set_text_frame` çerçevenin tüm içeriğini değiştirir ve önceki metni korumaz. Kısmi değiştirme, biçimlendirme veya çerçeve silme sunmaz. `create_text_frame` biçimlendirme veya otomatik bağlama kontrolleri sunmaz.
- Paragraf stili uygulama tüm çerçevenin veya tek bir paragrafın stilini değiştirir ve yerel biçimlendirme override'larını korur (UXP API'sindeki `clearingOverrides` değeri false olur). [Adobe Paragraph API](https://developer.adobe.com/indesign/uxp/dom/api/p/paragraph/) sayfasına bak. Bu araçlar karakter stili veya doğrudan karakter biçimlendirmesi sunmaz.
- `indesign_status`, `indesign_add_text_frame`, kaydetme ve PDF dışa aktarma gibi mevcut COM araçları önceki davranışlarıyla kullanılabilir. UXP araçları bu COM araçlarına yönlendirilmez.
- `indesign_apply_paragraph_style` ayrı bir COM aracıdır: panel gerektirmez, etkin belgede çalışır ve stil kimliği yerine stil adı veya `Grup/Stil` yolu alır. Stili kimliğiyle uygulamanın UXP yolu `indesign_uxp_apply_paragraph_style` olarak kalır.

Sabit belge işlem kuyruğu, güvenilen klasördeki JSX çalıştırıcısından ayrıdır. JSX çalıştırıcısı açıkça yapılandırılmış güvenilen bir klasör ve her betik için ayrı onay gerektirir; JSX, InDesign'ın tüm yerel izinlerine sahiptir. Sabit UXP işlemleri istekten gelen kodu değerlendirmez.

Yerel kuyruk ve panel API'si loopback HTTP kullanır. API isteğe bağlı kalır ve mevcut panel eşleştirme/bearer-token kontrollerini kullanır. Bu kontroller uzaktan ve farklı kaynaklı tarayıcı isteklerine maruz kalmayı azaltır; aynı Windows kullanıcısıyla çalışan kötü amaçlı bir yerel sürece karşı kimlik doğrulaması değildir. Böyle bir süreç loopback'e erişebilir ve istek başlıklarını taklit edebilir; bu nedenle aynı hesaptaki süreçleri güvenilir kabul et. Panel kurulumu için [istemci kurulum kılavuzuna](client-setup.tr.md) bak.
