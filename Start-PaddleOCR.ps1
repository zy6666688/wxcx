$ErrorActionPreference = 'Stop'

$script = Join-Path $PSScriptRoot 'server\tools\paddleocr_proxy.py'
if (-not (Test-Path -LiteralPath $script)) {
  Write-Error "PaddleOCR proxy script was not found: $script"
  exit 1
}

function Read-EnvFile($path) {
  $values = @{}
  if (-not (Test-Path -LiteralPath $path)) {
    return $values
  }
  Get-Content -LiteralPath $path | ForEach-Object {
    $line = $_.Trim()
    if ($line -and (-not $line.StartsWith('#')) -and $line -match '=') {
      $parts = $line.Split('=', 2)
      $values[$parts[0].Trim()] = $parts[1].Trim()
    }
  }
  return $values
}

$envValues = Read-EnvFile (Join-Path $PSScriptRoot 'server\.env')

if (-not $env:OCR_PROXY_API_KEY) {
  if ($envValues.OCR_API_KEY) {
    $env:OCR_PROXY_API_KEY = $envValues.OCR_API_KEY
  } else {
    $env:OCR_PROXY_API_KEY = 'local-paddleocr-dev-key'
  }
}
if ($envValues.OCR_ENDPOINT) {
  try {
    $uri = [Uri]$envValues.OCR_ENDPOINT
    if (-not $env:OCR_PROXY_HOST) {
      $env:OCR_PROXY_HOST = $uri.Host
    }
    if (-not $env:OCR_PROXY_PORT -and $uri.Port -gt 0) {
      $env:OCR_PROXY_PORT = [string]$uri.Port
    }
  } catch {
    Write-Warning "Cannot parse OCR_ENDPOINT from server\.env: $($envValues.OCR_ENDPOINT)"
  }
}
if (-not $env:OCR_PROXY_HOST) { $env:OCR_PROXY_HOST = '127.0.0.1' }
if (-not $env:OCR_PROXY_PORT) { $env:OCR_PROXY_PORT = '8791' }

$projectModelRoot = Join-Path $PSScriptRoot 'server\tools\paddleocr_models\whl'
$runtimeModelRoot = Join-Path $env:LOCALAPPDATA 'InvoicePaddleOCR\models\whl'
if ((-not (Test-Path -LiteralPath $runtimeModelRoot)) -and (Test-Path -LiteralPath $projectModelRoot)) {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $runtimeModelRoot) | Out-Null
  Copy-Item -LiteralPath $projectModelRoot -Destination $runtimeModelRoot -Recurse
}
if (-not $env:PADDLEOCR_MODEL_ROOT) {
  if (Test-Path -LiteralPath $runtimeModelRoot) {
    $env:PADDLEOCR_MODEL_ROOT = $runtimeModelRoot
  } elseif (Test-Path -LiteralPath $projectModelRoot) {
    $env:PADDLEOCR_MODEL_ROOT = $projectModelRoot
  }
}

$venvPython = Join-Path $PSScriptRoot '.venv-ocr\Scripts\python.exe'
$python = if (Test-Path -LiteralPath $venvPython) { $venvPython } else { 'python' }

& $python $script --host $env:OCR_PROXY_HOST --port $env:OCR_PROXY_PORT
