$ErrorActionPreference = 'Stop'

$projectRoot = Split-Path -Parent $MyInvocation.MyCommand.Path
$serverRoot = Join-Path $projectRoot 'server'
$healthUrl = 'http://127.0.0.1:8787/health'
$logRoot = Join-Path $serverRoot 'logs'
$stdoutLog = Join-Path $logRoot 'server.stdout.log'
$stderrLog = Join-Path $logRoot 'server.stderr.log'

function Read-DemoEnvFile {
  $envFile = Join-Path $serverRoot '.env'
  $values = @{}
  if (-not (Test-Path -LiteralPath $envFile)) {
    return $values
  }
  Get-Content -LiteralPath $envFile | ForEach-Object {
    $line = [string]$_
    if (-not $line.Trim() -or $line.Trim().StartsWith('#')) {
      return
    }
    $parts = $line.Split('=', 2)
    if ($parts.Count -eq 2) {
      $values[$parts[0].Trim()] = $parts[1].Trim().Trim('"')
    }
  }
  return $values
}

function Ensure-DemoEnvFile {
  $envFile = Join-Path $serverRoot '.env'
  if (Test-Path -LiteralPath $envFile) {
    return
  }
  $template = Join-Path $serverRoot '.env.example'
  if (-not (Test-Path -LiteralPath $template)) {
    throw 'server\.env is missing and server\.env.example was not found.'
  }
  Copy-Item -LiteralPath $template -Destination $envFile
  Write-Host '      Created server\.env from server\.env.example.' -ForegroundColor Yellow
}

function Ensure-ServerDependencies {
  $nodeModules = Join-Path $serverRoot 'node_modules'
  if (Test-Path -LiteralPath $nodeModules) {
    return
  }
  if (-not (Get-Command npm -ErrorAction SilentlyContinue)) {
    throw 'npm was not found. Install Node.js 18 or newer first.'
  }
  Write-Host '      Installing backend dependencies...' -ForegroundColor Yellow
  Push-Location $serverRoot
  try {
    & npm ci
    if ($LASTEXITCODE -ne 0) {
      throw 'npm ci failed.'
    }
  } finally {
    Pop-Location
  }
}

function Ensure-LocalDemoInfrastructure {
  param(
    [hashtable]$EnvValues
  )
  if ($EnvValues['STORAGE_BACKEND'] -ne 'postgres' -or -not $EnvValues['DATABASE_URL']) {
    return
  }
  try {
    $databaseUri = [Uri]$EnvValues['DATABASE_URL']
  } catch {
    return
  }
  if (@('127.0.0.1', 'localhost', '::1') -notcontains $databaseUri.Host) {
    return
  }
  if (-not (Get-Command docker -ErrorAction SilentlyContinue)) {
    throw 'Local PostgreSQL is configured, but Docker was not found.'
  }
  $composeFile = Join-Path $projectRoot 'docker-compose.preprod.yml'
  Write-Host '      Starting local PostgreSQL/Redis/MinIO/ClamAV...' -ForegroundColor Yellow
  & docker compose --project-name invoice-preprod -f $composeFile up -d
  if ($LASTEXITCODE -ne 0) {
    throw 'Local infrastructure failed to start.'
  }
  for ($attempt = 1; $attempt -le 60; $attempt++) {
    $pending = @(
      'invoice-preprod-postgres', 'invoice-preprod-redis' |
        Where-Object { (& docker inspect --format '{{.State.Health.Status}}' $_ 2>$null) -ne 'healthy' }
    )
    if ($pending.Count -eq 0) {
      return
    }
    Start-Sleep -Milliseconds 500
  }
  throw 'Local PostgreSQL/Redis did not become healthy within 30 seconds.'
}

function Resolve-DemoPath {
  param(
    [string]$ConfiguredPath,
    [string]$FallbackPath
  )
  $value = if ($ConfiguredPath) { $ConfiguredPath } else { $FallbackPath }
  if ([System.IO.Path]::IsPathRooted($value)) {
    return $value
  }
  return (Join-Path $serverRoot $value)
}

