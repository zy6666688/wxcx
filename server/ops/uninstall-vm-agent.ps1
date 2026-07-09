param([string]$TaskName = "QuChuangInvoiceVmAgent")

$ErrorActionPreference = "Stop"
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Write-Host "Uninstalled $TaskName. Browser profile and .env.agent were preserved for audit and manual cleanup."
