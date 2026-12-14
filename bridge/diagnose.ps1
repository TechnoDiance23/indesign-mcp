# Read-only environment probe for the indesign_diagnose tool and `npm run doctor`.
#
# It takes no parameters and ignores standard input, so it can run nothing but
# the fixed checks below. It never starts InDesign, never connects to COM, and
# never writes to the registry or the file system. It reports:
#   - the PowerShell version, edition and bitness,
#   - the InDesign COM ProgIDs registered under HKEY_CLASSES_ROOT,
#   - how many InDesign processes are running (no paths or user names).
# The result is one line: MCP_DIAGNOSE:<base64 UTF-8 JSON>, or MCP_ERROR:<base64 message>.

$ErrorActionPreference = "Stop"
$ProgressPreference = "SilentlyContinue"

try {
  $registryAvailable = $true
  $progIds = @()
  try {
    foreach ($name in [Microsoft.Win32.Registry]::ClassesRoot.GetSubKeyNames()) {
      if ($name -eq 'InDesign.Application' -or $name -match '^InDesign\.Application\.\d{4}$') {
        $progIds += $name
      }
    }
  } catch {
    # Not Windows, or the registry cannot be read by this user.
    $registryAvailable = $false
  }

  $processCount = @(Get-Process -Name 'InDesign' -ErrorAction SilentlyContinue).Count

  $result = [ordered]@{
    psVersion = $PSVersionTable.PSVersion.ToString()
    psEdition = [string]$PSVersionTable.PSEdition
    is64BitProcess = [Environment]::Is64BitProcess
    is64BitOperatingSystem = [Environment]::Is64BitOperatingSystem
    registryAvailable = $registryAvailable
    progIds = @($progIds | Sort-Object)
    indesignProcessCount = $processCount
  }
  $json = ConvertTo-Json -InputObject $result -Compress -Depth 3
  [System.Console]::Out.WriteLine("MCP_DIAGNOSE:" + [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($json)))
  exit 0
} catch {
  $message = [string]$_.Exception.Message
  [System.Console]::Out.WriteLine("MCP_ERROR:" + [System.Convert]::ToBase64String([System.Text.Encoding]::UTF8.GetBytes($message)))
  exit 1
}