function Test-DemoHealth {
  try {
    $response = Invoke-WebRequest `
      -Uri $healthUrl `
      -UseBasicParsing `
      -TimeoutSec 2 `
      -Proxy $null
    if ($response.StatusCode -ne 200) {
      return $false
    }
    $health = $response.Content | ConvertFrom-Json
    return $health.ok -eq $true
  } catch {
    return $false
  }
}

function Test-DemoPortOccupied {
  try {
    return [bool](Get-NetTCPConnection -LocalPort 8787 -State Listen -ErrorAction SilentlyContinue)
  } catch {
    return $false
  }
}

function Get-LocalIPv4Priority {
  param(
    [string]$IpAddress
  )
  if ($IpAddress -match '^192\.168\.') { return 0 }
  if ($IpAddress -match '^10\.') { return 1 }
  if ($IpAddress -match '^172\.(1[6-9]|2[0-9]|3[0-1])\.') { return 2 }
  if ($IpAddress -match '^169\.254\.') { return 50 }
  if ($IpAddress -match '^198\.1[89]\.') { return 60 }
  return 20
}

function Get-LocalIPv4Addresses {
  try {
    return @(
      Get-NetIPAddress -AddressFamily IPv4 -ErrorAction SilentlyContinue |
        Where-Object { -not $_.IPAddress.StartsWith('127.') -and $_.PrefixOrigin -ne 'WellKnown' } |
        Sort-Object @{ Expression = { Get-LocalIPv4Priority $_.IPAddress } }, IPAddress |
        Select-Object -ExpandProperty IPAddress
    )
  } catch {
    return @()
  }
}

function Invoke-AdminLogin {
  param(
    [hashtable]$EnvValues
  )
  $tenantId = if ($EnvValues['ADMIN_TENANT_ID']) { $EnvValues['ADMIN_TENANT_ID'] } else { 'default' }
  $accountId = if ($EnvValues['ADMIN_ACCOUNT']) { $EnvValues['ADMIN_ACCOUNT'] } else { 'owner' }
  $password = if ($EnvValues['ADMIN_PASSWORD']) { $EnvValues['ADMIN_PASSWORD'] } else { 'ChangeMe123!' }
  try {
    $body = @{
      tenantId = $tenantId
      accountId = $accountId
      password = $password
    } | ConvertTo-Json -Compress
    $response = Invoke-WebRequest `
      -Uri 'http://127.0.0.1:8787/admin/auth/login' `
      -Method Post `
      -Body $body `
      -ContentType 'application/json' `
      -UseBasicParsing `
      -TimeoutSec 3 `
      -Proxy $null
    if ($response.StatusCode -eq 200) {
      $data = $response.Content | ConvertFrom-Json
      return $data.token
    }
  } catch {
    return $null
  }
  return $null
}

function Invoke-AdminJson {
  param(
    [string]$Path,
    [string]$BearerToken,
    [string]$AdminKey
  )
  if (-not $BearerToken -and -not $AdminKey) {
    return $null
  }
  try {
    $headers = @{}
    if ($BearerToken) {
      $headers['Authorization'] = "Bearer $BearerToken"
    } elseif ($AdminKey) {
      $headers['X-Admin-Key'] = $AdminKey
    }
    $url = "http://127.0.0.1:8787$Path"
    $response = Invoke-WebRequest `
      -Uri $url `
      -Headers $headers `
      -UseBasicParsing `
      -TimeoutSec 3 `
      -Proxy $null
    if ($response.StatusCode -eq 200) {
      return ($response.Content | ConvertFrom-Json)
    }
  } catch {
    return $null
  }
  return $null
}

