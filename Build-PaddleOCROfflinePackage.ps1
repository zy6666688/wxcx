param(
  [Parameter(Mandatory = $true)]
  [string]$PythonInstallerPath,
  [string]$OutputDir = (Join-Path $PSScriptRoot 'release\paddleocr-offline'),
  [string]$ModelCachePath = (Join-Path $env:USERPROFILE '.paddleocr\whl')
)

$ErrorActionPreference = 'Stop'

function Resolve-ExistingPath($path, $label) {
  if (-not (Test-Path -LiteralPath $path)) {
    throw "$label not found: $path"
  }
  (Resolve-Path -LiteralPath $path).Path
}

function Assert-InProject($path) {
  $projectRoot = (Resolve-Path -LiteralPath $PSScriptRoot).Path
  $full = [System.IO.Path]::GetFullPath($path)
  if (-not $full.StartsWith($projectRoot, [System.StringComparison]::OrdinalIgnoreCase)) {
    throw "OutputDir must stay inside project root: $full"
  }
  $full
}

function Pack-InstalledPaddlePaddle($destination) {
  $sitePackages = python -c "import importlib.metadata as m; print(m.distribution('paddlepaddle').locate_file(''))"
  $distInfo = python -c "import importlib.metadata as m; print(m.distribution('paddlepaddle')._path)"
  if ($LASTEXITCODE -ne 0 -or -not $sitePackages -or -not $distInfo) {
    throw 'Installed paddlepaddle==2.6.0 was not found; cannot repack local wheel.'
  }
  $version = python -c "import importlib.metadata as m; print(m.version('paddlepaddle'))"
  if ($version -ne '2.6.0') {
    throw "Installed paddlepaddle version must be 2.6.0, got $version"
  }

  $packRoot = Join-Path $staging 'repacked\paddlepaddle'
  if (Test-Path -LiteralPath $packRoot) {
    Remove-Item -LiteralPath $packRoot -Recurse -Force
  }
  New-Item -ItemType Directory -Force -Path $packRoot | Out-Null
  Copy-Item -LiteralPath (Join-Path $sitePackages 'paddle') -Destination (Join-Path $packRoot 'paddle') -Recurse
  Copy-Item -LiteralPath $distInfo -Destination (Join-Path $packRoot (Split-Path -Leaf $distInfo)) -Recurse
  python -m wheel pack -d $destination $packRoot
  if ($LASTEXITCODE -ne 0) {
    throw "wheel pack for paddlepaddle failed with exit code $LASTEXITCODE"
  }
  Remove-Item -LiteralPath (Join-Path $staging 'repacked') -Recurse -Force
}

$pythonInstaller = Resolve-ExistingPath $PythonInstallerPath 'Python 3.12 x64 installer'
$modelCache = Resolve-ExistingPath $ModelCachePath 'PaddleOCR model cache'
$requirements = Resolve-ExistingPath (Join-Path $PSScriptRoot 'server\tools\paddleocr-requirements.txt') 'PaddleOCR requirements'
$proxyScript = Resolve-ExistingPath (Join-Path $PSScriptRoot 'server\tools\paddleocr_proxy.py') 'PaddleOCR proxy'
$installerScript = Resolve-ExistingPath (Join-Path $PSScriptRoot 'Install-PaddleOCROffline.ps1') 'Offline install script'
$startScript = Resolve-ExistingPath (Join-Path $PSScriptRoot 'Start-PaddleOCR.ps1') 'OCR start script'

$output = Assert-InProject $OutputDir
$staging = "$output.tmp"
if (Test-Path -LiteralPath $staging) {
  Remove-Item -LiteralPath $staging -Recurse -Force
}
if (Test-Path -LiteralPath $output) {
  Remove-Item -LiteralPath $output -Recurse -Force
}

New-Item -ItemType Directory -Force -Path $staging | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $staging 'wheels') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $staging 'models') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $staging 'python') | Out-Null
New-Item -ItemType Directory -Force -Path (Join-Path $staging 'scripts') | Out-Null

Copy-Item -LiteralPath $requirements -Destination (Join-Path $staging 'wheels\requirements.txt')
Copy-Item -LiteralPath $pythonInstaller -Destination (Join-Path $staging ("python\" + (Split-Path -Leaf $pythonInstaller)))
Copy-Item -LiteralPath $proxyScript -Destination (Join-Path $staging 'scripts\paddleocr_proxy.py')
Copy-Item -LiteralPath $installerScript -Destination (Join-Path $staging 'Install-PaddleOCROffline.ps1')
Copy-Item -LiteralPath $startScript -Destination (Join-Path $staging 'Start-PaddleOCR.ps1')
Copy-Item -LiteralPath $modelCache -Destination (Join-Path $staging 'models\whl') -Recurse

$wheelDir = Join-Path $staging 'wheels'
Pack-InstalledPaddlePaddle $wheelDir
python -m pip download --only-binary=:all: --find-links $wheelDir --dest $wheelDir -r $requirements
if ($LASTEXITCODE -ne 0) {
  throw "pip download failed with exit code $LASTEXITCODE"
}

$files = Get-ChildItem -LiteralPath $staging -File -Recurse | ForEach-Object {
  $hash = Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256
  [PSCustomObject]@{
    path = $_.FullName.Substring($staging.Length + 1).Replace('\', '/')
    bytes = $_.Length
    sha256 = $hash.Hash.ToLowerInvariant()
  }
}

$manifest = [PSCustomObject]@{
  generatedAt = (Get-Date).ToUniversalTime().ToString('o')
  target = 'windows-x64-python-3.12'
  pythonInstaller = Split-Path -Leaf $pythonInstaller
  requirements = @('paddleocr==2.7.3', 'paddlepaddle==2.6.0', 'numpy==1.26.2', 'setuptools')
  sourceModelCache = $modelCache
  modelRoot = 'models/whl'
  files = $files
}
$manifest | ConvertTo-Json -Depth 5 | Set-Content -LiteralPath (Join-Path $staging 'manifest.json') -Encoding UTF8

Move-Item -LiteralPath $staging -Destination $output
Write-Host "PaddleOCR offline package created: $output"
