# Wrapper for scripts/backup.mjs (Task Scheduler-friendly). Usage: .\scripts\backup.ps1 [backup.mjs options]
$ErrorActionPreference = 'Stop'
Set-Location (Join-Path $PSScriptRoot '..')
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Error 'node not found on PATH'; exit 127 }
& node scripts/backup.mjs @args
exit $LASTEXITCODE
