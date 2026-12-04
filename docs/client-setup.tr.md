# İstemci kurulumu

Bu proje yerel stdio MCP sunucusu kullanır. Her yapay zekâ istemcisinin ayrı yapılandırması gerekir. Mevcut örnekler için [İngilizce kurulum kılavuzuna](client-setup.md) bakın.

## Güvenilen JSX ve UXP paneli (isteğe bağlı)

`INDESIGN_TRUSTED_SCRIPT_DIR` varsayılan olarak ayarlı değildir; bu nedenle güvenilen JSX aracı klasörü açıkça yapılandırana kadar kullanılamaz. Yalnızca incelediğiniz betikleri içeren bir klasör seçin. Araç klasör altındaki göreli `.jsx` yollarını kabul eder; mutlak yolları, dizin geçişini ve klasör dışına çözülen bağlantıları reddeder. Dosyayı InDesign'ın tam yerel izinleriyle çalıştırır; sandbox değildir.

InDesign UXP panel API'si de varsayılan olarak kapalıdır. Açmak için MCP sunucusunun ortamına `INDESIGN_PANEL_HTTP_ENABLED=true` ekleyin. Sunucu yalnız `127.0.0.1:4318` adresine bağlanır ve bellekte rastgele 256 bit token üretir. UXP WebView, tam `http://127.0.0.1:4318` kaynağından POST ile eşleşir; token'ı config'e kopyalamak gerekmez. Durum, betik listesi ve JSX çalıştırma istekleri bearer token gerektirir; çalıştırma için panel onayı da zorunludur. Diğer Host ve Origin değerleri reddedilir. Port çakışması panel hatası olarak kayda alınır; stdio MCP araçları kullanılabilir kalır.

Örneklerdeki klasör yolu yer tutucudur; kendi bilgisayarınızdaki yolu kullanın:

    INDESIGN_TRUSTED_SCRIPT_DIR=C:\\path\\to\\trusted-jsx
    INDESIGN_PANEL_HTTP_ENABLED=true

Codex `config.toml` dosyasında yalnızca özelliği açmak istediğinizde var olan `env` tablosuna ekleyin:

    env = {
      INDESIGN_LAUNCH_IF_NEEDED = "true",
      INDESIGN_TRUSTED_SCRIPT_DIR = "C:\\path\\to\\trusted-jsx",
      INDESIGN_PANEL_HTTP_ENABLED = "true"
    }

Geliştirme için `uxp-panel/manifest.json` dosyasını UXP Developer Tool ile yükleyin. Paneli dağıtmak için `.ccx` paketini UXP Developer Tool ile üretin; kaynak klasörünü ZIP'leyip `.ccx` uzantısı vermeyin. Paketi Creative Cloud Desktop veya UPIA ile kurun. Bu sürüm çalışmasında kaynak panel InDesign'a yüklenmedi.

Adobe kaynakları: [InDesign UXP manifest](https://developer.adobe.com/indesign/uxp/plugins/concepts/manifest/), [InDesign UXP eklentileri](https://developer.adobe.com/indesign/uxp/plugins/), [ağ izinleri](https://developer.adobe.com/uxp/guides/how-to/recipes/network/), [WebView](https://developer.adobe.com/indesign/uxp/uxp/reference-js/Global%20Members/HTML%20Elements/HTMLWebViewElement/) ve [eklenti kurulumu](https://developer.adobe.com/uxp/guides/how-to/distribution/install/).
