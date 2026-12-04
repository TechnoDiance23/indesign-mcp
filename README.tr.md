# InDesign MCP

**Tasarım isteğini düzenlenebilir bir InDesign belgesine dönüştür.**

Windows'ta Adobe InDesign için çalışan, resmî olmayan yerel bir Model Context Protocol (MCP) sunucusu. Tasarım isteğini uyumlu bir yapay zekâ istemcisine anlat; bu MCP, tasarımın InDesign'da düzenlenebilir bir belgeye dönüşmesine yardımcı olur.

[English](README.md) · [Türkçe](README.tr.md)

![Bu MCP ile Adobe InDesign'da oluşturulan örnek A4 kahve afişi](docs/images/demo-poster.png)

## Neler yapabilir?

- Yapılandırılmış bir tasarım isteğinden yeni ve düzenlenebilir INDD belgesi oluşturur.
- Metin, renkli arka plan, dikdörtgen ve oval şekillerle tek veya çok sayfalı düzen kurar.
- Bilgisayarında bulunan görselleri sayfaya yerleştirir.
- INDD belgesini kaydeder ve aynı istekte isteğe bağlı PDF çıktısı alır.
- Mevcut bir InDesign belgesini açar; etkin belgeye metin ekler, kaydeder veya PDF'ye aktarır.

Sunucu sabit belge araçları sunar ve istek içindeki rastgele kodu çalıştırmaz. İsteğe bağlı güvenilen-betik aracı, kullanıcının onayladığı `.jsx` dosyasını açıkça seçilmiş tek bir klasörden çalıştırabilir.

## Nasıl çalışır?

1. Tasarımın içeriğini, boyutunu, görünümünü ve çıktı konumunu yapay zekâ istemcine anlatırsın.
2. İstemci isteği sayfa ölçülerine, renklere, metinlere ve öğe konumlarına dönüştürür.
3. Yerel MCP sunucusu isteği doğrular ve Windows COM otomasyonu üzerinden masaüstü InDesign'a iletir.
4. InDesign belgeyi oluşturur. Sunucu düzenlenebilir bir INDD dosyası kaydeder ve istenirse PDF dışa aktarır.
5. İsteğe bağlı dock edilebilir UXP paneli, sabit bir yerel işlem kuyruğu üzerinden belge inceleme ve metin çerçevesi araçlarını sunabilir; onaylı JSX'yi de yerel MCP API'si üzerinden çalıştırabilir.

COM düzen araçlarındaki koordinatlar punto cinsindendir ve her sayfanın sol üst köşesinden ölçülür. Sunucu bu nesneleri yerleştirmeden önce belge ölçü birimlerini ve cetvel başlangıcını ayarlar; böylece bu düzenler cetvel tercihine bağlı kalmaz. UXP çerçeve oluşturma punto sınırlarını mevcut cetvel sıfır noktasına göre doğrudan InDesign'a gönderir; Adobe'nin [ölçü kılavuzunda](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/) anlatılan bu yol InDesign içinde doğrulanmadı.

## Test durumu

MCP ile InDesign arasındaki ana akış Windows ve Adobe InDesign 2027 (22.0.0.104) üzerinde doğrulandı: canlı bir MCP istemcisi InDesign durumunu sorguladı, tek sayfalı bir belge oluşturdu, PDF dışa aktardı ve kaydedilen belgenin InDesign'da açık olduğunu yeniden kontrol etti.

Diğer InDesign sürümleri ve her yapay zekâ istemcisinin kendi yapılandırması uçtan uca doğrulanmadı. Bu erken aşamadaki topluluk projesinde üretilen düzenleri üretimde veya baskıda kullanmadan önce inceleyin.

Yeni UXP belge araçları InDesign içinde uçtan uca doğrulanmadı. Özellikle UXP yolu InDesign'ın mevcut cetvel sıfır noktasını normalize etmediğinden yeni çerçevenin yerleşimini görsel olarak kontrol edin. Mevcut COM doğrulaması bu UXP araçlarını kapsamaz.

## Gereksinimler

- Windows 10 veya 11
- Node.js 22 veya üstü ve npm
- Windows PowerShell 5.1
- COM otomasyonu kullanılabilir olan Windows masaüstü Adobe InDesign

Bu uygulama macOS, Linux veya InDesign Server'ı desteklemez.

## Kurulum

Depoyu klonlayıp kilitli bağımlılıkları kur:

    git clone https://github.com/TechnoDiance23/indesign-mcp.git
    cd indesign-mcp
    npm ci

Ardından yerel stdio sunucusunu kullandığın yapay zekâ istemcisinin MCP ayarlarına ekle ve istemciyi yeniden başlat ya da sunucu listesini yenile. Codex, Claude Desktop ve Claude Code, Google Antigravity, Gemini CLI, Visual Studio Code, OpenCode ve Windsurf/Devin Local örnekleri [docs/client-setup.md](docs/client-setup.md) dosyasında.

COM üzerinden etkin InDesign nesnesi bulunamazsa köprünün InDesign'ı başlatmasını istiyorsan MCP sunucusunun ortamında INDESIGN_LAUNCH_IF_NEEDED değerini true yap. Bu ayar, ilk araç çağrısında InDesign'ı açabilir. Yalnızca zaten etkin olan bir COM nesnesine bağlanmak için ayarı ekleme.

## Güvenilen JSX ve InDesign paneli

`INDESIGN_TRUSTED_SCRIPT_DIR` açıkça seçtiğin bir klasöre ayarlanmadıkça JSX çalıştırma kapalıdır. MCP aracı yalnız bu klasör altındaki göreli `.jsx` yollarını kabul eder; mutlak yolları, dizin geçişini ve klasör dışına çözülen bağlantıları reddeder. Betik InDesign'a sabit `$.evalFile` sarmalayıcısıyla iletilir; MCP isteği satır içi JavaScript içeremez. JSX aracı, diğer araçlar için `INDESIGN_LAUNCH_IF_NEEDED=true` olsa bile yeni InDesign örneği başlatmaz.

JSX tam InDesign kodudur; sandbox değildir. Belgeleri, dosyaları veya tercihleri değiştirebilir ve diyalog açabilir. Belirli bir dosyayı çalıştırmadan önce inceleyin ve kullanıcıdan o betiğe açık onay alın. MCP aracı ayrıca onay alanı ister; UXP panelindeki onay kutusu da işaretlenmelidir.

Dock edilebilir UXP paneli isteğe bağlıdır ve varsayılan olarak kapalıdır. Açmak için `INDESIGN_PANEL_HTTP_ENABLED=true` ayarla. Yerel API başlarken bellekte rastgele 256 bit bearer token üretir. API yalnız `127.0.0.1:4318` üzerinde dinler; eşleştirme tam panel kaynağından POST ister, durum/betik listesi/çalıştırma çağrıları geçici bearer token gerektirir. Panel token'ı yalnız JavaScript belleğinde tutar. Port çakışması veya panel ayar hatası kayda alınır; stdio MCP sunucusu çalışmaya devam eder.

Panelin UXP WebView ve ağ izinleri yalnız `http://127.0.0.1:4318` adresini kapsar; uzak servis veya `domains: "all"` izni yoktur. Geliştirmek ya da yüklemek için `uxp-panel/manifest.json` dosyasını UXP Developer Tool ile açın. Ayrıntılar için [Türkçe istemci kurulumuna](docs/client-setup.tr.md) bakın. Bu sürüm çalışmasında panel InDesign'a yüklenmedi.

UXP belge araçları için `INDESIGN_PANEL_HTTP_ENABLED=true`, çalışan MCP panel API'si ve InDesign'a yüklenip bağlanmış InDesign MCP UXP paneli gerekir. Bu araçlar COM'a geri dönmez veya InDesign'ı başlatmaz; mevcut COM araçlarının davranışı değişmez. Araç işlemleri, kimlik ve metin sınırları, kuyruk zaman aşımı ve koordinat uyarısı için [UXP köprü kılavuzuna](docs/uxp-bridge.md) bakın.

## İlk deneme

Yapay zekâ istemcine şu isteğe benzer bir şey yaz:

> Sıcak krem rengi arka planlı, koyu yeşil başlıklı, kısa açıklama ve tarih-mekân bilgisi içeren tek sayfalık bir A4 kahve etkinliği afişi hazırla. Yeni ve düzenlenebilir bir INDD belgesiyle PDF'yi geçici bir klasöre kaydet. Var olan dosyaların üzerine yazma.

Güvendiğin bir çıktı klasörü seç ve oluşturulan INDD belgesini InDesign'da incele.

## Sunulan araçlar

| Araç | Görevi |
| --- | --- |
| indesign_status | InDesign sürümünü ve açık belgelerin temel metaverisini döndürür. |
| indesign_run_trusted_script | Yapılandırılmış güvenilen klasördeki, kullanıcı onaylı göreli `.jsx` dosyasını çalıştırır. |
| indesign_create_layout | Yeni bir düzen kurar, INDD kaydeder ve istenirse PDF dışa aktarır. |
| indesign_open_document | Belirtilen Windows yolundaki belgeyi açar. |
| indesign_create_document | Yeni ve henüz kaydedilmemiş belge oluşturur. |
| indesign_add_text_frame | Etkin belgeye metin çerçevesi ekler. |
| indesign_save_active_document | Etkin belgeyi mevcut veya yeni bir konuma kaydeder. |
| indesign_export_pdf | Etkin ya da seçilen belgeyi PDF'ye aktarır. |
| indesign_uxp_status | Yerel UXP API/panel bağlantısını ve bağlantı varsa etkin belge bilgisini verir. |
| indesign_uxp_inspect_document | Belge, sayfa ve metin çerçevesi metaverisini; taşma/kilit durumları ve bağlantı sağlığı dahil okur. |
| indesign_uxp_read_text_frame | Açıkça kimliği belirtilen bir çerçeveden en fazla 50.000 karakter okur. |
| indesign_uxp_set_text_frame | Açıkça belirtilen, kilitli olmayan çerçevenin tüm içeriğini değiştirir. |
| indesign_uxp_create_text_frame | Belirtilen sayfada punto sınırları ve içerikle bir çerçeve oluşturur. |
| indesign_uxp_list_paragraph_styles | Belirtilen belgedeki paragraf stillerini ve grup yollarını listeler. |
| indesign_uxp_apply_paragraph_style | Listelenen paragraf stilini biçimlendirme override'larını koruyarak çerçeveye veya tek paragrafa uygular. |

## Sınırlar

- Bir tasarım isteği en fazla 20 sayfa, toplam 120 öğe, sayfa başına 30 öğe, 5.000 metin karakteri ve 12 yerel görsel içerebilir.
- Metin biçimlendirmesi punto boyutu, renk ve hizalamayla sınırlıdır. Tablolar, ana sayfalar, gelişmiş tipografi, özel yazı tipi seçimi ve baskı öncesi kontrol henüz yoktur.
- Görseller bilgisayarda önceden bulunmalıdır. Sunucu internetten görsel indirmez veya görsel üretmez.
- PDF, InDesign'ın o anki dışa aktarma ayarlarıyla oluşturulur.
- Düzenleme araçları etkin belgeyi değiştirebilir. Mevcut PDF'nin üzerine yazmak ayrıca açıkça istenmelidir; araç çağrısından önce dosya yollarını ve üzerine yazma ayarlarını inceleyin.
- UXP araçları isteğe bağlı `timeout_ms` alanını 1.000–120.000 aralığında kabul eder; varsayılan 30.000'dir. Zaman aşımına uğrayan bir yazma yine de tamamlanmış olabilir; yeniden denemeden önce belgeyi inceleyin. Çerçeve oluşturmayı tekrarlamak yinelenen çerçeve yaratabilir. Çerçeve konumu InDesign'ın mevcut cetvel sıfır noktasını kullanır; yerleşimi görsel olarak doğrulayın. [UXP köprü kılavuzuna](docs/uxp-bridge.md) bakın.

## Gizlilik ve veri akışı

- MCP sunucusu yapay zekâ istemcisiyle yerel stdio üzerinden haberleşir. Mevcut belge araçları yerel Windows COM kullanır; isteğe bağlı UXP araçları yerel InDesign panelini loopback HTTP üzerinden kullanır. Bu repoda proje tarafından işletilen uzak bir hizmet veya belge yükleme uç noktası yoktur.
- İsteğe bağlı UXP panel API'si varsayılan olarak kapalıdır; yalnız IPv4 loopback üzerinde dinler ve API verisi/çalıştırma için tam-kaynak eşleştirmesi ile bearer token ister. Bu kontroller aynı Windows kullanıcısıyla çalışan kötü amaçlı bir sürece karşı kimlik doğrulaması sağlamaz; aynı kullanıcının yerel süreçlerini güvenilir kabul edin.
- Güvenilen betik klasörü varsayılan olarak kapalıdır. Betikler InDesign'ın tüm yerel izinleriyle çalışır ve sandbox değildir; kullanmadan önce inceleyin.
- Yapay zekâ istemcisi ve bağlı olduğu sağlayıcı, istemleri ve araç sonuçlarını kendi gizlilik politikalarına göre işler. Bu proje o politikaları değiştiremez.
- indesign_status açık belgelerin adlarını, tam yerel yollarını ve sayfa sayılarını döndürebilir. Diğer araçlar istekle verilen yolları açabilir veya bu konumlarda dosya oluşturup değiştirebilir.
- Sunucu, onu başlatan Windows hesabının izinleriyle çalışır. Yalnızca yapay zekâ istemcisinin işlemesini istediğin dosyalarla kullan.
- Sunucu API anahtarı istemez. npm ci bağımlılıkları kurmak için npm kayıt sunucusuna bağlanır.

## Yapay zekâ istemcileri

Sunucu yerel stdio kullandığı için her istemcinin ayrı MCP yapılandırması gerekir; tüm ürünleri tek ayarla bağlayan evrensel bir seçenek yoktur. Claude Desktop için kurulabilir bir MCPB eklenti paketi; Codex, Claude Code, Google Antigravity, Gemini CLI, Visual Studio Code, OpenCode ve Windsurf/Devin Local için yerel stdio örnekleri sunulmuştur. Yerel stdio sunucularını destekleyen diğer MCP istemcileri de yapılandırılabilir. İstemci yapılandırmalarının tamamı uçtan uca doğrulanmış değildir.

Claude Desktop eklentisini kaynak kodundan oluşturmak için proje bağımlılıklarını kur ve depoyu resmî MCPB aracıyla paketle:

    npm ci
    npx --yes @anthropic-ai/mcpb pack . indesign-mcp.mcpb

Oluşan `.mcpb` dosyasını Claude Desktop'ta **Settings → Desktop app → Manage extensions → Advanced settings → Extension Developer → Install Extension…** adımlarını izleyerek yükle. Eklenti, gerektiğinde InDesign'ı COM üzerinden başlatabilir; bu davranış eklenti ayarlarından kapatılabilir. Ayrıntılar için [istemci kurulum kılavuzuna](docs/client-setup.md) ve [Claude Desktop Extensions kılavuzuna](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop) bak.

Tarayıcıdaki Claude.ai yerel stdio sunucusu çalıştırmaz; bu proje uzak MCP hizmeti sunmaz. Yapılandırma örnekleri için [İstemci kurulumu](docs/client-setup.md) dosyasına bak.

## Katkı

Issue ve pull request katkıları açıktır. Bakım ekibi katkıları aralıklı olarak inceler; yanıt süresi taahhüdü yoktur. Sorun bildirimlerini tekrarlanabilir adımlarla yazın. Özel belgeleri, PDF'leri, kimlik bilgilerini, kişisel ekran görüntülerini, yerel yapılandırma yedeklerini veya gizlenmemiş bilgisayar yollarını eklemeyin. Ayrıntılar: [CONTRIBUTING.md](CONTRIBUTING.md) ve [SECURITY.md](SECURITY.md).

## Lisans ve kaynaklar

MIT Lisansı. Ayrıntılar için [LICENSE](LICENSE) dosyasına bakın.

- [Adobe InDesign geliştirici kaynakları](https://developer.adobe.com/indesign/)
- [Adobe ölçü ve konumlandırma belgeleri](https://developer.adobe.com/indesign/uxp/resources/fundamentals/measurements-and-positioning/)
- [Adobe belge ölçü ayarları örneği](https://developer.adobe.com/indesign/uxp/resources/recipes/document-changes/)
- [Model Context Protocol](https://modelcontextprotocol.io/)
