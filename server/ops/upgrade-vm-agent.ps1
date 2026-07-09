param(
  [string]$TaskName = "QuChuangInvoiceVmAgent",
  [string]$ServerRoot = (Resolve-Path (Join-Path $PSScriptRoot ".."))
)

$ErrorActionPreference = "Stop"
Push-Location $ServerRoot
try {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  & npm ci
  & npx playwright install chromium
  & node --env-file=.env.agent src/ops/agent-doctor.js
  if ($LASTEXITCODE -ne 0) { throw "Agent doctor failed; scheduled task remains stopped" }
  Start-ScheduledTask -TaskName $TaskName
} finally {
  Pop-Location
}
