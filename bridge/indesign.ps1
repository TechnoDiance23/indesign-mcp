param(
  [Parameter(Mandatory = $true)]
  [string]$PayloadBase64
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

try {
  $payloadJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($PayloadBase64))
  $payload = ConvertFrom-Json -InputObject $payloadJson
  if (-not $payload.script) { throw "MCP köprüsüne geçerli bir komut gelmedi." }

  $requestedProgId = $env:INDESIGN_PROGID
  if ($requestedProgId) {
    $candidates = @($requestedProgId)
  } else {
    $versions = @()
    foreach ($name in [Microsoft.Win32.Registry]::ClassesRoot.GetSubKeyNames()) {
      if ($name -match '^InDesign\.Application\.(\d{4})$') {
        $versions += [pscustomobject]@{ Name = $name; Version = [int]$Matches[1] }
      }
    }
    $candidates = @($versions | Sort-Object Version -Descending | ForEach-Object { $_.Name })
    $candidates += "InDesign.Application"
  }

  $app = $null
  foreach ($progId in $candidates) {
    try {
      $app = [System.Runtime.InteropServices.Marshal]::GetActiveObject($progId)
      if ($app) { break }
    } catch {
      $app = $null
    }
  }

  $connectExistingOnly = $payload.connectExistingOnly -eq $true
  if (-not $app -and -not $connectExistingOnly -and $env:INDESIGN_LAUNCH_IF_NEEDED -eq "true") {
    foreach ($progId in $candidates) {
      try {
        $app = New-Object -ComObject $progId -ErrorAction Stop
        if ($app) { break }
      } catch {
        $app = $null
      }
    }
  }

  if (-not $app) {
    if ($connectExistingOnly) {
      throw "Etkin InDesign COM oturumu bulunamadı. Bu çağrı yeni bir InDesign örneği başlatmaz."
    }
    if ($requestedProgId) {
      throw "InDesign COM oturumuna '$requestedProgId' üzerinden bağlanılamadı. InDesign'ı açın, INDESIGN_PROGID değerini kontrol edin veya INDESIGN_LAUNCH_IF_NEEDED=true ayarını etkinleştirin."
    }
    throw "InDesign COM oturumu bulunamadı. InDesign'ı açın veya INDESIGN_LAUNCH_IF_NEEDED=true ayarını etkinleştirin."
  }

  $javascriptLanguage = 1246973031
  $result = [string]$app.DoScript([string]$payload.script, $javascriptLanguage)
  if ([string]::IsNullOrWhiteSpace($result)) { throw "InDesign betiği sonuç döndürmedi." }

  $encodedResult = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($result))
  [System.Console]::Out.WriteLine($encodedResult)
  [System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) | Out-Null
  exit 0
} catch {
  $message = [string]$_.Exception.Message
  $errorPayload = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($message))
  [System.Console]::Out.WriteLine("MCP_ERROR:" + $errorPayload)
  exit 1
}
