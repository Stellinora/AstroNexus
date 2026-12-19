#Requires -Version 5.1
<#
  Remove the optional per-user login-start shortcut created by enable-login-start.ps1.
  It only removes the shortcut when it points at this portable copy; it never touches other
  Startup entries, services, scheduled tasks or registry autostart values.
#>
[CmdletBinding()]
param()

$ErrorActionPreference = 'Stop'

$root = Split-Path -Parent $PSScriptRoot
$launcher = Join-Path $root 'bin\AstroNexusDevice.exe'
$startup = [Environment]::GetFolderPath('Startup')
if ([string]::IsNullOrWhiteSpace($startup)) {
    Write-Host 'Could not resolve the current user Startup folder.'
    exit 1
}
$shortcutPath = Join-Path $startup 'AstroNexus Device Portable.lnk'

if (-not (Test-Path -LiteralPath $shortcutPath -PathType Leaf)) {
    Write-Host 'No login-start shortcut was found.'
    exit 0
}

$target = $null
try {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($shortcutPath)
    $target = [string]$shortcut.TargetPath
} catch {
    Write-Host ('Could not read the existing shortcut: ' + $_.Exception.Message)
    exit 1
}

if ($target -and ($target -ne $launcher)) {
    Write-Host ('The existing shortcut points to a different copy: ' + $target)
    Write-Host 'It was left unchanged.'
    exit 1
}

Remove-Item -LiteralPath $shortcutPath -Force -ErrorAction Stop
Write-Host ('Removed login-start shortcut: ' + $shortcutPath)
