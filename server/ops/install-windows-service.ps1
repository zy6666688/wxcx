param(
  [string]$ServiceName = "InvoiceConfirmApi",
  [string]$NodePath = "node",
  [string]$NssmPath = "nssm",
  [switch]$UseScheduledTask
)

$ErrorActionPreference = "Stop"
$ServerRoot = Resolve-Path (Join-Path $PSScriptRoot "..")
$StartArgs = "--env-file-if-exists=.env src/server.js"

if ($UseScheduledTask) {
  $Action = New-ScheduledTaskAction -Execute $NodePath -Argument $StartArgs -WorkingDirectory $ServerRoot
  $Trigger = New-ScheduledTaskTrigger -AtStartup
  $Settings = New-ScheduledTaskSettingsSet -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
  Register-ScheduledTask -TaskName $ServiceName -Action $Action -Trigger $Trigger -Settings $Settings -RunLevel Highest -Force | Out-Null
  Write-Host "Scheduled task installed: $ServiceName"
  exit 0
}

& $NssmPath install $ServiceName $NodePath $StartArgs
& $NssmPath set $ServiceName AppDirectory $ServerRoot
& $NssmPath set $ServiceName AppStdout (Join-Path $ServerRoot "logs\service.out.log")
& $NssmPath set $ServiceName AppStderr (Join-Path $ServerRoot "logs\service.err.log")
& $NssmPath set $ServiceName AppRotateFiles 1
& $NssmPath set $ServiceName AppRotateBytes 10485760
& $NssmPath set $ServiceName AppThrottle 1500
& $NssmPath set $ServiceName Start SERVICE_AUTO_START

Write-Host "NSSM service installed: $ServiceName"
