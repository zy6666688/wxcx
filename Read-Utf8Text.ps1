param(
  [Parameter(Mandatory = $true, Position = 0)]
  [string]$Path,

  [Parameter(Position = 1)]
  [int]$TotalCount = 0
)

$ErrorActionPreference = 'Stop'

$utf8 = [System.Text.UTF8Encoding]::new($false)
[Console]::InputEncoding = $utf8
[Console]::OutputEncoding = $utf8
$OutputEncoding = $utf8
$env:PYTHONIOENCODING = 'utf-8'

$options = @{
  LiteralPath = $Path
  Encoding = 'UTF8'
}

if ($TotalCount -gt 0) {
  $options.TotalCount = $TotalCount
}

Get-Content @options