function Find-WeChatCli {
  if ($env:WECHAT_DEVTOOLS_CLI -and (Test-Path -LiteralPath $env:WECHAT_DEVTOOLS_CLI)) {
    return $env:WECHAT_DEVTOOLS_CLI
  }

  $runningTool = Get-Process -Name 'wechatdevtools' -ErrorAction SilentlyContinue |
    Where-Object { $_.Path } |
    Select-Object -First 1
  if ($runningTool) {
    $runningCandidate = Join-Path (Split-Path -Parent $runningTool.Path) 'cli.bat'
    if (Test-Path -LiteralPath $runningCandidate) {
      return $runningCandidate
    }
  }

  $candidates = @(
    (Join-Path ${env:ProgramFiles(x86)} 'Tencent\wechat_devtools\cli.bat'),
    (Join-Path $env:ProgramFiles 'Tencent\wechat_devtools\cli.bat')
  )
  $standardCli = $candidates |
    Where-Object { $_ -and (Test-Path -LiteralPath $_) } |
    Select-Object -First 1
  if ($standardCli) {
    return $standardCli
  }

  foreach ($drive in @('C:', 'D:', 'E:')) {
    if (-not (Test-Path "$drive\")) {
      continue
    }
    $customCli = Get-ChildItem `
      -Path "$drive\*\*\cli.bat" `
      -File `
      -ErrorAction SilentlyContinue |
      Where-Object {
        (Test-Path -LiteralPath (Join-Path $_.DirectoryName 'cli.js')) -and
        (Test-Path -LiteralPath (Join-Path $_.DirectoryName 'node.exe'))
      } |
      Select-Object -First 1
    if ($customCli) {
      return $customCli.FullName
    }
  }
  return $null
}

function Repair-DuplicatePathVariables {
  $environment = [Environment]::GetEnvironmentVariables()
  $pathKeys = @(
    $environment.Keys |
      Where-Object { [string]$_ -ieq 'PATH' } |
      ForEach-Object { [string]$_ }
  )
  if ($pathKeys.Count -le 1) {
    return
  }

  $pathValue = ''
  foreach ($key in $pathKeys) {
    $candidate = [string]$environment[$key]
    if ($candidate.Length -gt $pathValue.Length) {
      $pathValue = $candidate
    }
  }
  foreach ($key in $pathKeys) {
    [Environment]::SetEnvironmentVariable($key, $null, 'Process')
  }
  [Environment]::SetEnvironmentVariable('Path', $pathValue, 'Process')
}

Write-Host 'Invoice Demo launcher' -ForegroundColor Cyan
Write-Host ''

Ensure-DemoEnvFile
$demoEnv = Read-DemoEnvFile
$storageBackend = if ($demoEnv['STORAGE_BACKEND']) { $demoEnv['STORAGE_BACKEND'] } else { 'sqlite' }
$fileStorageProvider = if ($demoEnv['FILE_STORAGE_PROVIDER']) { $demoEnv['FILE_STORAGE_PROVIDER'] } else { 'local' }
$sqliteFile = Resolve-DemoPath $demoEnv['SQLITE_DB_FILE'] 'data\store.sqlite'
$localObjectDir = Resolve-DemoPath $demoEnv['LOCAL_STORAGE_DIR'] 'data\objects'

Write-Host '[0/3] Checking v0.9 prerequisites...' -ForegroundColor Yellow
Ensure-LocalDemoInfrastructure $demoEnv
if ($storageBackend -eq 'sqlite') {
  New-Item -ItemType Directory -Force -Path (Split-Path -Parent $sqliteFile) | Out-Null
  Write-Host "      SQLite: $sqliteFile"
}
if ($fileStorageProvider -eq 'local') {
  New-Item -ItemType Directory -Force -Path $localObjectDir | Out-Null
  Write-Host "      Object storage: $localObjectDir"
}
if ((Test-DemoPortOccupied) -and -not (Test-DemoHealth)) {
  throw 'Port 8787 is already in use, but /health is not healthy. Please stop the occupying process before starting Demo.'
}

if (Test-DemoHealth) {
  Write-Host '[1/3] Backend is already healthy.' -ForegroundColor Green
} else {
  Write-Host '[1/3] Starting local backend...' -ForegroundColor Yellow
  if (-not (Get-Command node -ErrorAction SilentlyContinue)) {
    throw 'Node.js was not found. Install Node.js 18 or newer first.'
  }
  Ensure-DemoEnvFile
  Ensure-ServerDependencies

  New-Item -ItemType Directory -Force -Path $logRoot | Out-Null
  $nodePath = (Get-Command node).Source
  Repair-DuplicatePathVariables
  Start-Process `
    -FilePath $nodePath `
    -ArgumentList @('--env-file-if-exists=.env', 'src/server.js') `
    -WorkingDirectory $serverRoot `
    -WindowStyle Hidden `
    -RedirectStandardOutput $stdoutLog `
    -RedirectStandardError $stderrLog | Out-Null

  $ready = $false
  for ($attempt = 1; $attempt -le 20; $attempt++) {
    Start-Sleep -Milliseconds 500
    if (Test-DemoHealth) {
      $ready = $true
      break
    }
  }
  if (-not $ready) {
    Write-Host 'Backend failed to start. Recent errors:' -ForegroundColor Red
    if (Test-Path -LiteralPath $stderrLog) {
      Get-Content -LiteralPath $stderrLog -Tail 20
    }
    throw 'Backend did not become healthy within 10 seconds.'
  }
  Write-Host '      Backend ready: http://127.0.0.1:8787' -ForegroundColor Green
}

$adminTokenForChecks = Invoke-AdminLogin $demoEnv
if ($adminTokenForChecks) {
  Write-Host '      Admin diagnostics: account login ok' -ForegroundColor Green
} else {
  Write-Host '      Admin diagnostics: account login failed, trying local ADMIN_KEY fallback.' -ForegroundColor Yellow
}
$adminKeyForChecks = if ($adminTokenForChecks) { '' } else { $demoEnv['ADMIN_KEY'] }
$storageHealth = Invoke-AdminJson '/admin/api/system/storage-health' $adminTokenForChecks $adminKeyForChecks
if ($storageHealth) {
  Write-Host "      Storage backend: $($storageHealth.backend), formal tables: $($storageHealth.usesFormalTables)" -ForegroundColor Green
}
$dataIntegrity = Invoke-AdminJson '/admin/api/system/data-integrity' $adminTokenForChecks $adminKeyForChecks
if ($dataIntegrity) {
  $color = if ($dataIntegrity.ok) { 'Green' } else { 'Yellow' }
  Write-Host "      Data integrity: ok=$($dataIntegrity.ok)" -ForegroundColor $color
}
$productionReadiness = Invoke-AdminJson '/admin/api/system/production-readiness' $adminTokenForChecks $adminKeyForChecks
if ($productionReadiness) {
  $color = if ($productionReadiness.ok) { 'Green' } else { 'Yellow' }
  Write-Host "      Production readiness: ok=$($productionReadiness.ok), productionReady=$($productionReadiness.productionReady)" -ForegroundColor $color
}

Write-Host '[2/3] Locating WeChat DevTools...' -ForegroundColor Yellow
$wechatCli = Find-WeChatCli
if ($wechatCli) {
  $previousErrorActionPreference = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  $cliOutput = & $wechatCli open --project $projectRoot 2>&1
  $cliExitCode = $LASTEXITCODE
  $ErrorActionPreference = $previousErrorActionPreference
  if ($cliExitCode -eq 0) {
    Write-Host '      Project opened in WeChat DevTools.' -ForegroundColor Green
  } else {
    Write-Host '      DevTools CLI failed. Open the project manually.' -ForegroundColor Yellow
    if ($cliOutput) {
      $cliLog = Join-Path $logRoot 'devtools-cli.log'
      $cliOutput | Out-File -LiteralPath $cliLog -Encoding utf8
      Write-Host '      CLI error log: server\logs\devtools-cli.log'
    }
  }
} else {
  Write-Host '      DevTools CLI was not found. Open the project manually.' -ForegroundColor Yellow
  Write-Host '      Optional: set WECHAT_DEVTOOLS_CLI to the full cli.bat path.'
}

Write-Host '[3/3] Ready.' -ForegroundColor Green
Write-Host 'Admin: http://127.0.0.1:8787/admin'
$localIps = Get-LocalIPv4Addresses
if ($localIps.Count -gt 0) {
  $lanBaseUrl = "http://$($localIps[0]):8787"
  Write-Host "LAN API: $lanBaseUrl" -ForegroundColor Green
  Write-Host "Mini-program local-network command: wx.setStorageSync('invoice_api_base_url', '$lanBaseUrl')" -ForegroundColor Yellow
}
Write-Host 'Logs: server\logs'
Write-Host ''
Write-Host 'This window may be closed. The backend stays running.' -ForegroundColor Cyan
Start-Sleep -Seconds 3
