# Wrapper for scripts/restore.mjs. Usage: .\scripts\restore.ps1 <backup-dir> [options]
$ErrorActionPreference = 'Stop'
if (-not (Get-Command node -ErrorAction SilentlyContinue)) { Write-Error 'node not found on PATH'; exit 127 }
$argv = @($args)
# Resolve the backup dir against the caller's cwd before we move to the project root.
if ($argv.Count -ge 1 -and -not ([string]$argv[0]).StartsWith('--')) {
  $argv[0] = [System.IO.Path]::GetFullPath([string]$argv[0], (Get-Location).Path)
}
Set-Location (Join-Path $PSScriptRoot '..')
& node scripts/restore.mjs @argv
exit $LASTEXITCODE
