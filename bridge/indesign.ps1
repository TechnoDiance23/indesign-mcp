param(
  # Optional for backward compatibility. When omitted, the base64 payload is
  # read from standard input, which avoids the Windows command-line length
  # limit (32,767 characters) for large layouts and long text.
  [string]$PayloadBase64
)

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"
$app = $null

try {
  if ([string]::IsNullOrWhiteSpace($PayloadBase64)) {
    $PayloadBase64 = [System.Console]::In.ReadToEnd()
  }
  $PayloadBase64 = $PayloadBase64.Trim()
  if ([string]::IsNullOrWhiteSpace($PayloadBase64)) { throw "The MCP bridge did not receive a payload." }
  $payloadJson = [System.Text.Encoding]::UTF8.GetString([System.Convert]::FromBase64String($PayloadBase64))
  $payload = ConvertFrom-Json -InputObject $payloadJson
  if (-not $payload.script) { throw "The MCP bridge did not receive a valid script." }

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
      throw "No running InDesign COM session was found. This call never starts a new InDesign instance."
    }
    if ($requestedProgId) {
      throw "Could not connect to InDesign through '$requestedProgId'. Open InDesign, check INDESIGN_PROGID, or set INDESIGN_LAUNCH_IF_NEEDED=true."
    }
    throw "No InDesign COM session was found. Open InDesign or set INDESIGN_LAUNCH_IF_NEEDED=true."
  }

  $javascriptLanguage = 1246973031
  $result = [string]$app.DoScript([string]$payload.script, $javascriptLanguage)
  if ([string]::IsNullOrWhiteSpace($result)) { throw "The InDesign script returned no result." }

  $encodedResult = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($result))
  [System.Console]::Out.WriteLine($encodedResult)
  exit 0
} catch {
  $message = [string]$_.Exception.Message
  $errorPayload = [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($message))
  [System.Console]::Out.WriteLine("MCP_ERROR:" + $errorPayload)
  exit 1
} finally {
  # Release the COM reference on both success and failure paths.
  if ($app) {
    try { [System.Runtime.InteropServices.Marshal]::ReleaseComObject($app) | Out-Null } catch {}
  }
}
