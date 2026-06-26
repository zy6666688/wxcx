param(
  [string]$PackagePath = (Join-Path $PSScriptRoot 'release\paddleocr-offline'),
  [string]$Endpoint = 'http://127.0.0.1:8791/ocr',
  [string]$ApiKey = 'local-paddleocr-dev-key',
  [int]$TimeoutMs = 45000
)

$ErrorActionPreference = 'Stop'

function Resolve-ExistingPath($path, $label) {
  if (-not (Test-Path -LiteralPath $path)) {
    throw "$label not found: $path"
  }
  (Resolve-Path -LiteralPath $path).Path
}

function Find-Python312 {
  $candidates = @(
    (Join-Path $PSScriptRoot '.venv-ocr\Scripts\python.exe'),
    'python',
    'py'
  )
  foreach ($candidate in $candidates) {
    try {
      $args = if ($candidate -eq 'py') { @('-3.12', '-c', 'import platform,sys; print(sys.executable); print(platform.architecture()[0]); print(sys.version_info[:2])') } else { @('-c', 'import platform,sys; print(sys.executable); print(platform.architecture()[0]); print(sys.version_info[:2])') }
      $result = & $candidate @args 2>$null
      if ($LASTEXITCODE -eq 0 -and $result[1] -eq '64bit' -and $result[2] -eq '(3, 12)') {
        return $result[0]
      }
    } catch {
      continue
    }
  }
  return ''
}

function Set-EnvValue($path, $key, $value) {
  $line = "$key=$value"
  if (-not (Test-Path -LiteralPath $path)) {
    Set-Content -LiteralPath $path -Value $line -Encoding UTF8
    return
  }
  $lines = Get-Content -LiteralPath $path
  $found = $false
  $next = foreach ($item in $lines) {
    if ($item -match "^\s*$([regex]::Escape($key))=") {
      $found = $true
      $line
    } else {
      $item
    }
  }
  if (-not $found) {
    $next += $line
  }
  Set-Content -LiteralPath $path -Value $next -Encoding UTF8
}

$package = Resolve-ExistingPath $PackagePath 'PaddleOCR offline package'
$wheels = Resolve-ExistingPath (Join-Path $package 'wheels') 'offline wheels'
$requirements = Resolve-ExistingPath (Join-Path $wheels 'requirements.txt') 'offline requirements'
$models = Resolve-ExistingPath (Join-Path $package 'models\whl') 'offline PaddleOCR models'
$pythonInstaller = Get-ChildItem -LiteralPath (Join-Path $package 'python') -Filter 'python-3.12*amd64*.exe' -File | Select-Object -First 1

$python = Find-Python312
if (-not $python) {
  if (-not $pythonInstaller) {
    throw 'Python 3.12 x64 was not found and no offline installer is bundled.'
  }
  Start-Process -FilePath $pythonInstaller.FullName -ArgumentList @('/quiet', 'InstallAllUsers=0', 'PrependPath=1', 'Include_pip=1', 'Include_test=0') -Wait
  $python = Find-Python312
  if (-not $python) {
    throw 'Python 3.12 x64 installer completed, but python was not found. Open a new PowerShell and rerun this script.'
  }
}

$venv = Join-Path $PSScriptRoot '.venv-ocr'
$venvPython = Join-Path $venv 'Scripts\python.exe'
if (-not (Test-Path -LiteralPath $venvPython)) {
  & $python -m venv $venv
}

& $venvPython -m pip install --no-index --find-links $wheels -r $requirements

$targetModelRoot = Join-Path $PSScriptRoot 'server\tools\paddleocr_models'
if (Test-Path -LiteralPath $targetModelRoot) {
  Remove-Item -LiteralPath $targetModelRoot -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $targetModelRoot | Out-Null
Copy-Item -LiteralPath $models -Destination (Join-Path $targetModelRoot 'whl') -Recurse

$runtimeModelRoot = Join-Path $env:LOCALAPPDATA 'InvoicePaddleOCR\models'
if (Test-Path -LiteralPath $runtimeModelRoot) {
  Remove-Item -LiteralPath $runtimeModelRoot -Recurse -Force
}
New-Item -ItemType Directory -Force -Path $runtimeModelRoot | Out-Null
Copy-Item -LiteralPath $models -Destination (Join-Path $runtimeModelRoot 'whl') -Recurse

$envFile = Join-Path $PSScriptRoot 'server\.env'
if (-not (Test-Path -LiteralPath $envFile)) {
  $example = Join-Path $PSScriptRoot 'server\.env.example'
  if (Test-Path -LiteralPath $example) {
    Copy-Item -LiteralPath $example -Destination $envFile
  }
}
Set-EnvValue $envFile 'OCR_PROVIDER' 'remote'
Set-EnvValue $envFile 'OCR_ENDPOINT' $Endpoint
Set-EnvValue $envFile 'OCR_API_KEY' $ApiKey
Set-EnvValue $envFile 'OCR_TIMEOUT_MS' $TimeoutMs

& $venvPython (Join-Path $PSScriptRoot 'server\tools\paddleocr_proxy.py') --self-test
Write-Host "PaddleOCR offline install complete. Start with: .\Start-PaddleOCR.ps1"
