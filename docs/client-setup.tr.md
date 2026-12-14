# İstemci kurulumu

InDesign MCP **yerel bir stdio MCP sunucusudur**. Yapay zekâ istemcisi, InDesign ile aynı Windows bilgisayarında `node src/index.js` komutunu alt süreç olarak başlatır ve sunucuyla standart giriş/çıkış üzerinden konuşur. Barındırılan veya uzak bir uç nokta yoktur; her istemcinin kendi yapılandırması vardır.

[English](client-setup.md)

> **Test durumu.** COM iş akışı Windows'ta Adobe InDesign 2027 (22.0.0.104) ile canlı bir MCP istemcisi üzerinden bir kez doğrulandı. Aşağıdaki istemci entegrasyonlarının her biri uçtan uca **doğrulanmadı**. Yapılandırma biçimleri, 2026-12-13 tarihinde kontrol edilen resmî belgelere dayanır; biçim değiştiyse bağlantıdaki resmî sayfayı izleyin. Bu sayfa [İngilizce kılavuzun](client-setup.md) çevirisidir; ikisi farklıysa İngilizce sürüm esas alınır.

## Başlamadan önce

1. Node.js 22 veya üstünü kurun ve depoda `npm ci` çalıştırın (ya da `Kurulum.cmd` dosyasını çalıştırın).
2. İki mutlak yolu not edin. Örneklerdeki yollar yer tutucudur:
   - Node.js: `C:\Program Files\nodejs\node.exe`
   - Sunucu giriş noktası: `C:\path\to\indesign-mcp\src\index.js`
3. Gerekli isteğe bağlı ayarları seçin:

| Değişken | Varsayılan | Etkisi |
| --- | --- | --- |
| `INDESIGN_LAUNCH_IF_NEEDED` | ayarsız (kapalı) | `true` olursa, çalışan bir örnek yoksa COM araçları InDesign'ı başlatabilir. |
| `INDESIGN_PROGID` | otomatik | `InDesign.Application.2027` gibi kayıtlı bir COM ProgID'sini sabitler. |
| `INDESIGN_BRIDGE_TIMEOUT_MS` | `600000` (10 dk) | Dönmeyen bir COM çağrısını (ör. InDesign bir iletişim kutusu gösterirken) durdurur; böylece sonraki çağrılar engellenmez. Aralık: 1.000–3.600.000. |
| `INDESIGN_TRUSTED_SCRIPT_DIR` | ayarsız (kapalı) | Güvenilen JSX aracını yalnız bu klasördeki `.jsx` dosyaları için açar. |
| `INDESIGN_PANEL_HTTP_ENABLED` | ayarsız (kapalı) | `true` olursa UXP paneli ve `indesign_uxp_*` araçları için loopback panel API'sini başlatır. |
| `POWERSHELL_EXE` | `powershell.exe` | COM köprüsünün kullandığı PowerShell. |

Depo klasöründen çalıştırılacak genel komut:

    "C:\Program Files\nodejs\node.exe" "C:\path\to\indesign-mcp\src\index.js"

## Claude Desktop

İki yöntemden yalnız birini kullanın; aksi hâlde sunucu iki kez başlar.

**A. Desktop Extension (MCPB paketi).** Paketi oluşturun:

    npm ci
    npx --yes @anthropic-ai/mcpb pack . indesign-mcp.mcpb

Claude Desktop'ta **Settings → Desktop app** bölümünde Extensions yanındaki **Manage** düğmesini seçin (eski arayüzde **Settings → Extensions**), ardından **Advanced settings → Extension Developer → Install Extension…** ile `indesign-mcp.mcpb` dosyasını seçin. Kaynaklar: [Claude Desktop yerel MCP sunucuları](https://support.claude.com/en/articles/10949351-getting-started-with-local-mcp-servers-on-claude-desktop), [MCPB biçimi](https://github.com/modelcontextprotocol/mcpb).

