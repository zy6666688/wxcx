param(
  [string]$TaskName = "QuChuangInvoiceVmAgent",
  [string]$AgentUser = "$env:COMPUTERNAME\InvoiceAgent",
  [string]$ServerRoot = (Resolve-Path (Join-Path $PSScriptRoot "..")),
  [string]$EnvFile = ".env.agent",
  [switch]$CreateAgentUser
)

$ErrorActionPreference = "Stop"

if ($CreateAgentUser -and -not (Get-LocalUser -Name ($AgentUser.Split('\')[-1]) -ErrorAction SilentlyContinue)) {
  $password = Read-Host "Password for $AgentUser" -AsSecureString
  $localName = $AgentUser.Split('\')[-1]
  New-LocalUser -Name $localName -Password $password -PasswordNeverExpires -UserMayNotChangePassword | Out-Null
  $rdpGroup = Get-LocalGroup -SID 'S-1-5-32-555'
  Add-LocalGroupMember -Group $rdpGroup -Member $localName
}

$node = Get-Command node -ErrorAction SilentlyContinue
if (-not $node -or [int]((& node -p "process.versions.node.split('.')[0]") 2>$null) -lt 22) {
  $winget = Get-Command winget -ErrorAction SilentlyContinue
  if (-not $winget) { throw "Node 22 is required and winget is unavailable" }
  & winget install --id OpenJS.NodeJS.LTS --exact --silent --accept-package-agreements --accept-source-agreements
  $env:Path = [Environment]::GetEnvironmentVariable('Path','Machine') + ';' + [Environment]::GetEnvironmentVariable('Path','User')
  $node = Get-Command node -ErrorAction Stop
}

Push-Location $ServerRoot
try {
  if (-not (Test-Path -LiteralPath $EnvFile)) { throw "Missing $EnvFile; copy .env.agent.example and inject the one-time Agent token" }
  & npm ci
  & npx playwright install chromium
  & $node.Source "--env-file=$EnvFile" "src/ops/agent-doctor.js"
  if ($LASTEXITCODE -ne 0) { throw "Agent doctor failed" }

  $action = New-ScheduledTaskAction -Execute $node.Source -Argument "--env-file=$EnvFile src/agent/vm-agent.js" -WorkingDirectory $ServerRoot
  $trigger = New-ScheduledTaskTrigger -AtLogOn -User $AgentUser
  $principal = New-ScheduledTaskPrincipal -UserId $AgentUser -LogonType Interactive -RunLevel Highest
  $settings = New-ScheduledTaskSettingsSet -RestartCount 10 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
  Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Force | Out-Null
  Write-Host "Installed $TaskName. Sign in as $AgentUser to start the interactive Agent session."
} finally {
  Pop-Location
}
