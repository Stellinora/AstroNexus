#Requires -Version 5.1
<#
  Optional, user-run opt-in: create a per-user Startup shortcut for this portable copy.
  This does not create a Windows Service, scheduled task, registry autostart, or require admin.
  The portable launcher itself never registers startup by default.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $root 'bin\AstroNexusDevice.exe'
if (-not (Test-Path -LiteralPath $launcher -PathType Leaf)) {
    Write-Host 'bin\AstroNexusDevice.exe is missing; cannot create the login-start shortcut.'
    exit 1
}

$startup = [Environment]::GetFolderPath('Startup')
if ([string]::IsNullOrWhiteSpace($startup)) {
    Write-Host 'Could not resolve the current user Startup folder.'
    exit 1
}
New-Item -ItemType Directory -Force -Path $startup -ErrorAction Stop | Out-Null
$shortcutPath = Join-Path $startup 'AstroNexus Device Portable.lnk'

$shell = New-Object -ComObject WScript.Shell
$shortcut = $shell.CreateShortcut($shortcutPath)
$shortcut.TargetPath = $launcher
$shortcut.WorkingDirectory = (Join-Path $root 'bin')
$shortcut.IconLocation = $launcher + ',0'
$shortcut.Description = 'AstroNexus portable device (opt-in login start)'
$shortcut.WindowStyle = 1
$shortcut.Save()

Write-Host ('Created login-start shortcut: ' + $shortcutPath)
Write-Host 'It only starts this portable copy at sign-in for the current user.'
Write-Host 'Run scripts\disable-login-start.ps1 to remove it.'
