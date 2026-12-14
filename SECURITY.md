# Security

## Supported versions

Security fixes are made on the latest release line (currently 0.3.x). Please reproduce issues on the latest release before reporting them.

## Reporting a vulnerability

Use GitHub's private vulnerability reporting for this repository if it is enabled. Otherwise, open a public issue that only asks for a private contact channel, without technical details. There is no guaranteed response time. InDesign MCP is an independent, unofficial project; report vulnerabilities in Adobe InDesign itself to Adobe.

## Scope

This is a local MCP server. It runs with the Windows permissions of the account that launches it and can open or create files at paths supplied in tool calls. Review tool requests and paths before use.

Do not publish credentials, private documents, full local paths, or personal data in issues or pull requests. For a sensitive security report, use GitHub's private vulnerability reporting for this repository if it is enabled. Do not include private files in a public issue.

## Trusted JSX and local panel API

The trusted JSX tool is disabled unless `INDESIGN_TRUSTED_SCRIPT_DIR` points to a folder. It accepts only relative `.jsx` paths beneath the canonical folder and rejects traversal, absolute paths, and links to files outside it. Running JSX is arbitrary local InDesign code, not a sandbox. It can modify open documents, preferences, and files with the Windows permissions of the InDesign account. Review a specific file and get the user's explicit approval before execution.

The optional UXP panel API is disabled unless `INDESIGN_PANEL_HTTP_ENABLED=true`. It binds only to IPv4 loopback on port 4318. Pairing is a POST accepted only from the exact panel origin with an exact Host header and loopback peer address; the process creates a random 256-bit bearer token in memory. All data, execution, and UXP command-queue routes require that token, and execution requires an explicit confirmation field. Request bodies are size-limited, and the UXP queue accepts only a fixed allowlist of actions with plain JSON input. The panel keeps the token in memory and does not write it to the plugin files or configuration.

Host and Origin validation protect against browser-based cross-origin requests and DNS rebinding. They do not authenticate other native processes running as the same Windows user; a same-user local process can make loopback requests or automate InDesign directly. Treat the panel opt-in as a local-machine feature, not a boundary against local malware. The UXP manifest allows only `http://127.0.0.1:4318` for its network and WebView permissions and does not request `domains: "all"`.

## Güvenilen JSX ve yerel panel API'si

Güvenilen JSX aracı, `INDESIGN_TRUSTED_SCRIPT_DIR` bir klasöre ayarlanmadıkça kapalıdır. Yalnız gerçek klasör içindeki göreli `.jsx` yollarını kabul eder; dizin geçişini, mutlak yolları ve klasör dışındaki dosyalara giden bağlantıları reddeder. JSX çalıştırma sandbox değildir; InDesign hesabının Windows izinleriyle belgeyi, tercihleri veya dosyaları değiştirebilir. Çalıştırmadan önce belirli dosyayı inceleyip kullanıcıdan açık onay alın.

İsteğe bağlı UXP panel API'si `INDESIGN_PANEL_HTTP_ENABLED=true` olmadıkça başlatılmaz. Yalnız IPv4 loopback'te 4318 portuna bağlanır. Eşleştirme tam panel kaynağından gelen POST, tam Host ve loopback istemcisi ister; süreç bellekte rastgele 256 bit bearer token üretir. Veri, çalıştırma ve UXP komut kuyruğu rotaları bu token'ı, çalıştırma ayrıca açık onayı gerektirir. İstek gövdeleri boyutla sınırlıdır; UXP kuyruğu yalnız sabit izin listesindeki işlemleri ve düz JSON girdisini kabul eder. Panel token'ı bellekte tutar; eklenti dosyalarına veya yapılandırmaya yazmaz.

Host ve Origin doğrulaması tarayıcı kaynaklı siteler arası istekleri ve DNS rebinding'i engellemeye yardımcı olur. Aynı Windows kullanıcısı altında çalışan diğer yerel süreçleri kimlik doğrulamaz; bu süreçler loopback'e istek gönderebilir veya InDesign'ı doğrudan otomatikleştirebilir. Panel opt-in ayarını yerel makine özelliği olarak değerlendirin; yerel zararlı yazılımlara karşı güvenlik sınırı değildir. UXP manifesti yalnız `http://127.0.0.1:4318` ağına ve WebView'a izin verir; `domains: "all"` istemez.