**B. JSON yapılandırması.** **Settings → Developer → Edit Config** ile `%APPDATA%\Claude\claude_desktop_config.json` dosyasını açın ve [İngilizce kılavuzdaki](client-setup.md#option-b-json-configuration) `mcpServers` örneğini ekleyin. JSON'da ters eğik çizgiler çift yazılmalıdır. Claude Desktop'tan tamamen çıkıp yeniden başlatın. Kaynak: [Connect to local MCP servers](https://modelcontextprotocol.io/docs/develop/connect-local-servers).

Tarayıcıdaki Claude (claude.ai) yerel stdio sunucusu başlatamaz; bu proje uzak uç nokta sağlamaz.

## Claude Code

`--` sonrasındaki her şey sunucuyu başlatan komuttur. `--env` ile sunucu adı arasında `--transport stdio` gibi başka bir seçenek bulunmalıdır; aksi hâlde ad, ortam değişkeni çifti olarak okunur.

    claude mcp add --env INDESIGN_LAUNCH_IF_NEEDED=true --transport stdio --scope user indesign -- "C:\Program Files\nodejs\node.exe" "C:\path\to\indesign-mcp\src\index.js"

Bağlantıyı `claude mcp list`, `claude mcp get indesign` veya oturum içinde `/mcp` ile kontrol edin. Kaynak: [Claude Code MCP belgeleri](https://code.claude.com/docs/en/mcp).

## OpenAI Codex (CLI ve IDE eklentisi)

Codex, MCP sunucularını `~/.codex/config.toml` dosyasından okur (Windows'ta `%USERPROFILE%\.codex\config.toml`). Proje düzeyindeki `.codex/config.toml` yalnız güvenilen projelerde geçerlidir. OpenAI belgelerine göre Codex CLI, IDE eklentisi ve ChatGPT masaüstü uygulaması aynı Codex ana bilgisayarı için bu yapılandırmayı paylaşır.

```toml
[mcp_servers.indesign]
command = 'C:\Program Files\nodejs\node.exe'
args = ['C:\path\to\indesign-mcp\src\index.js']
cwd = 'C:\path\to\indesign-mcp'
startup_timeout_sec = 20
# Büyük yerleşimler ve PDF dışa aktarma 60 saniyelik varsayılandan uzun sürebilir.
tool_timeout_sec = 300

[mcp_servers.indesign.env]
INDESIGN_LAUNCH_IF_NEEDED = "true"
```

Tek tırnaklı TOML dizeleri değişmezdir; ters eğik çizgiyi kaçırmak gerekmez. Çok satırlı satır içi `env = { ... }` yerine ayrı `[mcp_servers.indesign.env]` tablosu kullanın. Komut satırı alternatifi:

    codex mcp add indesign --env INDESIGN_LAUNCH_IF_NEEDED=true -- "C:\Program Files\nodejs\node.exe" "C:\path\to\indesign-mcp\src\index.js"

Kaynak: [Codex: Model Context Protocol](https://developers.openai.com/codex/mcp).

## ChatGPT

ChatGPT'nin kendisi yerel stdio sunucusu başlatmaz. Özel MCP sunucuları **Server URL** ile eklenir ve SSE ya da streaming HTTP kullanır ([Add custom MCP server](https://developers.openai.com/api/docs/guides/developer-mode)). Bu proje yalnız yerel stdio sunucusu sağladığından doğrudan ChatGPT kurulum adımı yoktur. OpenAI'nin [Secure MCP Tunnel](https://developers.openai.com/api/docs/guides/secure-mcp-tunnels) özelliği, ağınızda çalışan bir `tunnel-client` ile özel stdio veya HTTP MCP sunucularını bağlayabilir; OpenAI Platform tünel izinleri ve çalışma alanında yönetici izni gerektirir. Bu yol InDesign MCP ile **denenmedi**. ChatGPT masaüstü uygulamasındaki Codex özellikleri yukarıdaki Codex yapılandırmasını kullanır.

## Diğer MCP istemcileri

Yerel stdio MCP sunucusu başlatabilen her istemci çalışabilir; ancak yalnız Test durumunda anlatılan iş akışı doğrulandı. Çoğu istemci aynı bilgileri ister: **command** (`node.exe` mutlak yolu), **args** (`src/index.js` mutlak yolu), destekleniyorsa **cwd** (depo klasörü) ve **env** (yukarıdaki isteğe bağlı değişkenler). Gemini CLI, Google Antigravity ve Windsurf gibi birçok JSON tabanlı istemci Claude Desktop örneğindeki `mcpServers` nesnesini; Visual Studio Code ise `mcp.json` içinde `"type": "stdio"` ile `servers` nesnesini kullanır. Tam dosya ve anahtarlar için istemcinizin güncel MCP belgelerine bakın.

## Güvenilen JSX ve UXP paneli (isteğe bağlı)

`INDESIGN_TRUSTED_SCRIPT_DIR` varsayılan olarak ayarlı değildir; bu nedenle güvenilen JSX aracı klasör yapılandırılana kadar kullanılamaz. Yalnız incelediğiniz betikleri içeren bir klasör seçin. Araç klasör içindeki göreli `.jsx` yollarını kabul eder; mutlak yolları, dizin geçişini ve klasör dışına çözülen bağlantıları reddeder. Dosyayı InDesign'ın tam yerel izinleriyle çalıştırır; sandbox değildir.

UXP panel API'si de varsayılan olarak kapalıdır. `INDESIGN_PANEL_HTTP_ENABLED=true` ile sunucu yalnız `127.0.0.1:4318` adresine bağlanır ve bellekte rastgele 256 bit token üretir. Panelin WebView'u tam `http://127.0.0.1:4318` kaynağından POST ile eşleşir; token'ı yapılandırmaya kopyalamak gerekmez. Durum, betik listesi ve JSX çalıştırma bearer token gerektirir; çalıştırma ayrıca panelde açık onay ister. Diğer Host ve Origin değerleri reddedilir. Port çakışması kayda alınır; stdio araçları kullanılabilir kalır.

Geliştirme için `uxp-panel/manifest.json` dosyasını Adobe UXP Developer Tool ile yükleyin. Dağıtım için `.ccx` paketini UXP Developer Tool ile üretin; kaynak klasörünü ZIP'leyip yeniden adlandırmayın. Panel bu projenin testlerinde gerçek bir InDesign ortamına yüklenmedi; kodu yalnız otomatik simülasyonlarla sınanır. Ayrıntılar için [UXP köprüsü kılavuzuna](uxp-bridge.md) bakın.

## Bağlantıyı doğrulama

1. İstemciyi yeniden başlatın veya yenileyin.
2. İstemcinin `indesign_*` araçlarını listelediğini doğrulayın.
3. `indesign_status` aracını çağırın.
4. Geçici bir çıktı klasöründe deneme yerleşimi oluşturun.

Araç listesi yalnız MCP bağlantısını kanıtlar. COM köprüsü ve dışa aktarma için başarılı bir `indesign_status` çağrısı ve kaydedilmiş bir deneme belgesi gerekir.

## Sorun giderme

- İstemciden `indesign_diagnose` aracını çağırmasını isteyin. Araç salt okunurdur, InDesign'ı asla başlatmaz ve her denetimi geçti, uyarı veya başarısız olarak, İngilizce bir çözüm önerisiyle bildirir: Windows, Node.js, PowerShell, köprü betikleri, InDesign'ın COM kaydı, InDesign'ın çalışıp erişilebilir olması, sürümü, güvenilen betik klasörü, UXP panel bağlantısı ve köprü zaman aşımı. Sunucunun kendi ortamını gördüğü için istemci yapılandırmanızdaki ayarları yansıtır.
- Aynı denetimleri MCP istemcisi olmadan yapmak için depo klasöründe bir terminalde `npm run doctor` çalıştırın (JSON için `-- --json` ekleyin). Komut o terminalin ortam değişkenlerini okur; bunlar istemcinizin sunucuya verdiği değerlerden farklı olabilir.
- Tüm COM iş akışını kendi InDesign'ınızla kanıtlamak için InDesign'ı açın, `npm run smoke` çalıştırın ve oluşan `smoke-report.md` dosyasını paylaşın. Bkz. [Kendi bilgisayarında doğrula](../README.tr.md#kendi-bilgisayarında-doğrula).
- InDesign açıkken "No running InDesign COM session" hatasının yaygın bir nedeni: InDesign ile MCP istemcisi farklı Windows kullanıcılarıyla çalışıyordur ya da biri "Yönetici olarak çalıştır" ile başlatılmıştır. İkisini de aynı kullanıcıyla, normal şekilde başlatın.
