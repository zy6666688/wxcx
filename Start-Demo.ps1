$ErrorActionPreference = 'Stop'

$launcher = Join-Path $PSScriptRoot 'launch-demo.ps1'
if (-not (Test-Path -LiteralPath $launcher)) {
  Write-Error "launch-demo.ps1 was not found in: $PSScriptRoot. Restore launch-demo.ps1 or run from a complete project copy."
  exit 1
}

& $launcher
