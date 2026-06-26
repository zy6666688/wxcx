param(
  [Parameter(Mandatory = $true)]
  [string]$BaseUrl
)

$ErrorActionPreference = 'Stop'

if ($BaseUrl -notmatch '^http://[A-Za-z0-9\.\-]+:\d+$') {
  throw 'BaseUrl must look like http://192.168.x.x:8787. Local-network mode intentionally does not configure HTTPS.'
}

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$apiFile = Join-Path $projectRoot 'config\api.js'
if (-not (Test-Path -LiteralPath $apiFile)) {
  throw "config\api.js not found: $apiFile"
}

$content = Get-Content -LiteralPath $apiFile -Raw
$updated = $content -replace "const DEFAULT_BASE_URL = 'http://[^']+';", "const DEFAULT_BASE_URL = '$BaseUrl';"
if ($updated -eq $content) {
  throw 'Could not update DEFAULT_BASE_URL in config\api.js.'
}

Set-Content -LiteralPath $apiFile -Value $updated -Encoding UTF8
Write-Host "Updated mini-program API baseUrl to $BaseUrl" -ForegroundColor Green
Write-Host 'Open WeChat DevTools, rebuild the mini-program, and keep legal-domain checking disabled for local-network testing.' -ForegroundColor Yellow
