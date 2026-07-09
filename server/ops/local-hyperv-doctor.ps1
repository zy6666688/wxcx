param([string]$VmName = "")

$ErrorActionPreference = "Stop"
$required = @('Get-VM', 'Start-VM', 'Checkpoint-VM', 'Restore-VMSnapshot')
$missing = $required | Where-Object { -not (Get-Command $_ -ErrorAction SilentlyContinue) }
if ($missing) {
  Write-Error "Hyper-V PowerShell commands are missing: $($missing -join ', ')"
  exit 1
}

try {
  $vms = if ($VmName) { @(Get-VM -Name $VmName) } else { @(Get-VM) }
  [pscustomobject]@{
    ok = $true
    user = "$env:USERDOMAIN\$env:USERNAME"
    vms = @($vms | Select-Object Name, State, Status, Version)
  } | ConvertTo-Json -Depth 4
} catch {
  $user = "$env:USERDOMAIN\$env:USERNAME"
  Write-Error "Hyper-V is installed but $user has no VM management permission. Run PowerShell as administrator and add this user to the local 'Hyper-V Administrators' group, then sign out and back in. Details: $($_.Exception.Message)"
  exit 1
}
