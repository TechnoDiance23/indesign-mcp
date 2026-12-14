<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="docs/brand/logo-horizontal-dark.svg">
    <img src="docs/brand/logo-horizontal.svg" alt="InDesign MCP" width="305" height="64">
  </picture>
</p>

# InDesign MCP

**Tasarım isteğini düzenlenebilir bir InDesign belgesine dönüştür.**

InDesign MCP, Windows'ta Adobe InDesign için bağımsız, resmî olmayan, yerel bir [Model Context Protocol](https://modelcontextprotocol.io/) (MCP) sunucusudur. Uyumlu bir yapay zekâ istemcisi bağla, istediğin düzeni anlat; InDesign düzenlemeye devam edebileceğin gerçek bir belge oluşturur.

> Bu proje Adobe ile bağlantılı değildir; Adobe tarafından desteklenmez veya onaylanmaz. Adobe ve InDesign, Adobe'nin ticari markalarıdır; ad yalnızca uyumluluğu belirtmek için kullanılır.

[English](README.md) · [Türkçe](README.tr.md)

Bu dosya [İngilizce README'nin](README.md) çevirisidir; ikisi farklıysa İngilizce sürüm esas alınır.

![Bu MCP ile Adobe InDesign'da oluşturulan örnek A4 kahve afişi](docs/images/demo-poster.png)

## Neden açık kaynak?

Turquastra projeleri açık olarak yayımlanır; böylece ister elle çalışan insanlar ister onlar adına çalışan yapay zekâ ajanları olsun, herkes bunları kullanabilir, inceleyebilir, değiştirebilir ve üzerine yeni şeyler kurabilir. Amaç, hem insanlara hem de yapay zekâ sistemlerine iyi iş çıkarmalarında yardım eden yararlı yazılım ve veri üretmektir.

InDesign MCP bu amaca doğrudan hizmet eder: yapay zekâ istemcilerine gerçek ve düzenlenebilir InDesign dosyaları üretmeleri için belgelenmiş ve test edilebilir bir yol sunar. Böylece tasarımcı düz bir görsel yerine sonucun tam denetimini elinde tutar. MIT lisansı altında hata bildirimleri, katkılar ve çatallar (fork) memnuniyetle karşılanır.

## Neler yapabilir?

- Yapılandırılmış bir tasarım isteğinden yeni ve düzenlenebilir INDD belgesi oluşturur.
- Metin, renkli arka plan, dikdörtgen ve oval şekillerle tek veya çok sayfalı düzen kurar.
- Bilgisayarında bulunan görselleri sayfaya yerleştirir.
- INDD belgesini kaydeder ve aynı istekte isteğe bağlı PDF çıktısı alır.
- Mevcut bir belgeyi açar; etkin belgeye metin ekler, kaydeder veya PDF'ye aktarır.
- Açık bir belgenin sayfasına yerel bir görsel yerleştirir, sayfaları PNG veya JPEG görsel olarak dışa aktarır ve bir metin çerçevesine mevcut bir paragraf stilini uygular.
- Açık bir belgenin özetini (sayfalar, metin çerçeveleri, yerleştirilmiş görseller ve bağlantıları, stiller, yazı tipleri) okur; düz metin arar veya değiştirir, varsayılan olarak önce yalnızca eşleşmeleri sayar.
- Araçların ihtiyaç duyduğu her şeyi bilgisayarda denetler (`indesign_diagnose` aracı veya terminalde `npm run doctor`) ve tüm COM iş akışını tek komutla kendi InDesign'ında kanıtlar (`npm run smoke`).
- İsteğe bağlı InDesign UXP paneliyle belgeleri inceler, metin çerçevesi içeriğini okur ve değiştirir, metin çerçevesi oluşturur ve paragraf stili uygular.

Sunucu sabit belge araçları sunar ve satır içi kod kabul etmez. İsteğe bağlı güvenilen-betik aracı, kullanıcının onayladığı `.jsx` dosyasını açıkça seçilmiş tek bir klasörden çalıştırabilir.

## Nasıl çalışır?

1. Tasarımın içeriğini, boyutunu, görünümünü ve çıktı konumunu yapay zekâ istemcine anlatırsın.
2. İstemci isteği sayfa ölçülerine, renklere, metinlere ve öğe konumlarına dönüştürür.
3. Yerel MCP sunucusu isteği doğrular ve Windows COM otomasyonu (PowerShell köprüsü) üzerinden masaüstü InDesign'a iletir.
4. InDesign belgeyi oluşturur. Sunucu düzenlenebilir bir INDD dosyası kaydeder ve istenirse PDF dışa aktarır.
5. İsteğe bağlı dock edilebilir UXP paneli, sabit bir yerel işlem kuyruğu üzerinden belge inceleme ve metin çerçevesi araçlarını sunar; onaylı bir JSX dosyasını da yerel panel API'si üzerinden çalıştırabilir.

COM düzen araçlarındaki koordinatlar punto cinsindendir ve her sayfanın sol üst köşesinden ölçülür. Sunucu nesneleri yerleştirmeden önce belge ölçü birimlerini ve cetvel başlangıcını ayarlar; böylece bu düzenler kullanıcının cetvel tercihlerine bağlı kalmaz. `indesign_place_image` ve `indesign_get_document_info` ise yalnızca betik ölçü birimini çağrı süresince puntoya çevirip sonra geri alır; belgenin cetvel ayarlarını değiştirmez. UXP çerçeve oluşturma, punto sınırlarını Adobe'nin [ölçü kılavuzunda](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/) anlatıldığı gibi mevcut cetvel sıfır noktasına göre doğrudan InDesign'a gönderir.

## Test durumu

**Gerçek InDesign.** COM iş akışı, proje sahibi tarafından Windows'ta Adobe InDesign 2027 (22.0.0.104) ile bir kez doğrulandı: canlı bir MCP istemcisi InDesign'ı sorguladı, tek sayfalı bir belge oluşturdu, PDF dışa aktardı ve kaydedilen belgenin InDesign'da açık olduğunu doğruladı. Bu kontrol, COM verisinin standart giriş üzerinden gönderilmesi dahil 0.4.0 değişikliklerinden öncedir. Başka InDesign sürümü doğrulanmadı.

**Gerçek ortamda doğrulanmadı.** 0.4.0 ile eklenen `indesign_place_image`, `indesign_export_page_images`, `indesign_apply_paragraph_style`, `indesign_get_document_info`, `indesign_find_replace_text` ve `indesign_diagnose` yalnızca simüle edilmiş COM köprüsüne karşı test edildi ve gerçek InDesign'da hiç çalıştırılmadı; özellikle PNG/JPEG dışa aktarma tercih adları, sayfa aralığı işleyişi ve Bul/Değiştir seçenek adları hiçbir InDesign sürümünde kontrol edilmedi. `npm run smoke` ve `npm run doctor` bu açığı kapatmak için yazıldı, ancak henüz InDesign kurulu bir Windows bilgisayarda çalıştırılmadı; tanılama yoklaması `bridge/diagnose.ps1` CI'da pwsh ve Windows PowerShell 5.1 ile, fakat InDesign olmayan makinelerde çalışır. Bkz. [Kendi bilgisayarında doğrula](#kendi-bilgisayarında-doğrula). UXP paneli ve `indesign_uxp_*` araçları InDesign içine hiç yüklenmedi ve çalıştırılmadı. UXP yolu InDesign'ın cetvel sıfır noktasını normalize etmediği için yeni çerçevenin yerini görsel olarak kontrol edin. [İstemci kurulum kılavuzundaki](docs/client-setup.tr.md) istemci entegrasyonlarının her biri uçtan uca doğrulanmadı.

**Otomatik testler (InDesign kullanılmaz).** `npm test`, CI'da Ubuntu (Node 22, 24, 26) ve Windows (Node 22, 24) üzerinde çalışır:

| Alan | Sınanan | Kanıtlamadığı |
| --- | --- | --- |
| COM araçları | `src/index.js` ile stdio üzerinden gerçek MCP JSON-RPC; PowerShell yerine, üretilen ExtendScript'i sahte bir InDesign DOM'unda çalıştıran test sürücüsü; girdi doğrulama; stdin ile büyük veri; takılan köprü zaman aşımı; kuyruktaki çağrıların iptali. Yalnız Ubuntu'da çalışır. | InDesign'ın betikleri kabul edip beklenen düzeni ürettiği. |
| ExtendScript (ES3) kapısı | Her COM aracı geçerli girdiyle çağrılır ve üretilen her betik katı biçimde ECMAScript 3 olarak (acorn ile) ayrıştırılır; ExtendScript'te olmayan `Array.prototype.indexOf`/`forEach`/`map`, `String.prototype.trim`, `JSON`, `Object.keys` ve `Date.now` gibi ES5+ çağrıları aranır. Aynı denetim simülasyondaki her betiğe, paketlenen `.jsx` dosyalarına ve smoke testinin temizlik betiğine de uygulanır. | InDesign DOM'unun çalışma zamanı davranışı; bunu bir ayrıştırıcı göremez. |
| Tanılama ve smoke testi | `indesign_diagnose` / `npm run doctor` denetimlerinin her biri, enjekte edilen makine durumlarıyla; aracın Linux'ta ve simüle edilmiş köprü üzerinden MCP ile çalışması; smoke testinin PNG üreticisi, dosya kontrolleri, rapor oluşturma, Windows dışında çalışmayı reddetmesi ve gönderdiği her araç argümanının sunucunun gerçek girdi şemalarına uyması. | Denetimlerin ve smoke testinin InDesign kurulu gerçek bir Windows bilgisayarda doğru çalıştığı. |
| PowerShell köprüsü | `bridge/indesign.ps1` ve salt okunur yoklama `bridge/diagnose.ps1`, bulunan her gerçek PowerShell ile (Ubuntu ve Windows'ta pwsh, Windows'ta Windows PowerShell 5.1): stdin ve argüman verisi, ASCII dışı karakterler, hata kodlaması, yoklama çıktısı. | InDesign'a COM bağlantısı (CI'da InDesign yoktur). |
| UXP paneli | Değiştirilmemiş `panel.js` ve `shell.js`, sahte DOM, simüle edilmiş WebView/UXP mesaj köprüsü ve sahte InDesign DOM ile gerçek komut kuyruğu ve loopback HTTP API'si üzerinden; kuyruktaki UXP komutlarının MCP ile iptali. | UXP çalışma zamanı, WebView veya InDesign DOM davranışı. |
| Panel API'si ve güvenilen JSX | Host/Origin kontrolleri, eşleştirme, bearer token, istek sınırları, komut durumları, dizin geçişi ve sembolik bağlantı reddi, hata yönetimi. | Aynı Windows kullanıcısıyla çalışan kötü amaçlı süreçlere karşı koruma (kapsam dışı). |

Simülasyonun geçmesi InDesign'da çalıştığı anlamına gelmez. Bu erken aşamadaki bir topluluk projesidir; üretilen düzenleri üretimde veya baskıda kullanmadan önce inceleyin.

## Gereksinimler

- Windows 10 veya 11
- Node.js 22 veya üstü ve npm
- Windows PowerShell 5.1 (Windows ile gelir)
- COM otomasyonu kullanılabilir olan Windows masaüstü Adobe InDesign

macOS, Linux ve InDesign Server desteklenmez.

## Kurulum

Depoyu klonlayıp kilitli bağımlılıkları kur:

    git clone https://github.com/TechnoDiance23/indesign-mcp.git
    cd indesign-mcp
    npm ci

Windows'ta `npm ci` yerine Node.js sürümünü de kontrol eden `Kurulum.cmd` dosyasını çalıştırabilirsin.

Ardından yerel stdio sunucusunu yapay zekâ istemcine ekle ve istemciyi yeniden başlat ya da yenile. Claude Desktop (MCPB eklentisi veya JSON yapılandırması), Claude Code, OpenAI Codex, ChatGPT ve diğer MCP istemcileri için [istemci kurulum kılavuzuna](docs/client-setup.tr.md) bak.

Çalışan bir InDesign bulunamadığında köprünün InDesign'ı başlatması için sunucu ortamında `INDESIGN_LAUNCH_IF_NEEDED=true` ayarla. Bu ayar olmadan araçlar yalnız zaten çalışan bir InDesign'a bağlanır. `INDESIGN_BRIDGE_TIMEOUT_MS` (varsayılan 600.000 ms), örneğin InDesign bir iletişim kutusu gösterirken dönmeyen bir COM çağrısını durdurur; böylece sonraki çağrılar engellenmez.

## Kendi bilgisayarında doğrula

İki komut, sunucunun kendi InDesign'ınla çalışıp çalışmadığını kanıtlar. İkisi de hiçbir yere veri göndermez; neyi paylaşacağına sen karar verirsin.

1. InDesign'ı aç ve açılışın bitmesini bekle. Açık bir iletişim kutusu varsa kapat.
2. Depo klasöründe kilitli bağımlılıkları kur:

       npm ci

3. Ortamı denetle. Bu komut salt okunurdur ve InDesign'ı asla başlatmaz:

       npm run doctor

   Her denetim PASS (geçti), WARN (uyarı), FAIL (başarısız) veya SKIP (atlandı) yazar; her uyarı ve hatanın yanında İngilizce, sade bir çözüm önerisi bulunur. Windows, Node.js, PowerShell, köprü betikleri, InDesign'ın COM kaydı, InDesign'ın çalışıp erişilebilir olması, sürümü, `INDESIGN_TRUSTED_SCRIPT_DIR`, UXP panel portu ve `INDESIGN_BRIDGE_TIMEOUT_MS` denetlenir. Makinece okunabilir çıktı için `-- --json` ekle. Komut kendi terminalinin ortam değişkenlerini okur; MCP istemcin farklı değerler ayarlamış olabilir. Sunucunun kendi görüşünü, UXP panelinin bağlı olup olmadığı dahil, görmek için istemcinden `indesign_diagnose` aracını çalıştırmasını iste.
4. Uçtan uca smoke testini çalıştır:

       npm run smoke

   Test MCP sunucusunu başlatır ve onunla tıpkı bir MCP istemcisi gibi stdio üzerinden konuşur. Yalnızca yeni bir klasörde, `%TEMP%\indesign-mcp-smoke-<zaman damgası>` içinde çalışır, kendi küçük PNG dosyasını üretir (indirme yapmaz) ve sırasıyla şunları yapar: durum, tanılama, belge oluşturma, Türkçe karakterli (ğüşıöç İĞÜŞÖÇ) metin çerçevesi ekleme, PNG'yi yerleştirme, yerleşik `[Basic Paragraph]` stilini uygulama, kaydetme, PDF dışa aktarma, sayfaları PNG olarak dışa aktarma, PDF'li bir düzen oluşturma, kaydedilen belgeyi yeniden açma, bilgilerini geri okuma ve metin bulup değiştirme. Diskteki her çıktı dosyasını (boş olmaması, `%PDF` başlığı, PNG imzası) ve Türkçe metinle görsel bağlantısının gidiş-dönüşte bozulmadığını denetler, süreleri kaydeder.

   Yalnızca zaten açık olan bir InDesign'a bağlanır (InDesign'ı başlatmasına izin vermek için `-- --launch` ekle). Etkin belge üzerinde çalışan her adımdan önce etkin belgenin kendi belgesi olduğunu denetler; seninkilerden birine dokunmak yerine durur. Test çalışırken InDesign'a dokunma. Sonunda yalnızca kendi oluşturduğu belgeleri kaydetmeden kapatır. Bir stil grubu içinde oluşturulan paragraf stilini de sınamak için [`scripts/smoke/create-smoke-style.jsx`](scripts/smoke/create-smoke-style.jsx) dosyasını `INDESIGN_TRUSTED_SCRIPT_DIR` klasörüne kopyala ve `npm run smoke -- --style-script create-smoke-style.jsx` komutunu çalıştır; bu seçeneği vermen, o betiğin çalıştırılmasına onay verdiğin anlamına gelir.
5. Raporu paylaş. Smoke testi, kendi klasöründeki `smoke-report.md` (ve `smoke-report.json`) dosyasının yolunu yazar. Raporlarda InDesign, Windows, Node.js ve paket sürümleri, git commit'i, her adımın sonucu ve süresi ile çıktı dosyası kontrolleri bulunur; senin belge adların bulunmaz ve profil klasörün `%USERPROFILE%` olarak görünür. `smoke-report.md` dosyasını bir issue'ya veya pull request'e ekle.

## Güvenilen JSX ve InDesign paneli

`INDESIGN_TRUSTED_SCRIPT_DIR` seçtiğin bir klasöre ayarlanmadıkça JSX çalıştırma kapalıdır. Araç yalnız bu klasör içindeki göreli `.jsx` yollarını kabul eder; mutlak yolları, dizin geçişini ve klasör dışına çözülen bağlantıları reddeder. Dosya sabit bir `$.evalFile` sarmalayıcısıyla çalıştırılır; istek satır içi JavaScript içeremez. JSX aracı, `INDESIGN_LAUNCH_IF_NEEDED=true` olsa bile yeni InDesign örneği başlatmaz.

JSX tam InDesign kodudur; sandbox değildir. Belgeleri, dosyaları veya tercihleri değiştirebilir ve iletişim kutusu açabilir. Bir betiği çalıştırmadan önce inceleyin ve kullanıcıdan o betiğe özel açık onay alın. MCP aracı açık onay ister; UXP panelinde ayrıca onay kutusu işaretlenmelidir.

Dock edilebilir UXP paneli isteğe bağlıdır ve varsayılan olarak kapalıdır. Açmak için `INDESIGN_PANEL_HTTP_ENABLED=true` ayarla. Panel API'si yalnız `127.0.0.1:4318` üzerinde dinler ve başlarken bellekte rastgele 256 bit bearer token üretir. Eşleştirme, tam panel kaynağından ve tam Host başlığıyla POST ister; durum, betik listesi, çalıştırma ve UXP komut kuyruğu bearer token gerektirir. Panel token'ı yalnız bellekte tutar. Port çakışması veya panel hatası kayda alınır; stdio MCP sunucusu çalışmaya devam eder.

Panelin UXP WebView ve ağ izinleri yalnız `http://127.0.0.1:4318` adresini kapsar. Paneli geliştirmek veya yüklemek için `uxp-panel/manifest.json` dosyasını Adobe UXP Developer Tool ile aç. UXP belge araçları panelin yüklü ve bağlı olmasını gerektirir; COM'a geri dönmez ve InDesign'ı başlatmaz. İşlemler, sınırlar, zaman aşımları ve koordinat uyarısı için [UXP köprüsü kılavuzuna](docs/uxp-bridge.md) bak.

## İlk deneme

Yapay zekâ istemcine şuna benzer bir istek yaz:

> Sıcak krem rengi arka planlı, koyu yeşil başlıklı, kısa açıklama ve tarih-mekân bilgisi içeren tek sayfalık bir A4 kahve etkinliği afişi hazırla. Yeni ve düzenlenebilir bir INDD belgesiyle PDF'yi geçici bir klasöre kaydet. Var olan dosyaların üzerine yazma.

Güvendiğin bir çıktı klasörü seç ve oluşan belgeyi InDesign'da incele.

## Sunulan araçlar

| Araç | Görevi |
| --- | --- |
| `indesign_status` | InDesign sürümünü, etkin belgenin adını ve açık belgelerin metaverisini döndürür. Yalnız çalışan bir InDesign'a bağlanır. |
| `indesign_diagnose` | Salt okunur ortam denetimi; her sorun için geçti/uyarı/başarısız sonucu ve çözüm önerisi verir (`npm run doctor` ile aynı denetimler, artı UXP panel bağlantısı). InDesign'ı asla başlatmaz ve her platformda çalışır. Yalnızca simülasyonla test edildi. |
| `indesign_create_layout` | Yeni bir düzen kurar, INDD kaydeder ve istenirse PDF dışa aktarır. |
| `indesign_open_document` | Mutlak Windows yolundaki belgeyi açar. |
| `indesign_create_document` | Yeni ve kaydedilmemiş bir belge oluşturur. |
| `indesign_add_text_frame` | Etkin belgedeki bir sayfaya metin ekler. |
| `indesign_save_active_document` | Etkin belgeyi mevcut veya yeni bir yola kaydeder. |
| `indesign_export_pdf` | Etkin veya seçilen belgeyi PDF'ye aktarır. |
| `indesign_place_image` | Yerel bir PNG, JPEG, TIFF, PSD, AI, EPS, PDF veya SVG dosyasını etkin ya da seçilen belgenin bir sayfasında yeni bir çerçeveye yerleştirir; görseli orantılı sığdırır (varsayılan), çerçeveyi doldurur veya hiç sığdırmaz. Çerçeve kimliğini ve sınırlarını döndürür. Yalnızca simülasyonla test edildi. |
| `indesign_export_page_images` | Etkin ya da seçilen belgenin tüm sayfalarını veya `1-3,5` gibi 1'den başlayan bir aralığını, var olan bir klasöre 72–600 ppi (varsayılan 150) çözünürlükte `<önek>_001.png` (veya `.jpg`) dosyaları olarak aktarır; JPEG kalitesi seçilebilir. `overwrite=true` verilmedikçe var olan dosyaların üzerine yazmaz ve ardından InDesign'ın dışa aktarma tercihlerini geri yükler. Yalnızca simülasyonla test edildi. |
| `indesign_apply_paragraph_style` | Mevcut bir paragraf stilini, adıyla veya `Grup/Stil` yoluyla, etkin belgede kimliğiyle belirtilen bir metin çerçevesinin (örneğin `indesign_add_text_frame` aracının döndürdüğü `frameId`) tüm paragraflarına uygular. `clear_overrides=true` verilmedikçe yerel biçim değişikliklerini korur; hiçbir zaman stil oluşturmaz. Yalnızca simülasyonla test edildi. |
| `indesign_get_document_info` | Etkin ya da seçilen belgenin salt okunur özeti: ad, kayıt ve değişiklik durumu, sayfa sayısı ve punto cinsinden boyutu, karşılıklı sayfalar, metin çerçeveleri (kimlik, sayfa dizini, sayfaya göre sınırlar, ilk 80 karakter, taşma ve kilit durumu), dosya adı ve bağlantı durumuyla yerleştirilmiş grafikler, paragraf ve karakter stili yolları ve yazı tipleri. Listeler sınırlıdır ve `truncated` ile işaretlenir. Yalnızca simülasyonla test edildi. |
| `indesign_find_replace_text` | Etkin ya da seçilen belgede düz metin (GREP değil) bulma ve değiştirme. `dry_run=false` ve `replace` verilmedikçe yalnızca eşleşmeleri sayar; `case_sensitive`, `whole_word` ve `include_locked` (varsayılan false) seçenekleri vardır. InDesign'ın Bul/Değiştir alanlarını önce ve sonra temizler, seçeneklerini geri yükler. Yalnızca simülasyonla test edildi. |
| `indesign_run_trusted_script` | Güvenilen klasördeki, kullanıcı onaylı göreli `.jsx` dosyasını çalıştırır. |
| `indesign_uxp_status` | UXP API'si ve panel bağlantı durumunu, bağlıysa etkin belge bilgisini verir. |
| `indesign_uxp_inspect_document` | Belge, sayfa ve metin çerçevesi metaverisini; taşma ve kilit durumlarını ve bağlantı sağlığını okur. |
| `indesign_uxp_read_text_frame` | Açıkça belirtilen bir çerçeveden en fazla 50.000 karakter okur. |
| `indesign_uxp_set_text_frame` | Açıkça belirtilen, kilitli olmayan çerçevenin tüm içeriğini değiştirir. |
| `indesign_uxp_create_text_frame` | Açıkça belirtilen sayfada punto sınırlarıyla çerçeve oluşturur. |
| `indesign_uxp_list_paragraph_styles` | Belgedeki paragraf stillerini ve grup yollarını listeler. |
| `indesign_uxp_apply_paragraph_style` | Listelenen paragraf stilini, override'ları koruyarak çerçeveye veya tek paragrafa uygular. |

## Sınırlar

- Bir düzen isteği en fazla 20 sayfa, toplam 120 öğe, sayfa başına 30 öğe, 5.000 metin karakteri ve 12 yerel görsel içerebilir.
- Metin denetimleri punto boyutu, renk ve hizalamadır. Tablolar, ana sayfalar, gelişmiş tipografi, yazı tipi seçimi ve baskı öncesi kontrol yoktur.
- Görseller bilgisayarda önceden bulunmalıdır. Sunucu görsel indirmez veya üretmez.
- PDF, InDesign'ın o anki dışa aktarma ayarlarıyla oluşturulur. Sayfa görseli aktarımı yalnızca çözünürlüğü, sayfa aralığını, yayılmalar yerine tek sayfa çıktısını ve JPEG kalitesini ayarlar; diğer PNG/JPEG ayarları (renk alanı, kenar yumuşatma, taşma payı, saydamlık) InDesign'ın o anki tercihlerinden gelir.
- Sayfa görselleri, InDesign'da görünen sayfa numarasına göre değil, belgedeki sırasına göre numaralandırılır. SVG yerleştirmek için InDesign 2020 veya daha yenisi gerekir; PDF ve AI dosyalarının ilk sayfası veya çalışma yüzeyi InDesign'ın o anki yerleştirme ayarlarıyla yerleştirilir.
- `indesign_find_replace_text` yalnızca düz metin eşleştirir; aranan ve yeni metin en fazla 255 karakterdir. Şapka işareti (`^`) olduğu gibi eşleşir, satır sonu paragraf sonuyla, sekme sekmeyle eşleşir. Gizli katmanlar ve ana sayfalar aranmaz. İşi bitince InDesign'ın Bul/Değiştir iletişim kutusu alanlarını sıfırlar. Önce say (varsayılan), sonra değiştir.
- `indesign_get_document_info` en fazla 200 metin çerçevesi, 200 grafik, 300 paragraf stili, 300 karakter stili ve 100 yazı tipi listeler.
- Düzenleme araçları etkin belgeyi değiştirir. Var olan bir PDF'nin veya sayfa görsellerinin üzerine yazmak açık bir seçenek gerektirir; araç çağrısından önce yolları inceleyin.
- UXP araçları 1.000–120.000 aralığında `timeout_ms` kabul eder (varsayılan 30.000). Zaman aşımına uğrayan bir yazma yine de tamamlanmış olabilir; yeniden denemeden önce belgeyi inceleyin. Çerçeve oluşturmayı tekrarlamak yinelenen çerçeve yaratabilir.

## Gizlilik ve veri akışı

- Sunucu yapay zekâ istemcisiyle yerel stdio üzerinden haberleşir. COM araçları yerel Windows COM otomasyonunu, isteğe bağlı UXP araçları loopback HTTP üzerinden yerel InDesign panelini kullanır. Bu depoda proje tarafından işletilen uzak bir hizmet veya yükleme uç noktası yoktur.
- Panel API'si varsayılan olarak kapalıdır, yalnız IPv4 loopback'e bağlanır ve tam-kaynak eşleştirmesi ile bearer token ister. Bu kontroller aynı Windows kullanıcısıyla çalışan kötü amaçlı süreçlere karşı koruma sağlamaz; aynı kullanıcının yerel süreçlerini güvenilir kabul edin.
- Güvenilen betikler InDesign'ın tüm yerel izinleriyle çalışır ve sandbox değildir.
- Yapay zekâ istemcisi ve sağlayıcısı istemleri ve araç sonuçlarını kendi politikalarına göre işler. `indesign_status` açık belge adlarını, tam yerel yolları ve sayfa sayılarını döndürebilir; `indesign_get_document_info` ayrıca her metin çerçevesinin ilk 80 karakterini, bağlı dosya adlarını, stil adlarını ve yazı tipi adlarını döndürür.
- `npm run doctor` ve `npm run smoke` yerelde çalışır ve hiçbir yere veri göndermez. Smoke testinin raporları belge adlarını içermez ve profil klasörünü `%USERPROFILE%` olarak gösterir; paylaşmadan önce raporları oku.
- Sunucu, onu başlatan Windows hesabının izinleriyle çalışır. API anahtarı istemez; `npm ci` npm kayıt sunucusuna bağlanır.

## Katkı

Issue ve pull request katkıları açıktır; yanıt süresi taahhüdü yoktur. Bildirimleri tekrarlanabilir adımlarla yazın; özel belgeleri, PDF'leri, kimlik bilgilerini, kişisel ekran görüntülerini, yerel yapılandırma yedeklerini veya gizlenmemiş bilgisayar yollarını eklemeyin. [CONTRIBUTING.md](CONTRIBUTING.md), [SECURITY.md](SECURITY.md) ve [Davranış Kuralları](CODE_OF_CONDUCT.md) dosyalarına bakın. Değişiklikler [CHANGELOG.md](CHANGELOG.md) dosyasındadır.

## Emeği geçenler

Developed by Mehmet Timur AKGÜL with AI-assisted tooling, including Claude (Anthropic) and OpenAI Codex.

(Mehmet Timur AKGÜL tarafından, Claude (Anthropic) ve OpenAI Codex dahil yapay zekâ destekli araçlarla geliştirildi.)

**Turquastra Open Source portföyünün parçasıdır**; diğer projeler: [turquastra-atlas](https://github.com/TechnoDiance23/turquastra-atlas), [turquastra-world-data](https://github.com/TechnoDiance23/turquastra-world-data) ve [league-of-nations-bot](https://github.com/TechnoDiance23/league-of-nations-bot).

## Lisans ve kaynaklar

Kaynak kod [MIT Lisansı](LICENSE) ile yayımlanır. Logo ve [`docs/brand/`](docs/brand/README.md) altındaki diğer dosyalar © 2026 Mehmet Timur AKGÜL, tüm hakları saklıdır ve MIT Lisansı kapsamında değildir.

- [Adobe InDesign geliştirici kaynakları](https://developer.adobe.com/indesign/)
- [Adobe ölçü ve konumlandırma](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/)
- [Adobe belge ölçü ayarları](https://developer.adobe.com/indesign/uxp/resources/recipes/document-changes/)
- [Model Context Protocol](https://modelcontextprotocol.io/)
