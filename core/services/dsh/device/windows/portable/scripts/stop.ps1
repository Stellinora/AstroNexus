#Requires -Version 5.1
<#
  Stop the AstroNexus portable background launcher and its runner process tree.
  This runs in the user's current console so the launcher's stop result is visible.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$startScript = Join-Path $root 'bin\start-portable.ps1'
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'

if (-not (Test-Path -LiteralPath $startScript -PathType Leaf)) {
    Write-Host 'The portable launcher script is missing; cannot stop.'
    exit 1
}

& $powershell -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $startScript -Stop
$code = $LASTEXITCODE
if ($code -ne 0) {
    Write-Host ('Stop did not complete cleanly (exit ' + $code + '). See data\logs\launcher.log.')
    exit $code
}
